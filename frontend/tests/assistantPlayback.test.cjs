const test = require('node:test');
const assert = require('node:assert/strict');
const { toInt, normalizeTitle, parseRequest, chooseTitle, resolveEpisode, confirmPlayback, createPlayback } = require('../src/App/assistantPlayback');
const { getEventListeners } = require('node:events');

// One monotonic clock drives both deadlines and sleeps; no elapsed wall time is
// needed. advance() runs due callbacks in timestamp/insertion order. Promise
// continuations are drained explicitly with flush() in race/lifecycle cases.
function manualClock() {
    let now = 1000;
    let sequence = 0;
    const timers = new Map();
    const clock = {
        now: () => now,
        setTimeout(callback, ms) {
            const id = ++sequence;
            timers.set(id, { at: now + ms, callback });
            return id;
        },
        clearTimeout(id) { timers.delete(id); },
        advance(ms) {
            const target = now + ms;
            while (true) {
                const next = [...timers].filter(([, timer]) => timer.at <= target)
                    .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
                if (!next) break;
                const [id, timer] = next;
                timers.delete(id);
                now = Math.max(now, timer.at);
                timer.callback();
            }
            now = target;
        },
        // Model delayed timer delivery without altering the monotonic deadline.
        elapseWithoutTimers(ms) { now += ms; },
        pending: () => timers.size,
    };
    clock.sleep = async (ms) => { clock.advance(ms); };
    return clock;
}
const flush = () => new Promise(setImmediate);
function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}
function assertClean(clock, signal) {
    assert.equal(clock.pending(), 0, 'all owned timers are removed');
    if (signal) assert.equal(getEventListeners(signal, 'abort').length, 0, 'abort listeners are removed');
}

const ep = (season, episode, extra = {}) => ({ id: `tt0903747:${season}:${episode}`, season, episode, title: `S${season}E${episode}`,
    released: '2009-03-08T00:00:00.000Z', deepLinks: { metaDetailsStreams: `#/detail/series/tt0903747/tt0903747%3A${season}%3A${episode}` }, ...extra });
const series = [ep(0, 1), ...[1, 2, 3, 4, 5, 6, 7].map((e) => ep(1, e)), ...[1, 2, 3, 4, 5].map((e) => ep(2, e)), ep(2, 6, { upcoming: true })];

test('numbers and titles normalise across Arabic and Western forms', () => {
    assert.equal(toInt('٤'), 4);
    assert.equal(toInt('۱۲'), 12);
    assert.equal(toInt(7), 7);
    assert.equal(toInt('four'), null);
    assert.equal(normalizeTitle('The Office (US)'), 'office us');
    assert.equal(normalizeTitle('Pokémon: The Movie'), 'pokemon the movie');
    assert.equal(normalizeTitle('شَارْلُوك'), 'شارلوك');
    assert.deepEqual(parseRequest({ query: 'Breaking Bad', season: '٢', episode: '٤' }).season, 2);
    assert.equal(parseRequest({ query: 'Heat', type: 'movie', episode: 2 }).error, 'Movies have no episodes.');
    assert.equal(parseRequest({ id: 'tt123', type: 'series' }).error, 'That title ID is not valid.');
});

test('title choice never guesses between remakes or translations', () => {
    const results = [
        { id: 'tt0102926', type: 'movie', title: 'The Silence of the Lambs', subtitle: 'Movie · 1991' },
        { id: 'tt0075314', type: 'movie', title: 'Taxi Driver', subtitle: 'Movie · 1976' },
        { id: 'tt0077651', type: 'movie', title: 'Halloween', subtitle: 'Movie · 1978' },
        { id: 'tt1502407', type: 'movie', title: 'Halloween', subtitle: 'Movie · 2018' },
        { id: 'tt0903747', type: 'series', title: 'Breaking Bad', subtitle: 'Series · 2008–2013' },
    ];
    assert.equal(chooseTitle(results, { query: 'breaking bad', type: 'series' }).item.id, 'tt0903747');
    assert.deepEqual(chooseTitle(results, { query: 'Halloween', type: 'movie' }).options.map((item) => item.year), [1978, 2018]);
    assert.equal(chooseTitle(results, { query: 'Halloween', type: 'movie', year: 2018 }).item.id, 'tt1502407');
    assert.equal(chooseTitle(results, { query: 'بريكنج باد', type: 'series' }).status, 'clarify');
    assert.equal(chooseTitle([], { query: 'Nothing here' }).status, 'none');
});

