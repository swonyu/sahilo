const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, FakeAudioTrackList } = require('./helpers/nativeAudioHarness.cjs');

const tracks = () => [
    { id: 'same', language: 'en', label: 'English', enabled: true },
    { id: 'same', language: 'ar', label: 'العربية', enabled: false }
];
const audioChanges = h => h.changes.filter(change => ['audioTracks', 'selectedAudioTrackId'].includes(change.name));
async function native(options) { const h = harness(options); await h.load(); await h.metadata(tracks()); return h; }

test('native HLS reports immutable tracks and the actual enabled track with hls null', async () => {
    const h = await native();
    assert.equal(h.instances.length, 0);
    assert.equal(Array.isArray(h.video.audioTracks), false);
    assert.deepEqual(h.plain(h.values.audioTracks).map(({ lang, label, origin, embedded }) => ({ lang, label, origin, embedded })), [
        { lang: 'en', label: 'English', origin: 'EMBEDDED', embedded: true },
        { lang: 'ar', label: 'العربية', origin: 'EMBEDDED', embedded: true }
    ]);
    assert.ok(h.values.audioTracks.every(Object.isFrozen));
    assert.notEqual(h.values.audioTracks[0].id, h.values.audioTracks[1].id, 'Duplicate native IDs do not alias menu choices');
    assert.equal(h.values.selectedAudioTrackId, h.values.audioTracks[0].id);
});

test('native selection enables exactly the requested track and reports the confirmed selection', async () => {
    const h = await native();
    const selected = h.values.audioTracks[1];
    assert.ok(selected);
    h.set('selectedAudioTrackId', selected.id); await h.flush();
    assert.deepEqual(h.video.audioTracks.items.map(track => track.enabled), [false, true]);
    assert.equal(h.values.selectedAudioTrackId, selected.id);
    assert.equal(h.loadedTracks.length, 1);
    assert.equal(h.loadedTracks[0].id, selected.id);
    assert.equal(h.video.muted, false);
});

test('native controls can change or clear enabled audio without being overwritten', async () => {
    const h = await native(); assert.equal(h.values.audioTracks.length, 2);
    const selected = h.values.audioTracks[1].id;
    h.video.audioTracks[0].enabled = false;
    h.video.audioTracks[1].enabled = true; await h.flush();
    assert.equal(h.values.selectedAudioTrackId, selected);
    h.video.audioTracks[1].enabled = false; await h.flush();
    assert.equal(h.values.selectedAudioTrackId, null);
    assert.equal(h.loadedTracks.length, 0, 'No user-choice completion is invented for an external change');
});

test('add/remove events refresh the list and preserve remaining identities', async () => {
    const h = await native(); assert.equal(h.values.audioTracks.length, 2);
    const oldFirst = h.values.audioTracks[0].id, oldSecond = h.values.audioTracks[1].id;
    h.video.audioTracks.remove(h.video.audioTracks[0]); await h.flush();
    assert.equal(h.values.audioTracks.length, 1);
    assert.equal(h.values.audioTracks[0].id, oldSecond);
    assert.equal(h.values.selectedAudioTrackId, null);
    h.set('selectedAudioTrackId', oldFirst); await h.flush();
    assert.equal(h.video.audioTracks[0].enabled, false, 'A removed choice cannot select the shifted index');
    h.video.audioTracks.add({ language: 'ja', label: '日本語' }); await h.flush();
    assert.equal(h.values.audioTracks.length, 2);
    assert.equal(h.values.audioTracks[0].id, oldSecond);
    assert.notEqual(h.values.audioTracks[1].id, oldFirst);
});

test('invalid, null, or unknown native choice leaves current audio intact', async () => {
    const h = await native(); assert.equal(h.values.audioTracks.length, 2);
    for (const value of [null, '', 'EMBEDDED_-1', 'made-up', {}, 1]) h.set('selectedAudioTrackId', value);
    await h.flush();
    assert.deepEqual(h.video.audioTracks.items.map(track => track.enabled), [true, false]);
    assert.equal(h.loadedTracks.length, 0);
});

test('missing native labels/languages and no enabled track have honest defaults', async () => {
    const h = harness(); await h.load(); await h.metadata([{ label: 'Commentary' }, {}]);
    assert.equal(h.values.audioTracks.length, 2);
    assert.equal(h.values.audioTracks[0].label, 'Commentary');
    assert.equal(h.values.audioTracks[1].label, '1');
    assert.equal(h.values.selectedAudioTrackId, null);
    assert.deepEqual(h.video.audioTracks.items.map(track => track.enabled), [false, false]);
});

