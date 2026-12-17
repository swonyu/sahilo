const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const policy = require('../src/routes/Player/introMarkers');
const { getIntroPreferenceKey, readIntroPreference } = require('../src/routes/Player/introPreference');
const { getShowSourcesPath } = require('../src/routes/Player/playbackRecovery');

const identity = { imdbId: 'tt9999901', season: 1, episode: 2 };
const marker = { ...identity, startMs: 8000, endMs: 18000, confidence: 0.95, submissions: 2 };

test('requires matching exact IMDb episode coordinates and a verified same-title sources path', () => {
    const route = { type: 'series', id: identity.imdbId, videoId: 'tt9999901:1:2' };
    const episode = { ...route, video: { id: route.videoId, season: 1, episode: 2 } };
    assert.deepEqual(policy.getIntroEpisode(episode), identity);
    for (const props of [{ ...episode, type: 'anime' }, { ...episode, id: 'kitsu:99' },
        { ...episode, video: { ...episode.video, episode: 1 } }, { ...episode, video: null }]) {
        assert.equal(policy.getIntroEpisode(props), null);
    }
    const path = '/metadetails/series/tt9999901/tt9999901%3A1%3A2';
    assert.equal(getShowSourcesPath(path, route), path);
    assert.equal(getShowSourcesPath(path.replaceAll('%3A', ':'), route), path.replaceAll('%3A', ':'));
    for (const bad of [null, path + '?autoplay=1', path.replace('1%3A2', '1%3A3'), path.replace('series', 'movie'),
        path.replace('9999901/', '9999902/'), path + '%2f', path + '%', 'https://fixture.invalid' + path]) {
        assert.equal(getShowSourcesPath(bad, route), null);
    }
});

test('rejects invalid and mismatched markers, duration and seekable bounds; auto requires a normal crossing', () => {
    assert.equal(policy.validateIntroMarker(marker, identity), marker);
    for (const bad of [{ imdbId: 'tt9999902' }, { season: 2 }, { episode: 3 }, { startMs: NaN }, { endMs: Infinity },
        { startMs: -1 }, { endMs: 7000 }, { endMs: '18000' }, { endMs: 350000 }, { confidence: 1.1 }, { submissions: 0 }]) {
        assert.equal(policy.validateIntroMarker({ ...marker, ...bad }, identity), null);
    }
    const visible = { marker, duration: 120000, time: 8000, seekable: (target) => target === 18000 };
    assert.equal(policy.canOfferIntro(visible), true);
    for (const bad of [{ time: 7999 }, { time: 18000 }, { duration: 18000 }, { duration: Infinity }, { seekable: () => false }]) {
        assert.equal(policy.canOfferIntro({ ...visible, ...bad }), false);
    }
    const auto = { ...visible, runtime: null, previousTime: 7750 };
    assert.equal(policy.canAutoSkipIntro(auto), true);
    assert.equal(policy.getEpisodeRuntime('2 min'), 120000);
    assert.equal(policy.getEpisodeRuntime('2 hours'), null);
    assert.equal(policy.getIntroEpisode({ type: 'series', id: identity.imdbId }), null);
    const fromZero = { ...auto, marker: { ...marker, startMs: 0 }, time: 900, previousTime: null, duration: 120000 };
    assert.equal(policy.canAutoSkipIntro({ ...fromZero, freshStart: true }), true);
    assert.equal(policy.canAutoSkipIntro({ ...fromZero, freshStart: false }), false);
    for (const bad of [{ previousTime: null }, { previousTime: 1000 }, { previousTime: 8000 },
        { runtime: 100000 }, { duration: 30000 }, { marker: { ...marker, confidence: 0.8 } }, { marker: { ...marker, submissions: 1 } }]) {
        assert.equal(policy.canAutoSkipIntro({ ...auto, ...bad }), false);
    }
});

test('auto-skip is off unless the current device/account key explicitly opts in', () => {
    const a = getIntroPreferenceKey('account/a');
    const b = getIntroPreferenceKey('account/b');
    assert.notEqual(a, b);
    const data = new Map([[a, 'true'], [b, '1']]);
    const storage = { getItem: (key) => data.get(key) };
    assert.equal(readIntroPreference(storage, a), true);
    assert.equal(readIntroPreference(storage, b), false);
    assert.equal(readIntroPreference(storage, getIntroPreferenceKey(null)), false);
    assert.equal(readIntroPreference({ getItem() { throw Error('denied'); } }, a), false);
});

