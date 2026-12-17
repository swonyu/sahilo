const test = require('node:test');
const assert = require('node:assert/strict');
const { getSoundRecovery, restorePlayerSound } = require('../src/routes/Player/soundRecovery');
const { recoverToSources } = require('../src/routes/Player/playbackRecovery');

test('unknown track metadata does not claim the source lacks audio', () => {
    assert.deepEqual(getSoundRecovery(), { muted: false, zeroVolume: false, canRestoreVolume: false, trackCount: 0 });
    assert.equal(getSoundRecovery({ audioTracks: null }).trackCount, 0);
    assert.equal(getSoundRecovery({ audioTracks: [{ id: '1' }, { id: '2' }] }).trackCount, 2);
});

test('unmute preserves a nonzero volume and changes only muted state', () => {
    const calls = [];
    assert.equal(restorePlayerSound({ muted: true, volume: 21 }, (v) => calls.push(['muted', v]), (v) => calls.push(['volume', v])), true);
    assert.deepEqual(calls, [['muted', false]]);
});

test('zero volume restoration is explicit, bounded and also unmutes when necessary', () => {
    const calls = [];
    restorePlayerSound({ muted: true, volume: 0 }, (v) => calls.push(['muted', v]), (v) => calls.push(['volume', v]));
    assert.deepEqual(calls, [['volume', 50], ['muted', false]]);
});

test('no guessed changes when controls are unavailable or already audible', () => {
    for (const state of [{ volume: null, muted: null }, { volume: 35, muted: false }, { volume: undefined }]) {
        const calls = [];
        assert.equal(restorePlayerSound(state, (v) => calls.push(v), (v) => calls.push(v)), false);
        assert.deepEqual(calls, []);
    }
});

test('explicit 4K quality recovery returns to this episode without a history back loop', () => {
    const calls = [];
    recoverToSources({ sourcePath: '/metadetails/series/test/episode', navigate: (...v) => calls.push(['navigate', ...v]),
        goBack: () => calls.push(['back']), storage: { setItem: (...v) => calls.push(['save', ...v]) },
        notifyQuality: (v) => calls.push(['quality', v]), onLeave: () => calls.push(['pause']) }, 2160);
    assert.deepEqual(calls, [['save', 'streamio-quality-max', '2160'], ['quality', 2160], ['pause'],
        ['navigate', '/metadetails/series/test/episode', { replace: true }]]);
});

test('sound recovery leaves the existing quality preference unchanged', () => {
    const calls = [];
    recoverToSources({ sourcePath: null, navigate: () => calls.push('navigate'), goBack: () => calls.push('back'),
        storage: { setItem: () => calls.push('save') }, notifyQuality: () => calls.push('quality'), onLeave: () => calls.push('pause') }, undefined);
    assert.deepEqual(calls, ['pause', 'back']);
});

const { getSourceFormat, comparePlaybackSources } = require('../src/routes/Player/playbackPolicy');

test('compact release audio labels expose the correct channels', () => {
    for (const name of ['2160p HEVC DDP5.1', '2160p HEVC EAC3.5.1', '2160p HEVC AC35.1', '2160p HEVC DD+5.1']) {
        assert.equal(getSourceFormat({ name }).audio, '5.1 surround');
    }
    assert.equal(getSourceFormat({ name: '2160p HEVC AAC2.0' }).audio, 'Stereo');
    assert.equal(getSourceFormat({ name: '2160p HEVC AACLC2.0' }).audio, 'Stereo');
});

test('compact surround codec labels do not outrank AAC at the same video quality', () => {
    const aac = { name: '2160p HEVC AAC2.0' };
    for (const codec of ['DDP5.1', 'AC35.1', 'DD+5.1', 'TrueHD7.1', 'DTS5.1']) {
        assert.ok(comparePlaybackSources(aac, { name: `2160p HEVC ${codec}` }, true) < 0);
    }
});
