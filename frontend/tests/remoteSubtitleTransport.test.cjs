const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createTransport, LIMITS } = require('@stremio/stremio-video/src/withHTMLSubtitles/boundedSubtitleTransport');
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const tick = () => new Promise(setImmediate);
function clock() {
    let time = 0, next = 0; const timers = new Map();
    return { now: () => time, setTimeout(fn, ms) { const id = ++next; timers.set(id, { fn, at: time + ms }); return id; },
        clearTimeout(id) { timers.delete(id); }, advance(ms) { time += ms; for (const [id, timer] of timers) if (timer.at <= time) { timers.delete(id); timer.fn(); } },
        jump(ms) { time += ms; }, timers };
}
function response(chunks, { length = null, ok = true } = {}) {
    let index = 0; const stats = { reads: 0, cancel: 0, release: 0 };
    const reader = { read() { stats.reads++; return index < chunks.length ? Promise.resolve({ value: chunks[index++], done: false }) : Promise.resolve({ done: true }); },
        cancel() { stats.cancel++; return Promise.resolve(); }, releaseLock() { stats.release++; } };
    return { ok, headers: { get: () => length }, body: { getReader: () => reader, cancel: reader.cancel }, stats, reader };
}
function session(fetch) { const time = clock(); const signals = []; const transport = createTransport({ ...time, fetch: (url, options) => { signals.push(options.signal); return fetch(url, options); } }); return { transport, time, signals }; }
const rejects = (promise, reason) => assert.rejects(promise, (error) => error.subtitleReason === reason);