function harness() {
    const hooks = [], layouts = [], effects = [], pending = [], seeks = [], confirmed = [], listeners = new Map();
    let cursor = 0;
    let ownsSession = true;
    const unchanged = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
    const schedule = (queue, work, deps) => {
        const index = cursor++;
        if (!unchanged(hooks[index]?.deps, deps)) queue.push(() => {
            hooks[index]?.cleanup?.();
            hooks[index] = { deps, cleanup: work() };
        });
    };
    const react = {
        useState(initial) { const index = cursor++; hooks[index] ??= { value: initial }; return [hooks[index].value, value => { hooks[index].value = value; }]; },
        useRef(current) { const index = cursor++; return hooks[index] ??= { current }; },
        useCallback(fn, deps) {
            const index = cursor++;
            if (!unchanged(hooks[index]?.deps, deps)) hooks[index] = { deps, fn };
            return hooks[index].fn;
        },
        useLayoutEffect(work, deps) { schedule(layouts, work, deps); },
        useEffect(work, deps) { schedule(effects, work, deps); },
    };
    const module = { exports: {} };
    const timers = new Map();
    let timerId = 0;
    vm.runInNewContext(fs.readFileSync(require.resolve('../src/routes/Player/useIntroSkip'), 'utf8'), {
        module, AbortController, setTimeout(fn, delay) { const id = ++timerId; timers.set(id, { fn, delay }); return id; },
        clearTimeout: (id) => timers.delete(id),
        require(name) {
            if (name === 'react') return react;
            if (name === './introMarkers') return { ...policy, fetchIntroMarker: (id, signal) =>
                new Promise((resolve) => pending.push({ id, signal, resolve })) };
            throw Error(name);
        },
    });
    const media = {
        currentTime: 0, duration: 120, seeking: false, seekable: { length: 1, start: () => 0, end: () => 120 },
        addEventListener: (name, callback) => listeners.set(name, callback),
        removeEventListener: (name) => listeners.delete(name),
    };
    let props = { session: { id: 'source-a' }, identity, eligible: true, blocked: false, playing: true, time: 0,
        duration: 120000, runtime: null, autoSkip: false, seek: (time) => seeks.push(time),
        confirmSeek: (time) => confirmed.push(time), ownsSession: () => ownsSession, mediaRef: { current: { querySelector: () => media } } };
    return {
        pending, seeks, confirmed, media, timers, setOwner(value) { ownsSession = value; },
        emit(name) { listeners.get(name)?.(); },
        render(changes = {}, passive = true) {
            props = { ...props, ...changes };
            if (Object.hasOwn(changes, 'time')) media.currentTime = changes.time / 1000;
            cursor = 0;
            const view = module.exports(props);
            layouts.splice(0).forEach(fn => fn());
            if (passive) effects.splice(0).forEach(fn => fn());
            return view;
        },
    };
}

test('manual skip waits for seek acknowledgement, supports Undo, and does not auto-skip after rewind', async () => {
    const h = harness();
    h.render();
    h.pending[0].resolve(marker);
    await Promise.resolve();
    const manual = h.render({ time: 9000, playing: false });
    assert.equal(typeof manual.skip, 'function');
    manual.skip();
    manual.skip();
    assert.deepEqual(h.seeks, [18000]);
    assert.equal(h.render({ time: 18000 }).undo, null);
    assert.equal(h.render().shouldReportTime(18000), false);
    assert.deepEqual(h.confirmed, []);
    h.media.currentTime = 16;
    h.emit('seeked');
    assert.equal(h.render().undo, null);
    h.media.currentTime = 18;
    h.emit('seeking');
    h.emit('seeked');
    const { undo, setActionFocused } = h.render({ time: 18000 });
    assert.equal(typeof undo, 'function');
    assert.deepEqual(h.confirmed, [18000]);
    setActionFocused(true);
    h.render();
    assert.equal([...h.timers.values()].some(({ delay }) => delay === 8000), false);
    undo();
    assert.equal(h.render().shouldReportTime(9000), false);
    h.media.currentTime = 9;
    h.emit('seeked');
    assert.deepEqual(h.confirmed, [18000, 9000]);
    h.render({ time: 7750, autoSkip: true, playing: true });
    h.render({ time: 8100 });
    assert.deepEqual(h.seeks, [18000, 9000]);
    assert.equal(typeof h.render().skip, 'function');
});

