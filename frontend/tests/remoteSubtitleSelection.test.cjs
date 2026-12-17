const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, response, srt, ass, tick, deferred, plain } = require('./helpers/remoteSubtitleHarness.cjs');

test('working SRT stays selected, visible, delayed and previewed during pending/failed replacement; explicit Retry commits', async () => {
    const h = harness(); await h.ready('old', 'مرحبا old'); h.set('extraSubtitlesDelay', 200); const preview = plain(h.state.extraSubtitlesPreview);
    h.add('new'); h.select('new'); await tick(); assert.equal(h.state.selectedExtraSubtitlesTrackId, 'old'); assert.equal(h.state.extraSubtitlesDelay, 200); assert.equal(h.text(), 'مرحبا old'); assert.deepEqual(plain(h.state.extraSubtitlesPreview), preview);
    h.requests.at(-1).reject(new Error('secret URL')); await tick(); assert.equal(h.state.extraSubtitlesLoadState.status, 'failed'); assert.equal(h.state.extraSubtitlesLoadState.previousActive, true); assert.equal(h.text(), 'مرحبا old'); assert.deepEqual(h.loaded, ['old']); assert.equal(h.errors.length, 0);
    h.command('retryExtraSubtitlesTrack', { id: 'new', requestId: h.state.extraSubtitlesLoadState?.requestId }); await tick(); h.requests.at(-1).resolve(response(srt('جديد new'))); await tick();
    assert.equal(h.state.selectedExtraSubtitlesTrackId, 'new'); assert.equal(h.text(), 'جديد new'); assert.equal(h.state.extraSubtitlesDelay, 0); assert.equal(h.state.extraSubtitlesLoadState, null); assert.deepEqual(h.loaded, ['old', 'new']); assert.equal(h.timers.size, 0); h.dispose();
});
test('A then B aborts A and consumes only B, with no stale success/error', async () => {
    const h = harness(); h.add('A'); h.add('B'); h.select('A'); await tick(); h.select('B'); await tick();
    const a = response(srt('A')), b = response(srt('B')); assert.ok(h.requests[0].options.signal.aborted);
    h.requests[1].resolve(b); h.requests[0].resolve(a); await tick(); assert.equal(a.state.reads, 0); assert.ok(a.state.cancelled); assert.deepEqual(h.loaded, ['B']); assert.equal(h.text(), 'B'); h.dispose();
});
for (const action of ['off', 'unload', 'destroy', 'reload', 'embedded', 'local']) test(action + ' cancels pending remote transport and suppresses stale output', async () => {
    const h = harness(); h.add('A'); h.select('A'); await tick(); const pending = h.requests[0];
    if (action === 'off') h.select(null);
    if (action === 'unload' || action === 'destroy') h.command(action);
    if (action === 'reload') h.command('load', { stream: {} });
    if (action === 'embedded') { h.base.emit('propChanged', 'subtitlesTracks', [{ id: 'E', lang: 'ara' }]); h.set('selectedSubtitlesTrackId', 'E'); h.select(null); }
    if (action === 'local') { h.command('addLocalSubtitles', { filename: 'local.srt', buffer: new TextEncoder().encode(srt('local')).buffer }); h.select('LOCAL_0'); }
    assert.ok(pending.options.signal.aborted); const late = response(srt('late')); pending.resolve(late); await tick(); assert.equal(late.state.reads, 0); assert.equal(h.errors.length, 0); assert.deepEqual(h.loaded, action === 'local' ? ['LOCAL_0'] : []); if (action !== 'destroy') h.dispose();
});
test('same pending ID coalesces; unknown ID cannot discard active/pending state; current active ID cancels replacement', async () => {
    const h = harness(); await h.ready('old'); h.add('new'); h.select('new'); h.select('new'); await tick(); assert.equal(h.requests.length, 2);
    h.select('unknown'); assert.equal(h.state.extraSubtitlesLoadState.id, 'new'); h.select('old'); assert.ok(h.requests[1].options.signal.aborted); assert.equal(h.state.extraSubtitlesLoadState, null); assert.equal(h.text(), 'old'); h.dispose();
});
test('one fallback shares deadline and failed Retry is invalid after Off/new session', async () => {
    const h = harness(); h.add('new', { fallbackUrl: 'https://fixture.invalid/fallback.srt' }); h.select('new'); await tick(); h.requests[0].reject(new Error('network')); await tick(); assert.equal(h.requests.length, 2); assert.equal(h.requests[0].options.signal, h.requests[1].options.signal);
    h.advance(15000); await tick(); assert.equal(h.state.extraSubtitlesLoadState.reason, 'timeout'); h.select(null); h.command('retryExtraSubtitlesTrack', { id: 'new', requestId: h.state.extraSubtitlesLoadState?.requestId }); await tick(); assert.equal(h.requests.length, 2);
    h.command('load', { stream: {} }); h.command('retryExtraSubtitlesTrack', { id: 'new', requestId: h.state.extraSubtitlesLoadState?.requestId }); await tick(); assert.equal(h.requests.length, 2); h.dispose();
});
test('oversize primary cannot use fallback as a new resource budget', async () => {
    const h = harness(); h.add('A', { fallbackUrl: 'https://fixture.invalid/fallback.srt' }); h.select('A'); await tick(); h.requests[0].resolve(response(new Uint8Array(2 * 1024 * 1024 + 1))); await tick();
    assert.equal(h.requests.length, 1); assert.equal(h.state.extraSubtitlesLoadState.reason, 'too-large'); h.dispose();
});
test('malformed/empty parsed text leaves old captions and never emits loaded', async () => {
    const h = harness(); await h.ready('old'); h.add('bad'); h.select('bad'); await tick(); h.requests.at(-1).resolve(response('not subtitles')); await tick();
    assert.equal(h.state.selectedExtraSubtitlesTrackId, 'old'); assert.equal(h.state.extraSubtitlesLoadState.reason, 'invalid'); assert.equal(h.text(), 'old'); assert.deepEqual(h.loaded, ['old']); h.dispose();
});
test('styled ASS uses one hidden staged renderer, preserves active renderer on failure, and swaps only after readiness', async () => {
    const h = harness({ styled: true }); h.add('old', { url: 'https://fixture.invalid/old.ass', ass: true }); h.select('old'); await tick(); h.requests[0].resolve(response(ass('old'))); await tick();
    const old = h.renderers.at(-1); assert.equal(old.opacity, 0); old.loads[0].resolve({ id: 'old' }); await tick(); assert.equal(old.opacity, 1); assert.equal(h.state.selectedExtraSubtitlesTrackId, 'old');
    h.add('bad', { url: 'https://fixture.invalid/bad.ass', ass: true }); h.select('bad'); await tick(); h.requests.at(-1).resolve(response(ass('bad'))); await tick(); const failed = h.renderers.at(-1); assert.equal(old.destroyed, 0); failed.loads[0].reject(new Error('render failed')); await tick(); assert.equal(old.destroyed, 0); assert.equal(h.state.selectedExtraSubtitlesTrackId, 'old'); assert.equal(failed.destroyed, 1);
    h.command('retryExtraSubtitlesTrack', { id: 'bad', requestId: h.state.extraSubtitlesLoadState?.requestId }); await tick(); h.requests.at(-1).resolve(response(ass('new'))); await tick(); const next = h.renderers.at(-1); assert.equal(old.destroyed, 0); next.loads[0].resolve({ id: 'bad' }); await tick(); assert.equal(old.destroyed, 1); assert.equal(next.opacity, 1); assert.equal(h.state.selectedExtraSubtitlesTrackId, 'bad'); h.dispose(); assert.equal(next.destroyed, 1);
});
test('Off during ASS staging destroys the hidden renderer and late readiness cannot commit', async () => {
    const h = harness({ styled: true }); h.add('A', { ass: true }); h.select('A'); await tick(); h.requests[0].resolve(response(ass('A'))); await tick(); const stage = h.renderers.at(-1); h.select(null); assert.equal(stage.destroyed, 1); stage.loads[0].resolve({ id: 'A' }); await tick(); assert.deepEqual(h.loaded, []); assert.equal(h.state.selectedExtraSubtitlesTrackId, null); h.dispose();
});
test('stalled asynchronous renderer readiness reaches safe timeout with old captions intact', async () => {
    const h = harness({ styled: true }); await h.ready('old'); h.add('A', { ass: true }); h.select('A'); await tick(); h.requests.at(-1).resolve(response(ass('A'))); await tick(); const stage = h.renderers.at(-1); h.advance(15000); await tick(); assert.equal(stage.destroyed, 1); assert.equal(h.state.extraSubtitlesLoadState.reason, 'timeout'); assert.equal(h.text(), 'old'); h.dispose();
});
test('cancellation while asynchronous parser resolves cannot commit', async () => {
    const pending = deferred(), h = harness({ parser: { parse: () => pending.promise } }); h.add('A'); h.select('A'); await tick(); h.requests[0].resolve(response(srt('A'))); await tick(); h.select(null); pending.resolve({ times: [0], 0: [] }); await tick(); assert.deepEqual(h.loaded, []); h.dispose();
});
test('real decoder and converter preserve remote UTF8 Arabic, UTF16 BOMs and Windows-1256', async () => {
    for (const [lang, bytes, expected] of [
        ['ara', new TextEncoder().encode(srt('مرحبا mixed A')), 'مرحبا mixed A'],
        ['ara', Uint8Array.from([0xff, 0xfe, ...Buffer.from(srt('مرحبا'), 'utf16le')]), 'مرحبا'],
        ['ara', Uint8Array.from([0xfe, 0xff, ...Buffer.from(srt('مرحبا'), 'utf16le').swap16()]), 'مرحبا'],
        ['ara', Uint8Array.from([...new TextEncoder().encode(srt('X').split('X')[0]), 0xe3, 0xd1, 0xcd, 0xc8, 0xc7, 10, 10]), 'مرحبا'],
    ]) { const h = harness(); h.add('A', { lang }); h.select('A'); await tick(); h.requests[0].resolve(response(bytes)); await tick(); assert.equal(h.text(), expected); assert.deepEqual(h.loaded, ['A']); h.dispose(); }
});
test('ASS-to-plain conversion uses the existing upstream converter', async () => {
    const h = harness(); h.add('A', { ass: true }); h.select('A'); await tick(); h.requests[0].resolve(response(ass('مرحبا'))); await tick(); assert.equal(h.text(), 'مرحبا'); assert.deepEqual(h.loaded, ['A']); h.dispose();
});
test('native ASS direct delegation remains explicitly outside browser transport protection', async () => {
    const h = harness({ native: true }); h.add('A', { ass: true, url: 'https://fixture.invalid/A.ass' }); h.select('A'); await tick(); assert.equal(h.requests.length, 0); assert.equal(h.nativeCommands.length, 1); assert.equal(h.nativeCommands[0][1][0], 'sub-add'); h.dispose();
});

