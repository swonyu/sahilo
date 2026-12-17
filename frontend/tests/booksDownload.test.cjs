const test = require('node:test');
const assert = require('node:assert/strict');
const { MAX_DOWNLOAD_BYTES, fetchPdfBlob } = require('../src/routes/Books/booksDownload');
const stream = (bytes) => new ReadableStream({ start(controller) { controller.enqueue(Uint8Array.from(bytes)); controller.close(); } });
const response = (body, status = 200, headers = {}) => new Response(body, { status, headers: { 'content-type': 'application/pdf', ...headers } });
test('PDF download streams bounded bytes and reports progress before creating blob', async () => {
    const progress = [];
    const blob = await fetchPdfBlob('/books/api/pdf/demo?download=1', { fetchImpl: async (url, init) => {
        assert.match(url, /^\/books\/api\/pdf\//); assert.equal(init.credentials, 'same-origin'); return response(stream([37, 80, 68, 70, 45]), 200, { 'content-length': '5' });
    }, onProgress: (received, total) => progress.push([received, total]) });
    assert.equal(blob.type, 'application/pdf'); assert.equal(blob.size, 5); assert.deepEqual(progress, [[5, 5]]);
});
test('download errors, invalid types, truncation and byte bounds stay as in-app errors', async () => {
    await assert.rejects(fetchPdfBlob('/pdf', { fetchImpl: async () => response(JSON.stringify({ error: 'book_unavailable' }), 502, { 'content-type': 'application/json' }) }), (error) => error.status === 502);
    await assert.rejects(fetchPdfBlob('/pdf', { fetchImpl: async () => response('x', 200, { 'content-length': String(MAX_DOWNLOAD_BYTES + 1) }) }), /too_large/);
    await assert.rejects(fetchPdfBlob('/pdf', { maximum: 4, fetchImpl: async () => response(stream([1, 2, 3, 4, 5])) }), /too_large/);
    await assert.rejects(fetchPdfBlob('/pdf', { fetchImpl: async () => response(stream([1, 2]), 200, { 'content-length': '3' }) }), /truncated/);
});
test('stalled PDF response times out as a user-visible error and external cancellation aborts transport', async () => {
    const error = await fetchPdfBlob('/pdf', { timeoutMs: 2, fetchImpl: (_url, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }) }).then(() => null, (reason) => reason);
    assert.equal(error.name, 'TimeoutError'); assert.match(error.message, /timeout/);
    const controller = new AbortController(); let aborted = false;
    const pending = fetchPdfBlob('/pdf', { timeoutMs: 1000, signal: controller.signal, fetchImpl: (_url, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => { aborted = true; reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
    }) });
    controller.abort(); await assert.rejects(pending, /Aborted/); assert.equal(aborted, true);
});

test('download preserves source cooldown and rejects partial or non-PDF data even with the correct MIME', async () => {
    await assert.rejects(fetchPdfBlob('/pdf', { fetchImpl: async () => response('', 503, { 'retry-after': '120' }) }),
        (error) => error.status === 503 && error.retryAfterSeconds === 120);
    await assert.rejects(fetchPdfBlob('/pdf', { fetchImpl: async () => response('%PDF-1.7', 206) }), /pdf_download_http_206/);
    await assert.rejects(fetchPdfBlob('/pdf', { fetchImpl: async () => response('<html>') }), /pdf_download_invalid_signature/);
    const controller = new AbortController(); controller.abort();
    let calls = 0;
    await assert.rejects(fetchPdfBlob('/pdf', { signal: controller.signal, fetchImpl: async () => { calls++; return response('%PDF-1.7'); } }),
        (error) => error.name === 'AbortError');
    assert.equal(calls, 0);
});