test('episodes resolve from real metadata: exact, missing, unreleased, specials and anime numbering', () => {
    assert.equal(resolveEpisode(series, { season: 2, episode: 4, episode_: 0, absolute: null }).video.id, 'tt0903747:2:4');
    assert.match(resolveEpisode(series, { season: 2, episode: 9, absolute: null }).message, /episodes 1 to 6/);
    assert.equal(resolveEpisode(series, { season: 2, episode: 6, absolute: null }).reason, 'unreleased');
    assert.equal(resolveEpisode(series, { season: 0, episode: 1, absolute: null }).video.id, 'tt0903747:0:1');
    assert.equal(resolveEpisode(series, { season: null, episode: null, absolute: 9 }).video.id, 'tt0903747:2:2');
    const ambiguous = resolveEpisode(series, { season: null, episode: 9, absolute: null });
    assert.equal(ambiguous.status, 'clarify');
    assert.deepEqual(ambiguous.options.map((item) => item.id), ['tt0903747:2:2']);
    // Both readings (season 1, or counted across seasons) give S1E3, so there is nothing to ask.
    assert.equal(resolveEpisode(series, { season: null, episode: 3, absolute: null }).video.id, 'tt0903747:1:3');
    const anime = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map((e) => ep(1, e));
    assert.equal(resolveEpisode(anime, { season: null, episode: 12, absolute: null }).video.episode, 12);
});

const fakeVideo = (overrides = {}) => ({ paused: false, currentTime: 0, readyState: 4, error: null, play: async () => {}, ...overrides });

test('playing is reported only after time advances on the requested item', async () => {
    const video = fakeVideo();
    const clock = manualClock();
    let route = '#/player/x/y/z/series/tt0903747/tt0903747%3A2%3A4';
    const sleep = async (ms) => { clock.advance(ms); video.currentTime += 1; };
    assert.equal((await confirmPlayback({ getVideo: () => video, getRoute: () => route, expectedId: 'tt0903747:2:4', sleep, clock })).state, 'playing');
    route = '#/player/x/y/z/series/tt0903747/tt0903747%3A2%3A5';
    assert.equal((await confirmPlayback({ getVideo: () => video, getRoute: () => route, expectedId: 'tt0903747:2:4', sleep, clock })).reason, 'different_item');
    const blocked = fakeVideo({ paused: true, play: async () => { throw Object.assign(new Error(), { name: 'NotAllowedError' }); } });
    assert.equal((await confirmPlayback({ getVideo: () => blocked, getRoute: () => '#/player/a/b/c/movie/tt1/tt1', expectedId: 'tt1', sleep: clock.sleep, clock })).state, 'interaction_required');
    const broken = fakeVideo({ error: { code: 4 } });
    assert.equal((await confirmPlayback({ getVideo: () => broken, getRoute: () => '#/player/a/b/c/movie/tt1/tt1', expectedId: 'tt1', sleep: clock.sleep, clock })).state, 'failed');
    const stuck = fakeVideo({ readyState: 2 });
    assert.equal((await confirmPlayback({ getVideo: () => stuck, getRoute: () => '#/player/a/b/c/movie/tt1/tt1', expectedId: 'tt1', sleep: clock.sleep, clock, timeoutMs: 5 })).state, 'buffering');
});

