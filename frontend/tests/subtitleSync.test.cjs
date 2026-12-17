const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, response, ass, tick } = require('./helpers/remoteSubtitleHarness.cjs');

test('browser captions follow actual media position between sparse time events', async () => {
    const h = harness({ mediaClock: true }); await h.ready('voice');
    h.video.currentTime = 10.1; h.render(); assert.equal(h.text(), '');
    h.video.currentTime = 0.5; h.render(); assert.equal(h.text(), 'voice'); h.dispose();
});

test('browser captions do not run ahead while playback stalls or event delivery is late', async () => {
    const h = harness({ mediaClock: true }); await h.ready('voice');
    h.base.emit('propChanged', 'paused', false); h.jump(15000); h.render();
    assert.equal(h.text(), 'voice'); h.dispose();
});

test('browser caption clock follows pause, rate changes and backward seeks exactly', async () => {
    const h = harness({ mediaClock: true }); await h.ready('voice');
    h.base.emit('propChanged', 'time', 10100); h.video.currentTime = 10.1;
    h.base.emit('propChanged', 'paused', false); h.render(); assert.equal(h.text(), '');
    h.video.currentTime = 9.9; h.base.emit('propChanged', 'time', 9900); h.render(); assert.equal(h.text(), 'voice');
    h.base.emit('propChanged', 'paused', true); h.jump(20000); h.render(); assert.equal(h.text(), 'voice');
    h.base.emit('propChanged', 'playbackSpeed', 2); h.base.emit('propChanged', 'paused', false);
    h.video.currentTime = 10.1; h.render(); assert.equal(h.text(), ''); h.dispose();
});

test('styled ASS receives the same media clock without stale extrapolation', async () => {
    const h = harness({ mediaClock: true, styled: true });
    h.add('A', { ass: true }); h.select('A'); await tick(); h.requests[0].resolve(response(ass('voice'))); await tick();
    const renderer = h.renderers.at(-1); renderer.loads[0].resolve({ id: 'A' }); await tick();
    h.video.currentTime = 42.125; h.render(); assert.equal(renderer.time, 42125); h.dispose();
});

test('fallback caption interpolation uses monotonic time across system clock jumps', async () => {
    const h = harness(); await h.ready('voice'); h.base.emit('propChanged', 'paused', false);
    h.wallJump(3600000); h.render(); assert.equal(h.text(), 'voice');
    h.jump(10000); h.wallJump(-7200000); h.render(); assert.equal(h.text(), ''); h.dispose();
});

test('explicit short backward seek resets fallback jitter floor', async () => {
    const h = harness(); await h.ready('voice'); h.base.emit('propChanged', 'paused', false);
    h.base.emit('propChanged', 'time', 10100); h.render(); assert.equal(h.text(), '');
    h.set('time', 9900); h.render(); assert.equal(h.text(), 'voice'); h.dispose();
});

test('native fullscreen delay edits retime active cues immediately and update preview', async () => {
    const h = harness({ mediaClock: true }); await h.ready('voice');
    h.video.webkitDisplayingFullscreen = true; h.video.listeners.webkitbeginfullscreen();
    const old = h.video.textTracks.at(-1); h.set('extraSubtitlesDelay', 2000);
    assert.equal(old.mode, 'showing'); const active = h.video.textTracks.at(-1); assert.equal(active, old);
    assert.equal(active.mode, 'showing'); assert.equal(active.cues[0].startTime, 2); assert.equal(active.cues[0].endTime, 12);
    assert.equal(h.state.extraSubtitlesPreview[0].isCurrent, false); h.dispose();
});

test('replacement source cannot reuse an old playback clock before new timing arrives', async () => {
    const h = harness({ mediaClock: true }); await h.ready('old'); h.command('load', { stream: {} });
    await h.ready('new'); assert.equal(h.text(), '');
    h.base.emit('propChanged', 'time', 500); h.render(); assert.equal(h.text(), 'new'); h.dispose();
});


test('repeated fullscreen corrections reuse one native track and one cue set', async () => {
    const h = harness({ mediaClock: true }); await h.ready('voice');
    h.video.webkitDisplayingFullscreen = true; h.video.listeners.webkitbeginfullscreen();
    const active = h.video.textTracks.at(-1);
    for (let i = 0; i < 100; i++) h.set('extraSubtitlesDelay', i * 100);
    assert.equal(h.video.textTracks.length, 1); assert.equal(active.cues.length, 1);
    assert.equal(active.cues[0].startTime, 9.9); assert.equal(active.cues[0].endTime, 19.9);
    h.set('extraSubtitlesDelay', -20000); assert.equal(active.cues.length, 0);
    h.set('extraSubtitlesDelay', 0); assert.equal(active.cues.length, 1); assert.equal(active.cues[0].startTime, 0); h.dispose();
});

for (const { delay, times, current } of [
    { delay: 2000, times: [[2, 12]], current: false },
    { delay: -2000, times: [[0, 8]], current: true },
    { delay: -20000, times: [], current: false }
]) test(`native captions Off accepts a ${delay}ms correction and retains it for reselection`, async () => {
    const h = harness({ mediaClock: true }); await h.ready('voice');
    h.video.webkitDisplayingFullscreen = true; h.video.listeners.webkitbeginfullscreen();
    const active = h.video.textTracks.at(-1); active.mode = 'disabled';
    assert.equal(active.cues, null);
    const modeChanges = active.modeChanges.length, changed = [];
    h.player.on('propChanged', (name, value) => { if (name === 'extraSubtitlesDelay') changed.push(value); });
    assert.doesNotThrow(() => h.set('extraSubtitlesDelay', delay));
    assert.equal(active.mode, 'disabled'); assert.equal(active.cues, null);
    assert.equal(active.modeChanges.length, modeChanges);
    assert.equal(h.state.extraSubtitlesDelay, delay); assert.deepEqual(changed, [delay]);
    assert.equal(h.state.extraSubtitlesPreview[0].isCurrent, current);
    assert.equal(h.video.textTracks.length, 1);
    active.mode = 'showing';
    assert.deepEqual(Array.from(active.cues, cue => [cue.startTime, cue.endTime]), times);
    h.dispose();
});

test('native captions Off preserves repeated edits and restore without enabling captions', async () => {
    const h = harness({ mediaClock: true }); await h.ready('voice');
    h.set('extraSubtitlesDelay', 2000);
    h.video.webkitDisplayingFullscreen = true; h.video.listeners.webkitbeginfullscreen();
    const active = h.video.textTracks.at(-1); active.mode = 'disabled';
    const modeChanges = active.modeChanges.length, changed = [];
    h.player.on('propChanged', (name, value) => { if (name === 'extraSubtitlesDelay') changed.push(value); });
    for (const delay of [3000, -2000, -20000, 0]) {
        assert.doesNotThrow(() => h.set('extraSubtitlesDelay', delay));
        assert.equal(active.mode, 'disabled'); assert.equal(active.cues, null);
        assert.equal(h.state.extraSubtitlesDelay, delay);
    }
    assert.equal(active.modeChanges.length, modeChanges);
    assert.deepEqual(changed, [3000, -2000, -20000, 0]);
    assert.equal(h.state.extraSubtitlesPreview[0].isCurrent, true);
    assert.equal(h.video.textTracks.length, 1);
    active.mode = 'showing';
    assert.deepEqual(Array.from(active.cues, cue => [cue.startTime, cue.endTime]), [[0, 10]]);
    h.dispose();
});
