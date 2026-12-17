// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const { searchReadingSources, inspectSourceTorrent, LIMITS } = require('../src/routes/ReadingTorrents/sourceTransfer');

const HASH = '0123456789abcdef0123456789abcdef01234567';
const OTHER = 'fedcba9876543210fedcba9876543210fedcba98';
const signal = () => new AbortController().signal;

async function withFetch(mock, fn) {
    const previous = global.fetch;
    global.fetch = mock;
    try { return await fn(); } finally { global.fetch = previous; }
}

function record() {
    return {
        id: '42', title: 'Example Volume', sourceUrl: 'https://nyaa.si/view/42', infoHash: HASH, seeders: 3, size: 2048,
        license: { label: 'Public domain' }, readable: true, files: [{ name: 'volume.epub' }],
    };
}

test('search posts only the fixed endpoint and drops licence and file claims', async () => {
    const calls = [];
    await withFetch(async (url, options) => {
        calls.push({ url, options });
        assert.equal(url, '/reading-sources/search');
        return new Response(JSON.stringify({ items: [record()], page: 2, hasNextPage: true }), {
            status: 200, headers: { 'content-type': 'application/json; charset=utf-8' },
        });
    }, async () => {
        const result = await searchReadingSources('a b/c', 'manga', 2, 'a'.repeat(64), signal());
        assert.deepEqual(JSON.parse(calls[0].options.body), { query: 'a b/c', kind: 'manga', page: 2 });
        assert.equal(calls[0].options.method, 'POST');
        assert.equal(calls[0].options.credentials, 'same-origin');
        assert.equal(calls[0].options.redirect, 'error');
        assert.equal(calls[0].options.mode, 'same-origin');
        assert.equal(calls[0].options.headers['X-Streamio-Account'], 'a'.repeat(64));
        assert.equal(calls.length, 1);
        assert.deepEqual(result.items[0], {
            id: '42', title: 'Example Volume', sourceUrl: 'https://nyaa.si/view/42', infoHash: HASH, seeders: 3, size: 2048,
        });
        assert.equal(result.page, 2);
        assert.equal(result.hasNextPage, true);
    });
});

test('search rejects a non-canonical record and a short query before fetch', async () => {
    let calls = 0;
    await withFetch(async () => { calls += 1; throw new Error('network'); }, async () => {
        await assert.rejects(() => searchReadingSources('a', 'books', 1, 'a'.repeat(64), signal()), /2 and 100/);
        assert.equal(calls, 0);
        calls = 0;
        global.fetch = async () => new Response(JSON.stringify({
            items: [{ ...record(), sourceUrl: 'https://evil.example/view/42', infoHash: HASH.toUpperCase() }],
            page: 1, hasNextPage: false,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
        await assert.rejects(() => searchReadingSources('Dune', 'books', 1, 'a'.repeat(64), signal()), /invalid/);
    });
});

test('inspect checks bounded metainfo and the info hash before onInspect', async () => {
    const calls = [];
    let inspected = 0;
    let parsed = 0;
    await withFetch(async (url, options) => {
        calls.push({ url, body: options.body });
        return new Response(Uint8Array.from([100, 52, 58, 105, 110, 102, 111]), {
            status: 200, headers: { 'content-type': 'application/x-bittorrent' },
        });
    }, async () => {
        await inspectSourceTorrent({
            item: { ...record(), kind: 'books', url: 'https://nyaa.si/download/42.torrent' },
            identity: 'a'.repeat(64),
            signal: signal(),
            torrentRequest: async (blob) => { parsed += 1; assert.equal(blob.size, 7); return { hash: HASH }; },
            onInspect: async (blob, gotSignal, item) => { inspected += 1; assert.equal(blob.size, 7); assert.equal(gotSignal.aborted, false); assert.equal(item.kind, 'books'); assert.equal(item.sourceUrl, 'https://nyaa.si/view/42'); },
        });
        assert.deepEqual(calls, [{ url: '/reading-sources/torrent', body: '{"id":"42"}' }]);
        assert.equal(parsed, 1);
        assert.equal(inspected, 1);
        inspected = 0;
        await assert.rejects(() => inspectSourceTorrent({
            item: { ...record(), kind: 'manga' },
            identity: 'a'.repeat(64),
            signal: signal(),
            torrentRequest: async () => ({ hash: OTHER }),
            onInspect: async () => { inspected += 1; },
        }), /does not match/);
        assert.equal(inspected, 0);
    });
});

test('a download URL, an HTML body, and an oversized torrent never become metainfo', async () => {
    let parsed = 0;
    const read = async () => { parsed += 1; return { hash: HASH }; };
    await withFetch(async () => { throw new Error('network'); }, async () => {
        await assert.rejects(() => inspectSourceTorrent({
            item: { ...record(), id: 'https://nyaa.si/download/42.torrent', kind: 'books' },
            identity: 'a'.repeat(64), signal: signal(), torrentRequest: read, onInspect: async () => {},
        }), /invalid/);
        assert.equal(parsed, 0);
    });
    await withFetch(async () => new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } }), async () => {
        await assert.rejects(() => inspectSourceTorrent({
            item: { ...record(), kind: 'books' }, identity: 'a'.repeat(64), signal: signal(), torrentRequest: read, onInspect: async () => {},
        }), /unavailable/);
        assert.equal(parsed, 0);
    });
    await withFetch(async () => new Response(Uint8Array.from([1]), {
        status: 200,
        headers: { 'content-type': 'application/x-bittorrent', 'content-length': String(LIMITS.maxMetaBytes + 1) },
    }), async () => {
        await assert.rejects(() => inspectSourceTorrent({
            item: { ...record(), kind: 'books' }, identity: 'a'.repeat(64), signal: signal(), torrentRequest: read, onInspect: async () => {},
        }), /too large/);
        assert.equal(parsed, 0);
    });
});

test('stale and cancel outcomes stay distinct', async () => {
    await withFetch(async () => new Response('gone', { status: 410, headers: { 'content-type': 'text/plain' } }), async () => {
        await assert.rejects(() => searchReadingSources('Dune', 'books', 1, 'a'.repeat(64), signal()), /no longer available/);
    });
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    await withFetch(async () => { calls += 1; throw new Error('network'); }, async () => {
        await assert.rejects(() => searchReadingSources('Dune', 'books', 1, 'a'.repeat(64), controller.signal), (error) => error.name === 'AbortError');
        assert.equal(calls, 0);
    });
});