test('unload clears audio and detaches queued list and metadata callbacks', async () => {
    const h = await native(); assert.equal(h.values.audioTracks.length, 2);
    const list = h.video.audioTracks;
    const callbacks = [...list.listeners('change'), ...list.listeners('addtrack'), ...list.listeners('removetrack'),
        ...h.video.listeners('loadedmetadata')];
    assert.ok(callbacks.length > 0);
    h.command('unload'); const count = audioChanges(h).length;
    assert.deepEqual(h.plain(h.values.audioTracks), []);
    assert.equal(h.values.selectedAudioTrackId, null);
    assert.equal(list.listenerCount(), 0);
    for (const callback of callbacks) callback({ target: list });
    list.add({ label: 'Late old audio', enabled: true }); await h.flush();
    assert.equal(audioChanges(h).length, count);
    assert.deepEqual(h.plain(h.observe('audioTracks')), []);
});

test('a new source owns new IDs and ignores stale selection and old session callbacks', async () => {
    const h = await native(); assert.equal(h.values.audioTracks.length, 2);
    const oldId = h.values.audioTracks[1].id;
    const oldCallbacks = h.video.audioTracks.listeners('change');
    await h.load('https://fixture.invalid/b.m3u8'); await h.metadata(tracks());
    assert.notEqual(h.values.audioTracks[1].id, oldId);
    const count = audioChanges(h).length;
    for (const callback of oldCallbacks) callback({ target: h.video.audioTracks });
    assert.equal(audioChanges(h).length, count);
    h.set('selectedAudioTrackId', oldId); await h.flush();
    assert.deepEqual(h.video.audioTracks.items.map(track => track.enabled), [true, false]);
});

test('metadata can rebind a replaced native AudioTrackList without listening to the old list', async () => {
    const h = await native(); assert.equal(h.values.audioTracks.length, 2);
    const old = h.video.audioTracks;
    h.video.audioTracks = new FakeAudioTrackList([{ language: 'fr', label: 'French', enabled: true }]);
    await h.metadata();
    assert.equal(h.values.audioTracks.length, 1);
    assert.equal(h.values.audioTracks[0].label, 'French');
    assert.equal(old.listenerCount(), 0);
    const count = audioChanges(h).length;
    old.add({ label: 'Stale' }); await h.flush();
    assert.equal(audioChanges(h).length, count);
});

test('browsers without audioTracks expose no fabricated choice', async () => {
    const h = harness({ noNativeAudio: true }); await h.load(); await h.metadata();
    assert.deepEqual(h.plain(h.values.audioTracks), []);
    assert.equal(h.values.selectedAudioTrackId, null);
    h.set('selectedAudioTrackId', 'EMBEDDED_0'); h.command('unload'); h.command('destroy');
});

test('hls.js retains group-aware reporting/selection and ignores native-list events', async () => {
    const h = harness({ hlsSupported: true }); await h.load();
    const hls = h.instances[0], en = { lang: 'en', name: 'English' }, ar = { lang: 'ar', name: 'Arabic' };
    hls.allAudioTracks = [en, ar]; hls.audioTracks = [ar, en]; hls.audioTrack = 1;
    hls.emit('AUDIO_TRACKS_UPDATED');
    assert.equal(h.values.selectedAudioTrackId, 'EMBEDDED_0');
    h.set('selectedAudioTrackId', 'EMBEDDED_1');
    assert.equal(hls.selected[0], ar);
    assert.equal(h.values.selectedAudioTrackId, 'EMBEDDED_1');
    const count = audioChanges(h).length;
    await h.metadata(tracks());
    assert.equal(audioChanges(h).length, count);
    assert.equal(h.video.audioTracks.listenerCount(), 0);
    assert.equal(h.loadedTracks.length, 1);
});

