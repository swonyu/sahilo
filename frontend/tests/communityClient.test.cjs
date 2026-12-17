require('./fixtures/remoteSources.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadCommunity } = require('../src/routes/Board/communityClient');
const { loadDiscovery } = require('../src/routes/Board/discoveryClient');
const body = (items = []) => ({ items, windowDays: 30, minimumAccounts: 3 });
const response = (value) => ({ ok: true, json: async () => value });
const pick = (id = 'tt123', type = 'movie') => ({ id, type });
const metadata = (id, type) => ({ id, type, name: 'عنوان عربي', poster: null });
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { resolve, promise }; };

test('empty qualifying activity is successful and starts no metadata requests', async () => {
    const calls = [];
    const result = await loadCommunity({ fetchImpl: async (url, options) => {
        calls.push(url);
        assert.equal(options.credentials, 'same-origin');
        assert.equal(options.cache, 'no-store');
        assert.equal(options.headers.Accept, 'application/json');
        return response(body());
    } });
    assert.deepEqual(calls, ['/account/community-popular']);
    assert.deepEqual(result, { items: [], failures: 0, total: 0 });
});

test('public metadata keeps ranking and types, excludes private API fields, and accepts unknown ratings', async () => {
    const calls = [], pending = [];
    const request = loadCommunity({ fetchImpl: async (url, options) => {
        calls.push(url);
        if (url === '/account/community-popular') return response(body([
            { ...pick('tt456', 'series'), username: 'private', count: 3 }, pick(), pick('tt456'),
        ]));
        assert.equal(options.credentials, 'omit');
        assert.equal(options.referrerPolicy, 'no-referrer');
        assert.equal(options.headers, undefined);
        const waiting = deferred(); pending.push({ waiting, url }); return waiting.promise;
    } });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    for (const { waiting, url } of pending.reverse()) {
        const [, type, id] = url.match(/\/meta\/(movie|series)\/(tt\d+)\.json$/);
        waiting.resolve(response({ meta: { ...metadata(id, type), streams: [{ url: 'private' }] } }));
    }
    const result = await request;
    assert.deepEqual(result.items.map(({ id, type }) => ({ id, type })), [pick('tt456', 'series'), pick(), pick('tt456')]);
    assert.equal(result.items[0].imdbRating, null);
    assert.ok(result.items.every((item) => !item.count && !item.username && !item.streams));
    assert.equal(calls.length, 4);
});

test('metadata failure is distinct from empty activity and successful titles remain available', async () => {
    for (const failed of [1, 2]) {
        let count = 0;
        const result = await loadCommunity({ fetchImpl: async (url) => {
            if (url === '/account/community-popular') return response(body([pick(), pick('tt456')]));
            if (++count <= failed) return { ok: false };
            return response({ meta: metadata('tt456', 'movie') });
        } });
        assert.equal(result.total, 2);
        assert.equal(result.failures, failed);
        assert.equal(result.items.length, 2 - failed);
    }
    await assert.rejects(loadCommunity({ fetchImpl: async () => ({ ok: false }) }), /unavailable/);
});

test('invalid API schema and unsafe or oversized title sets never reach a metadata provider', async () => {
    const invalid = [null, {}, body(null), { ...body(), windowDays: 7 }, { ...body(), minimumAccounts: 1 },
        body(Array(13).fill(pick())), body([pick('https://private.invalid/token')]), body([pick('tt123', 'channel')]),
        body([pick('tt123:1:1', 'series')]), body([null]), body([pick('tt' + '1'.repeat(13))])];
    for (const payload of invalid) {
        let calls = 0;
        await assert.rejects(loadCommunity({ fetchImpl: async () => { calls++; return response(payload); } }), /Invalid community/);
        assert.equal(calls, 1);
    }
});

test('already-cancelled calls and transports ignoring cancellation cannot start metadata work', async () => {
    const controller = new AbortController(); controller.abort();
    await assert.rejects(loadCommunity({ signal: controller.signal, fetchImpl: () => assert.fail('request after cancel') }), { name: 'AbortError' });
    const active = new AbortController(), waiting = deferred(); let calls = 0, transport;
    const result = loadCommunity({ signal: active.signal, fetchImpl: async (_url, options) => {
        calls++; transport = options.signal; return waiting.promise;
    } });
    const rejected = assert.rejects(result, { name: 'AbortError' });
    active.abort(); await rejected;
    assert.equal(transport.aborted, true);
    waiting.resolve(response(body([pick()])));
    for (let i = 0; i < 5; i++) await Promise.resolve();
    assert.equal(calls, 1);
});

test('the overall deadline rejects even when fetch ignores abort', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let signal;
    const result = loadCommunity({ fetchImpl: async (_url, options) => { signal = options.signal; return new Promise(() => {}); } });
    const rejected = assert.rejects(result, { name: 'TimeoutError' });
    t.mock.timers.tick(30000); await rejected;
    assert.equal(signal.aborted, true);
});

test('metadata cancellation stops further batches and still rejects the community request', async () => {
    const controller = new AbortController(); let calls = 0;
    const request = loadCommunity({ signal: controller.signal, fetchImpl: async (url, options) => {
        if (url === '/account/community-popular') return response(body(Array.from({ length: 12 }, (_, i) => pick(`tt${i}`))));
        calls++;
        return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    } });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    assert.equal(calls, 3);
    const rejected = assert.rejects(request, { name: 'AbortError' }); controller.abort(); await rejected;
    for (let i = 0; i < 5; i++) await Promise.resolve();
    assert.equal(calls, 3);
});

test('generalized discovery validates seeds, deduplicates requests and preserves caller order', async () => {
    for (const seeds of [null, Array(13).fill(['movie', 'tt1']), [['movie', 'tt1?secret']], [['channel', 'tt1']]])
        await assert.rejects(loadDiscovery({ seeds, fetchImpl: () => assert.fail('unsafe seed fetched') }), TypeError);
    let calls = 0;
    const result = await loadDiscovery({ seeds: [['series', 'tt1'], ['movie', 'tt1'], ['series', 'tt1']], fetchImpl: async (url) => {
        calls++; const [, type, id] = url.match(/\/meta\/(movie|series)\/(tt\d+)\.json$/);
        return response({ meta: metadata(id, type) });
    } });
    assert.equal(calls, 2);
    assert.deepEqual(result.items.map(({ id, type }) => ({ id, type })), [pick('tt1', 'series'), pick('tt1')]);
});