const harness = ({ results, videos = series, links = true, abortAfter } = {}) => {
    const calls = [];
    let route = '#/';
    const controller = new AbortController();
    const video = fakeVideo();
    const link = { click: () => { calls.push('click'); route = route.replace('#/detail/series/tt0903747/', '#/player/s/t/m/series/tt0903747/').replace('#/detail/movie/', '#/player/s/t/m/movie/'); } };
    let steps = 0;
    const clock = manualClock();
    const deps = {
        clock,
        signal: controller.signal,
        search: async (query) => { calls.push(`search:${query}`); return { status: 'ready', results }; },
        navigate: (path) => { calls.push(`go:${path}`); route = `#${path}`; },
        getState: async () => ({ selected: { metaPath: { id: 'tt0903747' } }, metaItem: { content: { type: 'Ready', content: { id: 'tt0903747', name: 'Breaking Bad', videos } } } }),
        getLinks: () => (links ? [{ link }] : []),
        chooseSource: (list) => list[0] || null,
        getVideo: () => (route.startsWith('#/player/') ? video : null),
        getRoute: () => route,
        sleep: async (ms) => { clock.advance(ms); steps += 1; video.currentTime += 1; if (abortAfter && steps >= abortAfter) controller.abort(); },
    };
    return { deps, calls, controller, video, clock };
};
const bb = [{ id: 'tt0903747', type: 'series', title: 'Breaking Bad', subtitle: 'Series · 2008–2013' }];

test('an exact episode request opens that episode, picks a source and confirms playback', async () => {
    const { deps, calls } = harness({ results: bb });
    const result = await createPlayback(deps).play({ query: 'Breaking Bad', season: 2, episode: 4 });
    assert.equal(result.state, 'playing');
    assert.deepEqual([result.season, result.episode, result.title], [2, 4, 'Breaking Bad']);
    assert.ok(calls.includes('go:/detail/series/tt0903747/tt0903747%3A2%3A4'));
    assert.equal(calls.filter((call) => call === 'click').length, 1);
});

test('missing episodes and sources are explained without a fabricated success', async () => {
    const missing = harness({ results: bb });
    const gone = await createPlayback(missing.deps).play({ query: 'Breaking Bad', season: 5, episode: 1 });
    assert.equal(gone.state, 'episode_unavailable');
    assert.ok(!missing.calls.includes('click'));
    const empty = harness({ results: bb, links: false });
    empty.deps.listMessage = () => 'Your configured providers returned no sources for this title.';
    const none = await createPlayback(empty.deps).play({ id: 'tt0903747', type: 'series', season: 1, episode: 1 });
    assert.equal(none.state, 'source_unavailable');
    assert.match(none.message, /returned no sources/);
});

test('a superseded request is cancelled before it can start anything', async () => {
    const { deps, calls } = harness({ results: bb, abortAfter: 1 });
    const result = await createPlayback(deps).play({ query: 'Breaking Bad', season: 1, episode: 2 });
    assert.equal(result.state, 'cancelled');
    assert.ok(!calls.includes('click'));
});

test('next episode follows verified player context and stops at the end', async () => {
    const { deps, calls, video, clock } = harness({ results: bb });
    const route = { value: '#/player/s/t/m/series/tt0903747/tt0903747%3A1%3A7' };
    const playback = createPlayback({ ...deps,
        getRoute: () => route.value,
        navigate: (path) => { calls.push(`go:${path}`); route.value = `#${path}`; },
        getVideo: () => (route.value.startsWith('#/player/') ? video : null),
        getLinks: () => [{ link: { click: () => { calls.push('click'); route.value = route.value.replace('#/detail/series/tt0903747/', '#/player/s/t/m/series/tt0903747/'); } } }],
        getState: async () => ({ metaItem: { type: 'Ready', content: { id: 'tt0903747', name: 'Breaking Bad', videos: series } } }),
    });
    const next = await playback.next();
    assert.deepEqual([next.ok, next.state, next.season, next.episode], [true, 'playing', 2, 1]);
    assert.ok(clock.now() < 5000, 'playback succeeds before the old 20-second fallback');
    assertClean(clock, deps.signal);
    route.value = '#/player/s/t/m/series/tt0903747/tt0903747%3A2%3A5';
    assert.equal((await playback.next()).state, 'episode_unavailable');
});

