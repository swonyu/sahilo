// Simulated tests with a fake <video> element and fake source links. No real media plays.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runAssistantAction, createActionGate, actionKey } = require('../src/App/assistantActions');
const { createPlayback } = require('../src/App/assistantPlayback');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function fakeVideo({ paused = true, muted = false, volume = 1, playRejects = null, pauseOnUnmute = false } = {}) {
    const video = { paused, readyState: 4, currentTime: 10, duration: 1000, error: null, ended: false, volume, videoWidth: 1920, videoHeight: 1080,
        _muted: muted,
        get muted() { return this._muted; },
        set muted(value) { this._muted = value; if (!value && pauseOnUnmute) this.paused = true; },
        pause() { this.paused = true; },
        async play() { if (playRejects) throw Object.assign(Error('blocked'), { name: playRejects }); this.paused = false; } };
    return video;
}

test('duplicate in-flight requests are joined instead of restarted', async () => {
    const gate = createActionGate();
    let runs = 0;
    const slow = () => { runs += 1; return wait(30).then(() => ({ ok: true, run: runs })); };
    const a = gate.run({ action: 'play', query: 'Heat' }, slow);
    const b = gate.run({ query: ' heat ', action: 'play' }, slow);
    assert.equal(a, b);
    assert.deepEqual(await a, { ok: true, run: 1 });
    assert.equal(runs, 1);
    assert.equal(gate.pending(), null);
    assert.equal(actionKey({ action: 'play', query: 'Heat' }), actionKey({ query: 'HEAT', action: 'play' }));
});

test('a different request cancels the stale one; status and help do not', async () => {
    const gate = createActionGate();
    const signals = [];
    const capture = (signal) => { signals.push(signal); return wait(20).then(() => (signal.aborted ? 'cancelled' : 'done')); };
    const first = gate.run({ action: 'play', query: 'Heat' }, capture);
    await wait(1);
    const status = gate.run({ action: 'status' }, (signal) => ({ signal }));
    assert.equal((await status).signal, undefined);
    assert.equal(signals[0].aborted, false, 'status leaves the pending play running');
    const second = gate.run({ action: 'play', query: 'Alien' }, capture);
    assert.equal(await first, 'cancelled');
    assert.equal(await second, 'done');
    const third = gate.run({ action: 'play', query: 'Up' }, capture);
    await wait(1);
    gate.cancel();
    assert.equal(await third, 'cancelled');
});

test('Stop before a queued action executes prevents navigation or playback from starting', async () => {
    const gate = createActionGate();
    let acted = false;
    const pending = gate.run({ action: 'search', query: 'Alien' }, () => { acted = true; return { ok: true }; });
    gate.cancel();
    assert.equal((await pending).state, 'cancelled');
    assert.equal(acted, false);
});

test('controls report what the player actually did', async () => {
    const video = fakeVideo({ paused: false });
    assert.equal((await runAssistantAction({ action: 'pause' }, { video })).state, 'paused');
    assert.equal(video.paused, true);
    const resumed = await runAssistantAction({ action: 'resume' }, { video });
    assert.deepEqual([resumed.ok, resumed.state], [true, 'playing']);
    const blocked = await runAssistantAction({ action: 'resume' }, { video: fakeVideo({ playRejects: 'NotAllowedError' }) });
    assert.deepEqual([blocked.ok, blocked.state], [false, 'interaction_required']);
    const seek = await runAssistantAction({ action: 'seek', value: 30 }, { video });
    assert.equal(seek.seconds, 40);
    const status = await runAssistantAction({ action: 'status' }, { video: fakeVideo({ muted: true, volume: 0.5 }) });
    assert.deepEqual([status.muted, status.volume], [true, 50]);
});

test('volume unmutes when asked for sound, and admits when the browser blocks it', async () => {
    const muted = fakeVideo({ paused: false, muted: true });
    const ok = await runAssistantAction({ action: 'volume', value: 60 }, { video: muted });
    assert.deepEqual([ok.ok, ok.volume, ok.muted], [true, 60, false]);
    const strict = fakeVideo({ paused: false, muted: true, pauseOnUnmute: true });
    const blocked = await runAssistantAction({ action: 'volume', value: 60 }, { video: strict });
    assert.deepEqual([blocked.ok, blocked.muted], [false, true]);
    assert.match(blocked.message, /still muted/);
    assert.equal(strict.muted, true, 'playback was restored muted rather than left paused');
    const silent = await runAssistantAction({ action: 'volume', value: 0 }, { video: fakeVideo({ muted: true }) });
    assert.equal(silent.ok, true);
});

test('invalid, unknown and out-of-range requests are refused without acting', async () => {
    let navigated = 0;
    const deps = { video: fakeVideo(), navigate: () => { navigated += 1; }, quality: () => { throw Error('must not run'); } };
    for (const input of [null, 'play', { action: 'rm -rf' }, { action: 'open_title', id: '../admin', type: 'movie' },
        { action: 'open_title', id: 'tt0111161', type: 'tv' }, { action: 'search', query: 'x'.repeat(101) }, { action: 'search', query: '  ' },
        { action: 'quality', value: 9999 }, { action: 'seek', value: 601 }, { action: 'seek', value: Infinity }, { action: 'volume', value: 101 },
        { action: 'volume', value: -1 }]) {
        assert.equal((await runAssistantAction(input, deps)).ok, false, JSON.stringify(input));
    }
    assert.equal(navigated, 0);
    assert.equal((await runAssistantAction({ action: 'pause' }, { video: null })).ok, false);
});

test('play_visible reports playing only after playback is confirmed', async () => {
    let route = '#/detail/movie/tt0113277/tt0113277';
    const video = fakeVideo({ paused: true });
    const link = { click() { route = '#/player/a/b/c/movie/tt0113277/tt0113277'; } };
    const getLinks = () => [{ link, resolution: 1080, codec: 'H.264', href: '#/player/a/b/c/movie/tt0113277/tt0113277', visible: true }];
    const chooseSource = (links) => links[0] || null;
    const playback = createPlayback({ getLinks, chooseSource, getRoute: () => route, getVideo: () => video, navigate() { return undefined; }, getState: async () => null,
        sleep: async () => { if (!video.paused) video.currentTime += 1; } });
    const result = await runAssistantAction({ action: 'play_visible' }, { playback });
    assert.deepEqual([result.ok, result.state], [true, 'playing']);

    const blocked = fakeVideo({ paused: true, playRejects: 'NotAllowedError' });
    route = '#/detail/movie/tt0113277/tt0113277';
    const playback2 = createPlayback({ getLinks, chooseSource, getRoute: () => route, getVideo: () => blocked, navigate() { return undefined; }, getState: async () => null, sleep: async () => undefined });
    const needsTap = await runAssistantAction({ action: 'play_visible' }, { playback: playback2 });
    assert.deepEqual([needsTap.ok, needsTap.state], [false, 'interaction_required']);

    const none = createPlayback({ getLinks: () => [], chooseSource, getRoute: () => route, getVideo: () => null, navigate() { return undefined; }, getState: async () => null });
    assert.equal((await none.playVisible()).state, 'source_unavailable');

    const controller = new AbortController();
    controller.abort();
    const cancelled = createPlayback({ getLinks, chooseSource, getRoute: () => route, getVideo: () => video, navigate() { return undefined; }, getState: async () => null, signal: controller.signal });
    assert.equal((await cancelled.playVisible()).state, 'cancelled');
});