test('auto-skip fires once on natural crossing and ignores paused, resumed and user-scrubbed passages', async () => {
    const setup = async () => {
        const h = harness();
        h.render({ autoSkip: true });
        h.pending[0].resolve(marker);
        await Promise.resolve();
        return h;
    };
    const natural = await setup();
    natural.render({ time: 7700 });
    natural.render({ time: 8000 });
    natural.render({ time: 8050 });
    assert.deepEqual(natural.seeks, [18000]);
    const failure = natural.render();
    assert.equal(failure.status, 'pending');
    [...natural.timers.values()].find(({ delay }) => delay === 2500).fn();
    assert.equal(natural.render().status, 'failed');
    natural.media.currentTime = 18;
    natural.media.seeking = true;
    assert.equal(natural.render().shouldReportTime(18000), false);
    const paused = await setup();
    paused.render({ time: 7700 });
    paused.render({ time: 8000, playing: false });
    paused.render({ time: 8200, playing: true });
    assert.deepEqual(paused.seeks, []);
    const resumed = await setup();
    resumed.render({ time: 8500 });
    resumed.render({ time: 8750 });
    assert.deepEqual(resumed.seeks, []);
    const scrubbed = await setup();
    scrubbed.render({ time: 7700 }).manualSeek();
    scrubbed.render({ time: 8000 });
    assert.deepEqual(scrubbed.seeks, []);
});

test('account/source changes discard a late response and block old skip and Undo before passive cleanup', async () => {
    const h = harness();
    h.render({ time: 9500 });
    h.render({ session: { id: 'other-account' } }, false);
    h.pending[0].resolve(marker);
    await Promise.resolve();
    assert.equal(h.render().skip, null);
    assert.equal(h.pending[0].signal.aborted, true);
    h.render();
    h.pending.at(-1).resolve(marker);
    await Promise.resolve();
    const { skip } = h.render();
    h.setOwner(false);
    skip();
    assert.deepEqual(h.seeks, []);
    h.setOwner(true);
    skip();
    h.media.currentTime = 18;
    h.emit('seeked');
    const { undo } = h.render({ time: 18000 });
    h.render({ session: { id: 'source-b' } }, false);
    undo();
    assert.deepEqual(h.seeks, [18000]);
    assert.equal(h.render({ eligible: false }).skip, null);
});

test('the client sends only episode coordinates and discards an aborted response', async () => {
    const controller = new AbortController();
    const result = await policy.fetchIntroMarker(identity, controller.signal, async (path, options) => {
        assert.equal(path, '/playback/intro');
        assert.equal(options.credentials, 'same-origin');
        assert.deepEqual(JSON.parse(options.body), identity);
        return { ok: true, async json() { controller.abort(); return { marker }; } };
    });
    assert.equal(result, null);
});


test('an exact local video marker supports manual skipping without an IMDb lookup', () => {
    const h = harness();
    const view = h.render({ identity: null, suppliedMarker: { startMs: 0, endMs: 18000 }, lookupEnabled: false, time: 9000 });
    assert.equal(h.pending.length, 0);
    assert.equal(typeof view.skip, 'function');
    view.skip();
    assert.deepEqual(h.seeks, [18000]);
    h.media.currentTime = 18; h.emit('seeked');
    assert.equal(typeof h.render({ time: 18000 }).undo, 'function');
});

test('explicit outro end can reach the actual seekable video endpoint without guessing a next episode', () => {
    const h = harness();
    const view = h.render({ identity: null, suppliedMarker: { startMs: 110000, endMs: 120000 }, lookupEnabled: false, allowEnd: true, time: 111000 });
    assert.equal(typeof view.skip, 'function');
    view.skip(); assert.deepEqual(h.seeks, [120000]);
    h.media.currentTime = 120; h.emit('seeked');
    assert.deepEqual(h.confirmed, [120000]);
});


test('explicit reported-runtime outro end reaches the fractional native endpoint even while paused', () => {
    const h = harness(); h.media.duration = 120.0005; h.media.seekable.end = () => h.media.duration;
    const view = h.render({ identity: null, suppliedMarker: { startMs: 110000, endMs: 120000 }, lookupEnabled: false, allowEnd: true, playing: false, duration: 120000, time: 111000 });
    view.skip(); assert.deepEqual(h.seeks, [Math.ceil(h.media.duration * 1000)]);
    assert.equal(Math.min(parseInt(h.seeks[0], 10) / 1000, h.media.duration), h.media.duration, 'the integer-ms adapter reaches the native clamped endpoint');
});