test('audio callbacks from a destroyed hls.js owner do not publish into its native successor', async () => {
    const options = { hlsSupported: true }, h = harness(options); await h.load();
    const old = h.instances[0], callbacks = [...old.handlers.get('AUDIO_TRACKS_UPDATED'), ...old.handlers.get('AUDIO_TRACK_SWITCHED')];
    options.hlsSupported = false;
    await h.load('https://fixture.invalid/native.m3u8'); await h.metadata(tracks());
    const count = audioChanges(h).length;
    for (const callback of callbacks) callback();
    assert.equal(audioChanges(h).length, count);
    assert.equal(old.destroyed, true);
});

test('late content-type resolution cannot attach audio to a superseded source', async () => {
    const h = harness({ deferredContentType: true });
    await h.load('https://fixture.invalid/old.m3u8');
    await h.load('https://fixture.invalid/current.m3u8');
    h.pending[1].resolve('application/vnd.apple.mpegurl'); await h.flush(); await h.metadata(tracks());
    const count = audioChanges(h).length;
    h.pending[0].resolve('application/vnd.apple.mpegurl'); await h.flush();
    assert.equal(h.video.src, 'https://fixture.invalid/current.m3u8');
    assert.equal(audioChanges(h).length, count);
    assert.equal(h.values.audioTracks.length, 2);
});

test('content-type failure still gives the current native source its audio bridge', async () => {
    const h = await native({ rejectContentType: true });
    assert.equal(h.values.audioTracks.length, 2);
    assert.equal(h.values.selectedAudioTrackId, h.values.audioTracks[0].id);
});

test('native audio leaves embedded subtitles and native fullscreen lifecycle working', async () => {
    const h = await native();
    const subtitle = { language: 'ar', label: 'Arabic', mode: 'disabled', cues: [] };
    h.video.textTracks.push(subtitle); h.video.textTracks.onchange();
    h.set('selectedSubtitlesTrackId', 'EMBEDDED_0');
    assert.equal(subtitle.mode, 'showing');
    assert.equal(h.values.selectedSubtitlesTrackId, 'EMBEDDED_0');
    h.set('fullscreen', true); assert.equal(h.values.fullscreen, true);
    h.set('fullscreen', false); assert.equal(h.values.fullscreen, false);
    assert.equal(h.values.audioTracks.length, 2);
});

test('destroy removes native audio listeners and refuses future operations', async () => {
    const h = await native(); assert.equal(h.values.audioTracks.length, 2);
    const list = h.video.audioTracks, callbacks = list.listeners('change');
    h.command('destroy');
    assert.equal(list.listenerCount(), 0);
    assert.equal(h.video.listeners('loadedmetadata').length, 0);
    assert.equal(h.container.children.length, 0);
    const count = audioChanges(h).length;
    for (const callback of callbacks) callback();
    list.add({ label: 'Late', enabled: true }); await h.flush();
    assert.equal(audioChanges(h).length, count);
    assert.throws(() => h.set('selectedAudioTrackId', 'x'), /destroyed/);
});

test('tracks are not exposed before current metadata and emptied clears their availability', async () => {
    const h = harness(); await h.load();
    h.video.audioTracks.replace(tracks()); await h.flush();
    assert.deepEqual(h.plain(h.observe('audioTracks')), []);
    assert.equal(h.observe('selectedAudioTrackId'), null);
    await h.metadata(); assert.equal(h.values.audioTracks.length, 2);
    h.video.readyState = 0; h.video.fire('emptied');
    assert.deepEqual(h.plain(h.values.audioTracks), []);
    assert.equal(h.values.selectedAudioTrackId, null);
    await h.metadata(); assert.equal(h.values.audioTracks.length, 2);
});

test('an AudioTrackList that first appears at metadata is observed', async () => {
    const h = harness({ noNativeAudio: true }); await h.load();
    h.video.audioTracks = new FakeAudioTrackList(tracks());
    await h.metadata(); assert.equal(h.values.audioTracks.length, 2);
    h.video.audioTracks[0].enabled = false; h.video.audioTracks[1].enabled = true; await h.flush();
    assert.equal(h.values.selectedAudioTrackId, h.values.audioTracks[1].id);
});

test('content-type completion after destroy cannot restore source or audio listeners', async () => {
    const h = harness({ deferredContentType: true }); await h.load();
    h.command('destroy'); h.pending[0].resolve('application/vnd.apple.mpegurl'); await h.flush();
    assert.equal(h.video.src, '');
    assert.equal(h.video.audioTracks.listenerCount(), 0);
    assert.equal(h.video.listeners('loadedmetadata').length, 0);
});
