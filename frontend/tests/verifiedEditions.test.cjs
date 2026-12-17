const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const bencode = require('bencode');
const { createEditionAccess, getVerifiedEdition } = require('../src/routes/ReadingTorrents/verifiedEditions');
const hash = (kind, bytes) => createHash(kind).update(bytes).digest('hex');
const one = 'a'.repeat(64), two = 'b'.repeat(64);
const pdf = Buffer.from('%PDF-1.7\nA synthetic test edition.\n%%EOF');
function fixture(change = {}) {
    const name = 'Edition 1 (demo).pdf', archiveId = 'test-edition';
    const info = { name: archiveId, files: [{ length: pdf.length, path: [name] }], 'piece length': 16384, pieces: createHash('sha1').update(pdf).digest() };
    const meta = { info, 'url-list': ['https://archive.org/download/'] };
    change.meta?.(meta);
    const raw = bencode.encode(meta);
    const key = 'one-piece';
    const entry = { key, archiveId, name, size: pdf.length, id: hash('sha1', bencode.encode(info)) + ':0', sha256: hash('sha256', pdf), torrent: raw.toString('base64') };
    Object.assign(entry, change.entry);
    const pin = hash('sha256', JSON.stringify(['reading-edition-v1', key, entry.archiveId, entry.name, entry.id, entry.size, entry.sha256, hash('sha256', raw)]));
    const available = new Map(), requests = [];
    let identity = one, source;
    const api = createEditionAccess({ commitments: { [key]: pin },
        storage: () => ({ getItem: (k) => available.get(k), setItem: (k, v) => available.set(k, v) }),
        fetchImpl: async (url, options) => {
            requests.push({ url, options });
            if (url === '/workspace-access.json') return Response.json({ accountId: identity });
            const response = source ? source() : new Response(pdf, { headers: { 'Content-Type': 'application/pdf', 'Content-Length': String(pdf.length) } });
            if (!response.url) Object.defineProperty(response, 'url', { value: url });
            return response;
        },
    });
    return { ...api, entry, config: { version: 1, editions: [entry] }, requests, available,
        login: (value) => { identity = value; }, setSource: (value) => { source = value; } };
}

test('imports an approved torrent for this account and resolves its original shelf ID', async () => {
    const h = fixture();
    assert.deepEqual(await h.listAvailableEditions(undefined, one), []);
    const editions = await h.importVerifiedEditions(JSON.stringify(h.config), one);
    const selected = getVerifiedEdition('one-piece', editions);
    assert.equal(selected.id, h.entry.id);
    assert.equal(selected.name, h.entry.name);
    assert.equal(selected.kind, 'manga');
    assert.equal(getVerifiedEdition('other', editions), null);
    assert.equal(getVerifiedEdition('one-piece', null), null);
    assert.deepEqual(await h.listAvailableEditions(undefined, one), editions);
    h.login(two);
    assert.deepEqual(await h.listAvailableEditions(undefined, two), []);
    await assert.rejects(h.listAvailableEditions(undefined, one), /account changed/);
    await assert.rejects(h.downloadVerifiedEdition('one-piece', two), /Connect/);
});

test('imports atomically and refuses modified records, unknown editions, URLs and oversized files', async () => {
    const h = fixture();
    const before = await h.importVerifiedEditions(h.config, one);
    for (const patch of [{ key: 'extra' }, { archiveId: 'https://another.example' }, { name: '../other.pdf' }, { url: 'https://another.example/file' },
        { sha256: '0'.repeat(64) }, { size: h.entry.size + 1 }, { id: h.entry.id + '1' }, { torrent: h.entry.torrent.slice(0, -2) }]) {
        await assert.rejects(h.importVerifiedEditions({ version: 1, editions: [{ ...h.entry, ...patch }] }, one), /verified/);
    }
    await assert.rejects(h.importVerifiedEditions('x'.repeat(131073), one), /verified/);
    await assert.rejects(h.importVerifiedEditions({ version: 1, editions: [h.entry, h.entry] }, one), /verified/);
    assert.deepEqual(await h.listAvailableEditions(undefined, one), before);
    assert.equal(h.requests.some(({ url }) => !url.startsWith('/')), false);
});

test('requires a matching infohash, item directory, file index, filename, length, and Archive HTTPS webseed', async () => {
    const changes = [{ entry: { id: '1'.repeat(40) + ':0' } }, { entry: { archiveId: 'different-item' } },
        { entry: { name: 'Other.pdf' } }, { entry: { size: pdf.length + 1 } },
        { meta: (m) => { m['url-list'] = ['https://archive.org.other.example/download/']; } }];
    for (const change of changes) {
        const h = fixture(change);
        await assert.rejects(h.importVerifiedEditions(h.config, one));
        assert.equal(h.available.size, 0);
    }
});

test('downloads the verified edition using credential-free CORS, validates the entire PDF and reports progress', async () => {
    const h = fixture(), progress = [];
    await h.importVerifiedEditions(h.config, one);
    const { file, blob } = await h.downloadVerifiedEdition('one-piece', one, undefined, (...v) => progress.push(v));
    assert.deepEqual(Buffer.from(await blob.arrayBuffer()), pdf);
    assert.equal(file.id, h.entry.id);
    assert.deepEqual(progress.at(-1), [pdf.length, pdf.length]);
    const source = h.requests.find(({ url }) => url.startsWith('https://'));
    assert.equal(source.url, 'https://archive.org/cors/test-edition/Edition%201%20(demo).pdf');
    assert.equal(source.options.credentials, 'omit');
    assert.equal(source.options.redirect, 'error');
    assert.equal(source.options.mode, 'cors');
    assert.equal(source.options.referrerPolicy, 'no-referrer');
    assert.equal(h.requests.at(-1).url, '/workspace-access.json');
});

test('discard downloads whose size, hash, source, or active account changes', async () => {
    const h = fixture();
    await h.importVerifiedEditions(h.config, one);
    const pdfResponse = (data) => new Response(data, { headers: { 'Content-Type': 'application/pdf' } });
    for (const source of [() => pdfResponse(pdf.subarray(0, -1)), () => pdfResponse(Buffer.concat([pdf, Buffer.from('x')])),
        () => pdfResponse(Buffer.concat([pdf.subarray(0, -1), Buffer.from('z')])),
        () => Object.defineProperty(pdfResponse(pdf), 'url', { value: 'https://outside.example/book.pdf' })]) {
        h.setSource(source);
        await assert.rejects(h.downloadVerifiedEdition('one-piece', one));
    }
    h.setSource(() => { h.login(two); return pdfResponse(pdf); });
    await assert.rejects(h.downloadVerifiedEdition('one-piece', one), /account changed/);
    await assert.rejects(h.downloadVerifiedEdition('one-piece', one, AbortSignal.abort()));
});