test('exact 2 MiB decoded cap succeeds with a bounded contiguous result and no timer after finish', async () => {
    const r = response([new Uint8Array(LIMITS.responseBytes)]); const h = session(() => r);
    assert.equal((await h.transport.read('https://fixture.invalid/a')).byteLength, LIMITS.responseBytes);
    assert.equal(r.stats.reads, 2); assert.equal(r.stats.release, 1); assert.equal(r.stats.cancel, 0);
    h.transport.finish(); assert.equal(h.time.timers.size, 0);
});
for (const [name, chunks, length] of [
    ['single oversized delivered chunk', [new Uint8Array(LIMITS.responseBytes + 1)], null],
    ['cap plus one across chunks', [new Uint8Array(LIMITS.responseBytes), new Uint8Array(1)], null],
    ['lying short compressed Content-Length', [new Uint8Array(LIMITS.responseBytes + 1)], '12'],
]) test(name + ' aborts, cancels, releases and performs no further read', async () => {
    const r = response(chunks, { length }); const h = session(() => r);
    await rejects(h.transport.read('https://fixture.invalid/oversize'), 'too-large');
    assert.ok(h.signals[0].aborted); assert.ok(r.stats.cancel); assert.equal(r.stats.release, 1); assert.equal(r.stats.reads, chunks.length); assert.equal(h.time.timers.size, 0);
});
test('oversized declared response is rejected before acquiring a reader', async () => {
    const r = response([], { length: String(LIMITS.responseBytes + 1) }); const h = session(() => r);
    await rejects(h.transport.read('https://fixture.invalid/a'), 'too-large'); assert.equal(r.stats.reads, 0); assert.ok(r.stats.cancel);
});
test('missing or malformed lengths still count all delivered chunks; split Unicode bytes are unchanged', async () => {
    const bytes = new TextEncoder().encode('مرحبا A العربية');
    for (const length of [null, '', '-1', 'NaN', '5bytes', '1.5']) {
        const r = response([...bytes].map(x => Uint8Array.of(x)), { length }); const h = session(() => r);
        assert.deepEqual(new Uint8Array(await h.transport.read('https://fixture.invalid/a')), bytes); h.transport.finish();
    }
});
test('many tiny chunks consume one bounded result', async () => {
    const r = response(Array.from({ length: 4096 }, () => Uint8Array.of(65))); const h = session(() => r);
    assert.equal((await h.transport.read('https://fixture.invalid/a')).byteLength, 4096); h.transport.finish();
});
test('absolute deadline cancels stalled headers even when fetch ignores AbortSignal; late body is not read', async () => {
    const pending = deferred(), h = session(() => pending.promise); const p = h.transport.read('https://fixture.invalid/a');
    await tick(); h.time.advance(15000); await rejects(p, 'timeout'); assert.ok(h.signals[0].aborted);
    const r = response([Uint8Array.of(1)]); pending.resolve(r); await tick(); assert.equal(r.stats.reads, 0); assert.ok(r.stats.cancel); assert.equal(h.time.timers.size, 0);
});
test('stalled body is cancelled and settled without awaiting a stuck cancel promise', async () => {
    const r = response([]); r.reader.read = () => new Promise(() => {}); r.reader.cancel = () => { r.stats.cancel++; return new Promise(() => {}); };
    const h = session(() => r), p = h.transport.read('https://fixture.invalid/a'); await tick(); h.time.advance(15000);
    await rejects(p, 'timeout'); assert.ok(r.stats.cancel); assert.equal(r.stats.release, 1);
});
test('cancel during headers or body is silent cancellation, not a fresh network attempt', async () => {
    for (const stage of ['headers', 'body']) {
        const pending = deferred(), r = response([]); r.reader.read = () => pending.promise;
        const h = session(() => stage === 'headers' ? pending.promise : r), p = h.transport.read('https://fixture.invalid/a');
        await tick(); h.transport.abort(); await rejects(p, 'cancelled'); await rejects(h.transport.read('https://fixture.invalid/b'), 'cancelled'); assert.equal(h.signals.length, 1); assert.ok(h.signals[0].aborted);
    }
});
test('HTTP failure and reader failure permit one fallback under the same signal and absolute budget', async () => {
    for (const mode of ['http', 'reader']) {
        const a = response([Uint8Array.of(1)], { ok: mode !== 'http' });
        if (mode === 'reader') a.reader.read = () => Promise.reject(new Error('private provider URL'));
        const b = response([Uint8Array.of(2)]); let calls = 0; const h = session(() => calls++ ? b : a);
        await rejects(h.transport.read('https://fixture.invalid/a'), mode === 'http' ? 'http' : 'network');
        h.time.advance(14999); assert.deepEqual([...new Uint8Array(await h.transport.read('https://fixture.invalid/b'))], [2]);
        assert.equal(h.signals[0], h.signals[1]); assert.ok(a.stats.cancel); h.transport.finish();
    }
});
test('fallback does not reset the deadline and no third attempt is allowed', async () => {
    const h = session(() => response([], { ok: false }));
    await rejects(h.transport.read('https://fixture.invalid/a'), 'http'); h.time.advance(14999);
    await rejects(h.transport.read('https://fixture.invalid/b'), 'http'); await rejects(h.transport.read('https://fixture.invalid/c'), 'attempt-limit'); assert.equal(h.signals.length, 2);
    const p = deferred(), g = session((url) => url.endsWith('/a') ? response([], { ok: false }) : p.promise);
    await rejects(g.transport.read('https://fixture.invalid/a'), 'http'); g.time.advance(14999); const next = g.transport.read('https://fixture.invalid/b'); await tick(); g.time.advance(1); await rejects(next, 'timeout');
});
test('two exact response caps total 4 MiB and consume the entire attempt budget', async () => {
    const h = session(() => response([new Uint8Array(LIMITS.responseBytes)]));
    for (const target of ['a', 'b']) assert.equal((await h.transport.read('https://fixture.invalid/' + target)).byteLength, LIMITS.responseBytes);
    await rejects(h.transport.read('https://fixture.invalid/c'), 'attempt-limit');
});
test('clock deadline is checked even before a delayed timer callback runs', async () => {
    const h = session(() => response([Uint8Array.of(1)])); h.time.jump(15001);
    await rejects(h.transport.read('https://fixture.invalid/a'), 'timeout'); assert.equal(h.signals.length, 0);
});
test('unsupported streamed responses fail closed without arrayBuffer/text compatibility fallbacks', async () => {
    for (const body of [null, {}, { getReader: () => ({ read: () => ({ value: 'not bytes', done: false }), cancel() {}, releaseLock() {} }) }]) {
        let fallback = 0; const h = session(() => ({ ok: true, body, arrayBuffer() { fallback++; }, text() { fallback++; } }));
        await rejects(h.transport.read('https://fixture.invalid/a'), 'unsupported'); assert.equal(fallback, 0); assert.ok(h.signals[0].aborted);
    }
});
test('missing AbortController fails closed without a request', async () => {
    const module = { exports: {} }; vm.runInNewContext(fs.readFileSync(require.resolve('@stremio/stremio-video/src/withHTMLSubtitles/boundedSubtitleTransport'), 'utf8'), { module, setTimeout, clearTimeout, Uint8Array });
    let requests = 0; const h = module.exports.createTransport({ fetch: () => { requests++; } }); await rejects(h.read('https://fixture.invalid/a'), 'unsupported'); assert.equal(requests, 0);
});
test('generic transport failure messages do not leak URL, credentials or provider error text', async () => {
    const h = session(() => Promise.reject(new Error('https://provider.invalid/?secret=private')));
    await assert.rejects(h.transport.read('https://fixture.invalid/a'), error => error.message === 'Subtitle transport: network'); h.transport.finish();
});
