const test = require('node:test');
const assert = require('node:assert/strict');
const { booksSearchKey, isBooksSearchCurrent, startBooksSearchRequest } = require('../src/routes/Books/booksSearch');

test('remote search response keys include query and every result-changing filter', () => {
    const base = { query: '  dune ', language: 'all', format: 'all', source: 'all', field: 'title' };
    const key = booksSearchKey(base);
    assert.equal(key, booksSearchKey({ ...base, query: 'dune' }));
    for (const change of [
        { language: 'ar' }, { format: 'audio' }, { source: 'openlibrary' }, { field: 'author' }, { query: 'foundation' },
    ]) assert.notEqual(booksSearchKey({ ...base, ...change }), key);
});

test('cancelled pending request ignores a late response even when transport does not honor abort', async () => {
    let releaseFetch;
    const request = startBooksSearchRequest('/books/api/search?q=old', {
        fetchImpl: () => new Promise((resolve) => { releaseFetch = resolve; }),
    });
    await Promise.resolve();
    request.cancel();
    releaseFetch({ ok: true, status: 200, json: async () => ({ results: ['stale'] }) });
    assert.equal(await request.promise, null);
    assert.equal(request.signal.aborted, true);
});

test('search timeout invokes the failed-state callback and aborts transport', async () => {
    let fireTimeout, failed = false;
    const timers = { setTimeout(callback, delay) { assert.equal(delay, 50); fireTimeout = callback; return 9; }, clearTimeout(id) { assert.equal(id, 9); } };
    const request = startBooksSearchRequest('/books/api/search?q=slow', {
        fetchImpl: (_url, options) => new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))),
        timeoutMs: 50, timers, onTimeout() { failed = true; },
    });
    await Promise.resolve();
    fireTimeout();
    await assert.rejects(request.promise, { name: 'AbortError' });
    assert.equal(failed, true);
    assert.equal(request.signal.aborted, true);
});

test('401 and 403 searches invalidate the session and reject the request', async () => {
    for (const status of [401, 403]) {
        let expired = 0;
        const request = startBooksSearchRequest('/books/api/search?q=private', {
            fetchImpl: async () => ({ ok: false, status }), onSessionExpired() { expired += 1; },
        });
        await assert.rejects(request.promise, { code: 'session_expired' });
        assert.equal(expired, 1);
        request.cancel();
    }
});

test('pending results remain hidden until a response is tagged with the active request key', () => {
    const key = booksSearchKey({ query: 'Dune', language: 'en', format: 'pdf', source: 'obp', field: 'title' });
    assert.equal(isBooksSearchCurrent(null, key), false);
    assert.equal(isBooksSearchCurrent(`${key} `, key), false);
    assert.equal(isBooksSearchCurrent(key, key), true);
});