test('invalid local replacement preserves committed native ASS until a valid local file commits', async () => {
    const h = harness({ native: true });
    const bytes = (value) => new TextEncoder().encode(value).buffer;
    h.add('A', { ass: true, url: 'https://fixture.invalid/A.ass' }); h.select('A');
    const title = h.nativeCommands.find((entry) => entry[1][0] === 'sub-add')[1][3];
    h.base.emit('propChanged', 'subtitlesTracks', [{ id: 'EMBEDDED_4', nativeExternal: true, nativeExternalTitle: title }]);
    h.set('extraSubtitlesDelay', 1500);
    h.command('addLocalSubtitles', { filename: 'B.srt', buffer: bytes('1\ninvalid subtitle file') }); h.select('LOCAL_0'); await tick();
    assert.equal(h.state.selectedExtraSubtitlesTrackId, 'A');
    assert.equal(h.state.extraSubtitlesDelay, 1500);
    assert.equal(h.state.extraSubtitlesLoadState.previousActive, true);
    assert.ok(!h.nativeCommands.some((entry) => entry[1][0] === 'sub-remove'));
    assert.deepEqual(h.loaded, ['A']);
    h.command('addLocalSubtitles', { filename: 'C.srt', buffer: bytes(srt('مرحبا 123 (ABC)')) }); h.select('LOCAL_1'); await tick(); h.render();
    assert.equal(h.text(), 'مرحبا 123 (ABC)');
    assert.equal(h.state.extraSubtitlesDelay, 0);
    assert.ok(h.nativeCommands.some((entry) => entry[1][0] === 'sub-remove' && entry[1][1] === '4'));
    assert.deepEqual(h.loaded, ['A', 'LOCAL_1']); h.dispose();
});