test('a source that fails to play is replaced once, and a visible player error is reported as failed', async () => {
    const calls = [];
    let route = '#/';
    let attempt = 0;
    const links = () => [{ href: '#/player/a', link: { click: () => { calls.push('click a'); attempt += 1; route = '#/player/s/t/m/movie/tt0133093/tt0133093'; } } },
        { href: '#/player/b', link: { click: () => { calls.push('click b'); attempt += 1; route = '#/player/s/t/m/movie/tt0133093/tt0133093'; } } }];
    const video = { paused: false, currentTime: 0, readyState: 4, error: null };
    const clock = manualClock();
    const playback = createPlayback({
        clock,
        search: async () => ({ status: 'ready', results: [{ id: 'tt0133093', type: 'movie', title: 'The Matrix', subtitle: 'Movie · 1999' }] }),
        navigate: (path) => { route = `#${path}`; },
        getState: async () => null,
        getLinks: () => (route.startsWith('#/detail/') ? links() : []),
        chooseSource: (list) => list[0] || null,
        getVideo: () => video,
        getRoute: () => route,
        playerError: () => (attempt === 1 && route.startsWith('#/player/') ? 'This source could not play in this browser.' : null),
        sleep: async (ms) => { clock.advance(ms); video.currentTime += 1; },
    });
    const result = await playback.play({ query: 'The Matrix', type: 'movie' });
    assert.deepEqual(calls, ['click a', 'click b']);
    assert.equal(result.state, 'playing');
    const onlyOne = createPlayback({
        clock,
        search: async () => ({ status: 'ready', results: [{ id: 'tt0133093', type: 'movie', title: 'The Matrix', subtitle: 'Movie · 1999' }] }),
        navigate: (path) => { route = `#${path}`; }, getState: async () => null,
        getLinks: () => (route.startsWith('#/detail/') ? links().slice(0, 1) : []), chooseSource: (list) => list[0] || null,
        getVideo: () => video, getRoute: () => route, playerError: () => 'This source could not play in this browser.', sleep: clock.sleep,
    });
    assert.equal((await onlyOne.play({ query: 'The Matrix', type: 'movie' })).state, 'failed');
});


// Proposed regressions. These cases have NOT been executed in this proposal.
function pendingPlayback({ clock, signal, pending, paused = true }) {
    let playCalls = 0;
    const video = fakeVideo({ paused, play: () => { playCalls += 1; return pending.promise; } });
    const run = () => confirmPlayback({ clock, signal, getVideo: () => video,
        getRoute: () => '#/player/a/b/c/movie/tt0133093/tt0133093', expectedId: 'tt0133093', timeoutMs: 100, intervalMs: 10 });
    return { run, video, playCalls: () => playCalls };
}

test('pending play expires once and consumes a late rejection', { timeout: 1000 }, async () => {
    const clock = manualClock();
    const controller = new AbortController();
    const pending = deferred();
    const playback = pendingPlayback({ clock, signal: controller.signal, pending });
    const result = playback.run();
    await flush();
    assert.equal(playback.playCalls(), 1);
    clock.advance(100);
    assert.equal((await result).state, 'loading');
    assertClean(clock, controller.signal);
    pending.reject(new Error('late native failure'));
    await flush(); // An unhandled late rejection must fail the node:test run.
    assert.equal(playback.playCalls(), 1);
    assertClean(clock, controller.signal);
});

test('pending play aborts without waiting for its late fulfillment', { timeout: 1000 }, async () => {
    const clock = manualClock();
    const controller = new AbortController();
    const pending = deferred();
    const playback = pendingPlayback({ clock, signal: controller.signal, pending });
    const result = playback.run();
    await flush();
    controller.abort();
    const cancelled = await result;
    assert.equal(cancelled.state, 'cancelled');
    assertClean(clock, controller.signal);
    pending.resolve();
    playback.video.paused = false;
    playback.video.currentTime = 100;
    await flush();
    assert.equal(cancelled.state, 'cancelled');
    assert.equal(playback.playCalls(), 1);
    assertClean(clock, controller.signal);
});

