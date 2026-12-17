const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFJS_ROOT, preparePdfRuntime } = require('../src/routes/Books/booksPdfRuntime');
const inventory = require('../scripts/pdfjs-runtime-assets.json');

test('preparation is bounded, versioned and integrity checked; no document or account URL is requested', async () => {
    let active = 0, peak = 0;
    const calls = [], progress = [];
    const result = await preparePdfRuntime({ onProgress: value => progress.push(value), fetchImpl: async (url, options) => {
        active++; peak = Math.max(peak, active); calls.push(url);
        const file = inventory.files.find(asset => PDFJS_ROOT + asset.path === url);
        assert.ok(file);
        assert.equal(options.integrity, file.integrity);
        assert.equal(options.credentials, 'same-origin');
        assert.equal(options.redirect, 'error');
        assert.equal(options.cache, 'force-cache');
        await new Promise(resolve => setImmediate(resolve)); active--;
        // Fetch exposes decoded bytes; compressed wire length must not be
        // compared to the decoded inventory length.
        return new Response(new Uint8Array(file.bytes), { headers: { 'content-length': '10', 'content-encoding': 'gzip' } });
    } });
    assert.equal(peak, 3); assert.equal(calls.length, inventory.files.length);
    assert.equal(new Set(calls).size, inventory.files.length);
    assert.deepEqual(result, { files: inventory.files.length, bytes: inventory.files.reduce((sum, asset) => sum + asset.bytes, 0) });
    assert.equal(progress.at(-1).complete, inventory.files.length);
    assert.ok(calls.every(url => url.startsWith(PDFJS_ROOT) && !url.includes('/api/')));
});

test('cancelled preparation makes no requests; a failed fetch cancels its bounded siblings', async () => {
    const controller = new AbortController(); controller.abort();
    let calls = 0;
    await assert.rejects(preparePdfRuntime({ signal: controller.signal, fetchImpl: async () => { calls++; } }), /cancelled/);
    assert.equal(calls, 0);
    const signals = [];
    await assert.rejects(preparePdfRuntime({ fetchImpl: async (_url, options) => {
        signals.push(options.signal); throw new Error('integrity_or_network_failure');
    } }), /integrity_or_network_failure/);
    assert.equal(signals.length, 3);
    assert.ok(signals.every(signal => signal.aborted));
});

test('preparation rejects login/error pages and truncated or oversized resource bodies', async () => {
    for (const make of [
        () => new Response('login', { headers: { 'content-type': 'text/html' } }),
        () => new Response('denied', { status: 401 }),
        () => new Response('too short'),
        () => new Response('length mismatch', { headers: { 'content-length': '99999999' } }),
        () => new Response(new Uint8Array(7 * 1024 * 1024)),
    ]) {
        let reported = false;
        await assert.rejects(preparePdfRuntime({ onProgress: () => { reported = true; }, fetchImpl: async () => make() }), /unavailable|size|cancelled/);
        assert.equal(reported, false);
    }
});

test('preparation times out, aborts transfers and never reports ready', async () => {
    let signals = [];
    await assert.rejects(preparePdfRuntime({ timeoutMs: 5, fetchImpl: async (_url, options) => {
        signals.push(options.signal);
        return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true }));
    } }), /timeout/);
    assert.equal(signals.length, 3); assert.ok(signals.every(signal => signal.aborted));
});