test('embedded captions remain selected while external replacement fails and clear only on success', async () => {
    const h = harness(); h.base.emit('propChanged', 'subtitlesTracks', [{ id: 'E', lang: 'ara' }]); h.set('selectedSubtitlesTrackId', 'E'); h.add('A'); h.select('A'); await tick();
    assert.equal(h.state.selectedSubtitlesTrackId, 'E'); h.requests[0].reject(new Error('network')); await tick(); assert.equal(h.state.selectedSubtitlesTrackId, 'E'); assert.equal(h.state.extraSubtitlesLoadState.previousActive, true);
    h.command('retryExtraSubtitlesTrack', { id: 'A', requestId: h.state.extraSubtitlesLoadState?.requestId }); await tick(); h.requests[1].resolve(response(srt('A'))); await tick(); assert.equal(h.state.selectedSubtitlesTrackId, null); assert.equal(h.state.selectedExtraSubtitlesTrackId, 'A'); h.dispose();
});
test('new selection clears old failure, repeated retry clicks coalesce and wrong retry IDs do nothing', async () => {
    const h = harness(); h.add('A'); h.add('B'); h.select('A'); await tick(); h.requests[0].reject(new Error('network')); await tick();
    h.command('retryExtraSubtitlesTrack', { id: 'B', requestId: h.state.extraSubtitlesLoadState?.requestId }); await tick(); assert.equal(h.requests.length, 1);
    h.command('retryExtraSubtitlesTrack', { id: 'A', requestId: h.state.extraSubtitlesLoadState?.requestId }); h.command('retryExtraSubtitlesTrack', { id: 'A', requestId: h.state.extraSubtitlesLoadState?.requestId }); await tick(); assert.equal(h.requests.length, 2);
    h.select('B'); await tick(); h.command('retryExtraSubtitlesTrack', { id: 'A', requestId: h.state.extraSubtitlesLoadState?.requestId }); await tick(); assert.equal(h.requests.length, 3); assert.equal(h.state.extraSubtitlesLoadState.id, 'B'); h.dispose();
});
test('additive track list deduplicates IDs and original URLs without replacing active state', async () => {
    const h = harness(); await h.ready('A'); h.add('A'); h.add('alias', { url: 'https://fixture.invalid/A.srt' }); h.command('addExtraSubtitlesTracks', { tracks: [] });
    assert.equal(h.state.extraSubtitlesTracks.length, 1); assert.equal(h.state.selectedExtraSubtitlesTrackId, 'A'); assert.equal(h.text(), 'A'); h.dispose();
});
test('native fullscreen cue model retains old cues while pending and updates only on commit', async () => {
    const h = harness(); await h.ready('old'); h.video.webkitDisplayingFullscreen = true; h.video.listeners.webkitbeginfullscreen();
    const native = h.video.textTracks.at(-1); assert.equal(native.mode, 'showing'); assert.equal(native.cues[0].text, 'old');
    h.add('new'); h.select('new'); await tick(); assert.equal(native.mode, 'showing'); h.requests.at(-1).resolve(response(srt('new'))); await tick(); assert.equal(native.mode, 'disabled'); assert.equal(h.video.textTracks.at(-1).cues[0].text, 'new'); h.dispose();
});
test('real VTT parser accepts a plain VTT fixture; existing SRT conversion strips injected tags', async () => {
    const h = harness(); h.add('V'); h.select('V'); await tick(); h.requests[0].resolve(response('WEBVTT\n\n00:00:00.000 --> 00:00:10.000\nمرحبا VTT\n\n')); await tick(); assert.equal(h.text(), 'مرحبا VTT');
    h.add('S'); h.select('S'); await tick(); h.requests.at(-1).resolve(response(srt('<img src=x onerror=evil()>safe<script>bad</script>'))); await tick(); assert.equal(h.text(), 'safebad'); h.dispose();
});
test('cancelling a stalled body performs no additional read and keeps fallback unused', async () => {
    const h = harness(); h.add('A', { fallbackUrl: 'https://fixture.invalid/fallback.srt' }); h.select('A'); await tick();
    const pending = deferred(); let reads = 0, cancels = 0; h.requests[0].resolve({ ok: true, body: { getReader: () => ({ read() { reads++; return pending.promise; }, cancel() { cancels++; }, releaseLock() {} }) } }); await tick(); h.select(null); pending.resolve({ value: new Uint8Array(1), done: false }); await tick(); assert.equal(reads, 1); assert.ok(cancels); assert.equal(h.requests.length, 1); assert.deepEqual(h.loaded, []); h.dispose();
});