test('already-aborted playback never calls play or allocates a timer', { timeout: 1000 }, async () => {
    const clock = manualClock();
    const controller = new AbortController();
    controller.abort();
    const playback = pendingPlayback({ clock, signal: controller.signal, pending: deferred() });
    assert.equal((await playback.run()).state, 'cancelled');
    assert.equal(playback.playCalls(), 0);
    assertClean(clock, controller.signal);
});

test('abort clears the default polling sleep and its deadline timer', { timeout: 1000 }, async () => {
    const clock = manualClock();
    const controller = new AbortController();
    const playback = pendingPlayback({ clock, signal: controller.signal, pending: deferred(), paused: false });
    const result = playback.run();
    await flush();
    assert.ok(clock.pending() > 0);
    controller.abort();
    assert.equal((await result).state, 'cancelled');
    assertClean(clock, controller.signal);
});

test('a fulfilled play delivered after its deadline cannot report success', { timeout: 1000 }, async () => {
    const clock = manualClock();
    const controller = new AbortController();
    const pending = deferred();
    const playback = pendingPlayback({ clock, signal: controller.signal, pending });
    const result = playback.run();
    clock.elapseWithoutTimers(100);
    playback.video.paused = false;
    playback.video.currentTime = 100;
    pending.resolve();
    assert.equal((await result).state, 'loading');
    assertClean(clock, controller.signal);
});

test('an abort queued before a same-tick play fulfillment wins', { timeout: 1000 }, async () => {
    const clock = manualClock();
    const controller = new AbortController();
    const pending = deferred();
    const playback = pendingPlayback({ clock, signal: controller.signal, pending });
    const result = playback.run();
    pending.resolve();
    controller.abort();
    assert.equal((await result).state, 'cancelled');
    assertClean(clock, controller.signal);
});


test('abort between play rejection and its catch continuation wins over NotAllowedError', { timeout: 1000 }, async () => {
    const clock = manualClock();
    const controller = new AbortController();
    const pending = deferred();
    const playback = pendingPlayback({ clock, signal: controller.signal, pending });
    const mutations = [];
    let mediaTime = 0;
    Object.defineProperty(playback.video, 'currentTime', {
        get: () => mediaTime,
        set: (value) => { mutations.push(['currentTime', value]); mediaTime = value; },
    });
    playback.video.pause = () => { mutations.push(['pause']); playback.video.paused = true; };
    const result = playback.run();
    await flush();
    pending.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
    // The operation's rejection handler runs first and removes its listener.
    // Abort then runs before confirmPlayback's await/catch continuation.
    queueMicrotask(() => controller.abort());
    assert.equal((await result).state, 'cancelled');
    assertClean(clock, controller.signal);
    clock.advance(1000);
    await flush();
    assert.equal(playback.playCalls(), 1);
    assert.deepEqual(mutations, []);
    assertClean(clock, controller.signal);
});

function pendingMetadata({ clock, signal, pending }) {
    const calls = [];
    const playback = createPlayback({ clock, signal,
        navigate: (path) => calls.push(['navigate', path]),
        getState: (model) => { calls.push(['state', model]); return pending.promise; },
        getRoute: () => '#/player/a/b/c/series/tt0903747/tt0903747%3A1%3A1',
        getLinks: () => { calls.push(['links']); return []; },
        chooseSource: () => { calls.push(['choose']); return null; },
        getVideo: () => null,
    });
    return { playback, calls };
}