test('intro and outro share an atomic seek gate that blocks already-rendered competing actions', () => {
    const intro = harness(), outro = harness(), actionGate = { current: null };
    const props = { identity: null, suppliedMarker: { startMs: 1000, endMs: 18000 }, lookupEnabled: false, actionGate, time: 9000 };
    const first = intro.render(props), second = outro.render(props);
    first.skip(); second.skip(); assert.deepEqual(intro.seeks, [18000]); assert.deepEqual(outro.seeks, []);
    assert.equal(outro.render().skip, null);
    intro.media.currentTime = 18; intro.emit('seeked');
    assert.equal(actionGate.current, null); assert.equal(typeof outro.render().skip, 'function');
});


for (const playing of [false, true]) {
    test('explicit video-end outro completes once only after the exact native seek acknowledgment; playing=' + playing, () => {
        const h = harness(), completions = [], actionGate = { current: null };
        const props = { identity: null, suppliedMarker: { startMs: 110000, endMs: 120000 }, lookupEnabled: false,
            allowEnd: true, playing, time: 111000, actionGate, onVideoEnd: () => completions.push('ended') };
        h.render(props).skip();
        assert.deepEqual(completions, [], 'requesting the endpoint must not finish before native acknowledgment');
        h.media.currentTime = 119.9; h.emit('seeked');
        assert.deepEqual(h.confirmed, [], 'the ordinary 250ms seek tolerance must not finish short of the video endpoint');
        h.media.currentTime = 120; h.media.seeking = true; h.emit('seeked');
        assert.deepEqual(completions, [], 'an in-flight seek cannot finish playback');
        h.media.seeking = false; h.emit('seeked'); h.emit('seeked');
        assert.deepEqual(h.confirmed, [120000]);
        assert.deepEqual(completions, ['ended']);
        assert.equal(actionGate.current, null);
        assert.equal(h.render({ time: 120000 }).undo, null, 'finishing the video does not promise Undo after navigation');
    });
}

test('fractional native video end must acknowledge its exact endpoint before completion', () => {
    const h = harness(), completions = [];
    h.media.duration = 120.0005; h.media.seekable.end = () => h.media.duration;
    h.render({ identity: null, suppliedMarker: { startMs: 110000, endMs: 120000 }, lookupEnabled: false,
        allowEnd: true, playing: false, duration: 120000, time: 111000,
        onVideoEnd: () => completions.push('ended') }).skip();
    h.media.currentTime = 120; h.emit('seeked');
    assert.deepEqual(h.confirmed, []);
    assert.deepEqual(completions, []);
    h.media.currentTime = h.media.duration; h.emit('seeked');
    assert.deepEqual(h.confirmed, [120000]);
    assert.deepEqual(completions, ['ended']);
});

test('interior outro and its Undo never invoke video completion', () => {
    const h = harness(), completions = [];
    h.render({ identity: null, suppliedMarker: { startMs: 90000, endMs: 110000 }, lookupEnabled: false,
        allowEnd: true, playing: false, time: 95000, onVideoEnd: () => completions.push('ended') }).skip();
    h.media.currentTime = 110; h.emit('seeked');
    h.render({ time: 110000 }).undo();
    h.media.currentTime = 95; h.emit('seeked');
    assert.deepEqual(h.confirmed, [110000, 95000]);
    assert.deepEqual(completions, []);
});

test('old endpoint acknowledgments cannot finish a changed source, account or duration', () => {
    for (const change of ['session', 'account', 'duration']) {
        const h = harness(), completions = [];
        h.render({ identity: null, suppliedMarker: { startMs: 110000, endMs: 120000 }, lookupEnabled: false,
            allowEnd: true, playing: false, time: 111000, onVideoEnd: () => completions.push('ended') }).skip();
        if (change === 'session') h.render({ session: { id: 'new-source' } }, false);
        if (change === 'account') h.setOwner(false);
        if (change === 'duration') h.media.duration = 121;
        h.media.currentTime = 120; h.emit('seeked');
        assert.deepEqual(completions, [], change);
        assert.deepEqual(h.confirmed, [], change);
    }
});