test('a non-Error parser rejection still reaches safe failed state without leaking an unhandled rejection', async () => {
    const h = harness({ parser: { parse: () => Promise.reject(null) } }); h.add('A'); h.select('A'); await tick(); h.requests[0].resolve(response(srt('A'))); await tick(); assert.equal(h.state.extraSubtitlesLoadState.reason, 'invalid'); assert.equal(h.state.extraSubtitlesLoadState.status, 'failed'); assert.equal(h.timers.size, 0); h.dispose();
});
test('late error from an abandoned staged ASS renderer cannot destroy the new active renderer', async () => {
    const h = harness({ styled: true }); h.add('A', { ass: true }); h.add('B', { ass: true }); h.select('A'); await tick(); h.requests[0].resolve(response(ass('A'))); await tick(); const abandoned = h.renderers.at(-1);
    h.select('B'); await tick(); h.requests[1].resolve(response(ass('B'))); await tick(); const current = h.renderers.at(-1); current.loads[0].resolve({ id: 'B' }); await tick();
    abandoned.options.onError(new Error('late old renderer failure'), { id: 'A' }); abandoned.loads[0].resolve({ id: 'A' }); await tick(); assert.equal(h.state.selectedExtraSubtitlesTrackId, 'B'); assert.equal(current.destroyed, 0); assert.deepEqual(h.loaded, ['B']); h.dispose();
});