for (const method of ['play', 'next']) {
    const start = (playback) => method === 'play'
        ? playback.play({ id: 'tt0903747', type: 'series', season: 1, episode: 2 }) : playback.next();
    test(`${method}: already-aborted metadata action does not read or navigate`, { timeout: 1000 }, async () => {
        const clock = manualClock();
        const controller = new AbortController();
        controller.abort();
        const { playback, calls } = pendingMetadata({ clock, signal: controller.signal, pending: deferred() });
        assert.equal((await start(playback)).state, 'cancelled');
        assert.deepEqual(calls, []);
        assertClean(clock, controller.signal);
    });

    test(`${method}: pending metadata expires without later navigation or source selection`, { timeout: 1000 }, async () => {
        const clock = manualClock();
        const controller = new AbortController();
        const pending = deferred();
        const { playback, calls } = pendingMetadata({ clock, signal: controller.signal, pending });
        const result = start(playback);
        await flush();
        clock.advance(15000);
        assert.equal((await result).state, 'failed');
        assertClean(clock, controller.signal);
        const after = calls.slice();
        const ready = { type: 'Ready', content: { id: 'tt0903747', videos: series } };
        pending.resolve(method === 'play'
            ? { selected: { metaPath: { id: 'tt0903747' } }, metaItem: { content: ready } }
            : { metaItem: ready });
        await flush();
        assert.deepEqual(calls, after);
        assertClean(clock, controller.signal);
    });

    test(`${method}: abort settles a pending metadata read and consumes late rejection`, { timeout: 1000 }, async () => {
        const clock = manualClock();
        const controller = new AbortController();
        const pending = deferred();
        const { playback, calls } = pendingMetadata({ clock, signal: controller.signal, pending });
        const result = start(playback);
        await flush();
        controller.abort();
        assert.equal((await result).state, 'cancelled');
        assertClean(clock, controller.signal);
        const after = calls.slice();
        pending.reject(new Error('late bridge failure'));
        await flush();
        assert.deepEqual(calls, after);
        assertClean(clock, controller.signal);
    });

    test(`${method}: a response at an elapsed deadline is rejected even before timer delivery`, { timeout: 1000 }, async () => {
        const clock = manualClock();
        const controller = new AbortController();
        const pending = deferred();
        const { playback, calls } = pendingMetadata({ clock, signal: controller.signal, pending });
        const result = start(playback);
        clock.elapseWithoutTimers(15000);
        pending.resolve({});
        assert.equal((await result).state, 'failed');
        assert.ok(!calls.some(([kind]) => kind === 'links' || kind === 'choose'));
        assertClean(clock, controller.signal);
    });
}

test('a fresh operation on the same video is not mutated by an older timed-out play settlement', { timeout: 1000 }, async () => {
    const clock = manualClock();
    const old = deferred();
    const controller = new AbortController();
    const mutations = [];
    let mediaTime = 0;
    let playCalls = 0;
    const sharedVideo = fakeVideo({ paused: true, play: () => { playCalls += 1; return old.promise; } });
    Object.defineProperty(sharedVideo, 'currentTime', {
        get: () => mediaTime,
        set: (value) => { mutations.push(['currentTime', value]); mediaTime = value; },
    });
    sharedVideo.pause = () => { mutations.push(['pause']); sharedVideo.paused = true; };
    const run = () => confirmPlayback({ clock, signal: controller.signal,
        getVideo: () => sharedVideo, getRoute: () => '#/player/a/b/c/movie/tt0133093/tt0133093',
        expectedId: 'tt0133093', timeoutMs: 100, intervalMs: 10,
    });
    const firstResult = run();
    clock.advance(100);
    assert.equal((await firstResult).state, 'loading');
    assertClean(clock, controller.signal);

    // A newer action owns this exact element. Natural media advancement updates
    // the backing value, while an unwanted seek would trip the setter spy.
    sharedVideo.paused = false;
    const secondResult = run();
    await flush();
    assert.ok(clock.pending() > 0, 'new operation is still awaiting its own poll');
    old.reject(new Error('old failed promise'));
    await flush();
    assert.deepEqual(mutations, []);
    assert.equal(sharedVideo.paused, false);
    mediaTime += 1;
    clock.advance(10);
    assert.equal((await secondResult).state, 'playing');
    assert.equal(playCalls, 1, 'the newer operation did not restart the shared video');
    assert.deepEqual(mutations, []);
    assertClean(clock, controller.signal);
});