test('a Retry from an earlier session cannot act when the new session reuses the same failed ID', async () => {
    const h = harness(); h.add('A'); h.select('A'); await tick(); h.requests[0].reject(new Error('old failure')); await tick(); const oldToken = h.state.extraSubtitlesLoadState.requestId;
    h.command('load', { stream: {} }); h.add('A'); h.select('A'); await tick(); h.requests[1].reject(new Error('new failure')); await tick(); const newToken = h.state.extraSubtitlesLoadState.requestId;
    assert.notEqual(newToken, oldToken); h.command('retryExtraSubtitlesTrack', { id: 'A', requestId: oldToken }); await tick(); assert.equal(h.requests.length, 2);
    h.command('retryExtraSubtitlesTrack', { id: 'A', requestId: newToken }); await tick(); assert.equal(h.requests.length, 3); h.dispose();
});

for (const action of ['off', 'switch', 'embedded', 'unload', 'destroy', 'reload']) test('native-capable ordinary SRT browser fetch aborts on ' + action + ' without reading late bytes', async () => {
    const h = harness({ native: true }); h.add('A'); h.select('A'); await tick(); const old = h.requests[0]; assert.ok(old.options.signal); assert.equal(h.nativeCommands.length, 0);
    if (action === 'off') h.select(null);
    if (action === 'switch') { h.add('B'); h.select('B'); }
    if (action === 'embedded') { h.base.emit('propChanged', 'subtitlesTracks', [{ id: 'E', lang: 'ara' }]); h.set('selectedSubtitlesTrackId', 'E'); }
    if (action === 'unload' || action === 'destroy') h.command(action);
    if (action === 'reload') h.command('load', { stream: {} });
    assert.ok(old.options.signal.aborted); const late = response(srt('late')); old.resolve(late); await tick(); assert.equal(late.state.reads, 0); assert.ok(late.state.cancelled); assert.deepEqual(h.loaded, []); assert.equal(h.errors.length, 0); if (action !== 'destroy') h.dispose();
});
test('native-capable browser fallback shares its signal, 2 MiB limit and absolute deadline without claiming transactional UI', async () => {
    const h = harness({ native: true }); h.add('A', { fallbackUrl: 'https://fixture.invalid/fallback.srt' }); h.select('A'); await tick(); h.requests[0].reject(new Error('primary')); await tick();
    assert.equal(h.requests.length, 2); assert.equal(h.requests[0].options.signal, h.requests[1].options.signal); assert.equal(h.state.extraSubtitlesLoadState, null);
    h.advance(15000); await tick(); assert.ok(h.requests[1].options.signal.aborted); assert.equal(h.errors.length, 1); assert.equal(h.errors[0].error.subtitleReason, 'timeout'); h.dispose();
    const large = harness({ native: true }); large.add('B', { fallbackUrl: 'https://fixture.invalid/fallback.srt' }); large.select('B'); await tick(); large.requests[0].resolve(response(new Uint8Array(2 * 1024 * 1024 + 1))); await tick(); assert.equal(large.requests.length, 1); assert.equal(large.errors[0].error.subtitleReason, 'too-large'); large.dispose();
});
test('native-capable ordinary SRT succeeds through bounded byte reads and releases its timer', async () => {
    const h = harness({ native: true }); await h.ready('A', 'مرحبا'); assert.equal(h.text(), 'مرحبا'); assert.deepEqual(h.loaded, ['A']); assert.equal(h.timers.size, 0); h.dispose();
});
test('native delegated ASS timeout uses bounded browser fallback without claiming to bound the native URL download', async () => {
    const h = harness({ native: true }); h.add('A', { ass: true, url: 'https://fixture.invalid/A.ass' }); h.select('A'); await tick(); assert.equal(h.requests.length, 0); assert.equal(h.nativeCommands.length, 1);
    h.advance(10000); await tick(); assert.equal(h.requests.length, 1); assert.ok(h.requests[0].options.signal); h.select(null); assert.ok(h.requests[0].options.signal.aborted); h.dispose();
});
test('native-capable timed-out or cancelled asynchronous parser cannot later emit a loaded event', async () => {
    for (const reason of ['timeout', 'embedded-pending-ack']) {
        const pending = deferred(), h = harness({ native: true, parser: { parse: () => pending.promise } }); h.add('A'); h.select('A'); await tick(); h.requests[0].resolve(response(srt('A'))); await tick();
        if (reason === 'timeout') { h.advance(15000); await tick(); assert.equal(h.errors.length, 1); }
        else { h.base.dispatch = () => {}; h.set('selectedSubtitlesTrackId', 'E'); }
        pending.resolve({ times: [0], 0: [] }); await tick(); assert.deepEqual(h.loaded, []); h.dispose();
    }
});
test('reused staged ASS renderer preserves embedded post-ready error fallback as before external selection', async () => {
    for (const priorExternal of [false, true]) {
        const h = harness({ styled: true });
        if (priorExternal) { h.add('A', { ass: true }); h.select('A'); await tick(); h.requests.at(-1).resolve(response(ass('A'))); await tick(); h.renderers.at(-1).loads[0].resolve({ id: 'A' }); await tick(); }
        const track = { id: 'E', lang: 'ara', label: 'Embedded', _hlsSubtitlePlaylistURL: 'https://fixture.invalid/subtitle1.m3u8' };
        h.base.emit('propChanged', 'subtitlesTracks', [track]); h.command('addEmbeddedASSSources', { sources: [{ id: 1, url: 'https://fixture.invalid/embedded.ass' }] }); h.set('selectedSubtitlesTrackId', 'E'); await tick();
        // Embedded downloads remain explicitly outside this transport milestone.
        h.requests.at(-1).resolve({ ok: true, arrayBuffer: async () => new TextEncoder().encode(ass('E')).buffer }); await tick(); const renderer = h.renderers.at(-1); renderer.loads.at(-1).resolve(track); await tick();
        assert.equal(h.state.assSubtitlesStylingActive, true); const destroys = renderer.destroyed; renderer.options.onError(new Error('post-ready error'), track); await tick();
        assert.equal(h.state.assSubtitlesStylingActive, false); assert.equal(h.errors.length, 1); assert.equal(renderer.destroyed, destroys + 1); assert.equal(h.state.selectedSubtitlesTrackId, 'E'); h.dispose();
    }
});

test('native-capable plain parser commit checks the absolute deadline before emitting loaded even if timer delivery is delayed', async () => {
    const pending = deferred(), h = harness({ native: true, parser: { parse: () => pending.promise } }); h.add('A'); h.select('A'); await tick(); h.requests[0].resolve(response(srt('A'))); await tick();
    h.jump(15001); pending.resolve({ times: [0], 0: [] }); await tick(); assert.deepEqual(h.loaded, []); assert.equal(h.errors.length, 1); assert.equal(h.errors[0].error.subtitleReason, 'timeout'); assert.equal(h.timers.size, 0); h.dispose();
});
test('native delegated ASS web-fallback readiness checks the absolute deadline before loaded even if timer delivery is delayed', async () => {
    const h = harness({ native: true, styled: true }); h.add('A', { ass: true, url: 'https://fixture.invalid/A.ass' }); h.select('A'); h.advance(10000); await tick(); h.requests[0].resolve(response(ass('A'))); await tick(); const renderer = h.renderers.at(-1);
    h.jump(15001); renderer.loads.at(-1).resolve({ id: 'A' }); await tick(); assert.deepEqual(h.loaded, []); assert.equal(h.errors.length, 1); assert.equal(h.errors[0].error.subtitleReason, 'timeout'); assert.equal(h.state.assSubtitlesStylingActive, false); h.dispose();
});
test('a late ASS renderer error cannot revive an expired native-capable browser selection, with timely or delayed timer delivery', async () => {
    for (const clockMethod of ['advance', 'jump']) {
        const h = harness({ native: true, styled: true }); const track = h.add('A', { ass: true, fonts: ['https://fixture.invalid/font.woff'] }); h.select('A'); await tick(); h.requests[0].resolve(response(ass('A'))); await tick(); const renderer = h.renderers.at(-1);
        h[clockMethod](15000); await tick(); renderer.options.onError(new Error('late error'), track); await tick(); assert.deepEqual(h.loaded, []); assert.equal(h.errors.length, 1); assert.equal(h.state.assSubtitlesStylingActive, false); h.dispose();
    }
});

test('a current hidden ASS stage error before readiness or its commit microtask preserves working captions', async () => {
    for (const timing of ['before-ready', 'after-ready-before-commit']) {
        const h = harness({ styled: true }); await h.ready('old'); h.add('A', { ass: true }); h.select('A'); await tick(); h.requests.at(-1).resolve(response(ass('A'))); await tick(); const stage = h.renderers.at(-1);
        if (timing === 'after-ready-before-commit') stage.loads[0].resolve({ id: 'A' });
        stage.options.onError(new Error('current stage failed'), { id: 'A' }); await tick();
        assert.equal(h.state.selectedExtraSubtitlesTrackId, 'old'); assert.equal(h.text(), 'old'); assert.deepEqual(h.loaded, ['old']); assert.equal(h.state.extraSubtitlesLoadState.status, 'failed'); assert.equal(stage.destroyed, 1); assert.equal(h.timers.size, 0);
        if (timing === 'before-ready') { stage.loads[0].resolve({ id: 'A' }); await tick(); assert.deepEqual(h.loaded, ['old']); }
        h.dispose();
    }
});
