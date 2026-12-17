const test = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const { STORAGE_KEY, MAX_RECORDS, MAX_STORAGE_CHARS, localDocumentId, curatedDocumentId, createProgressStore } = require('../src/routes/Books/booksProgress');
const A = 'a'.repeat(64), B = 'b'.repeat(64), ID = 'c'.repeat(64);
function fixture() {
    const data = new Map(); let owner = A;
    const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
    return { data, storage, setOwner(value) { owner = value; }, store: createProgressStore({ storage, owner: A, currentOwner: () => owner, now: () => 12 }) };
}
const book = { providerId: 'fixture', id: 'book', sourceUrl: 'https://example.test/edition', bytes: 100 };
const pdf = { numPages: 3, fingerprints: ['abcdef1234567890'] };
test('local content hashing ignores filenames but separates same-size changed bytes and curated sources', async () => {
    const one = new TextEncoder().encode('%PDF same ID one'), two = new TextEncoder().encode('%PDF same ID two');
    assert.equal(one.length, two.length);
    const id = await localDocumentId(one, webcrypto);
    assert.equal(id, await localDocumentId(one.slice(), webcrypto));
    assert.notEqual(id, await localDocumentId(two, webcrypto));
    assert.notEqual(id, await curatedDocumentId(book, pdf, webcrypto));
    await assert.rejects(localDocumentId(one, {}), /unavailable/);
    await assert.rejects(localDocumentId(new Uint8Array(), webcrypto), /size/);
});
test('curated identity separates provider, source, edition, length and fingerprint without reading all bytes', async () => {
    const id = await curatedDocumentId(book, pdf, webcrypto);
    for (const change of [{ providerId: 'other' }, { id: 'other' }, { sourceUrl: 'https://example.test/other' }, { editionVersion: 'v2' }, { bytes: 101 }]) assert.notEqual(id, await curatedDocumentId({ ...book, ...change }, pdf, webcrypto));
    assert.notEqual(id, await curatedDocumentId(book, { ...pdf, numPages: 4 }, webcrypto));
    assert.notEqual(id, await curatedDocumentId(book, { ...pdf, fingerprints: ['fedcba0987654321'] }, webcrypto));
    await assert.rejects(curatedDocumentId(book, { ...pdf, fingerprints: [] }, webcrypto));
    await assert.rejects(curatedDocumentId({ ...book, editionVersion: 'a'.repeat(257) }, pdf, webcrypto));
    // Deliberately limited: equal publisher IDs/metadata can describe changed content.
    assert.equal(id, await curatedDocumentId(book, { ...pdf, getData() { throw Error('must not fetch complete PDF'); } }, webcrypto));
});
test('progress is account-scoped, validates page count and allows deliberate backward progress', () => {
    const h = fixture(); h.store.save(ID, 3, 3, true);
    assert.equal(h.store.load(ID, 3).completed, true); assert.equal(h.store.load(ID, 2), null);
    h.store.save(ID, 1, 3, false); assert.equal(h.store.load(ID, 3).page, 1);
    const other = createProgressStore({ storage: h.storage, owner: B, currentOwner: () => B });
    assert.equal(other.load(ID, 3), null); other.save(ID, 2, 3, false);
    h.store.clear(ID); assert.equal(h.store.load(ID, 3), null); assert.equal(other.load(ID, 3).page, 2);
    h.setOwner(B); assert.throws(() => h.store.save(ID, 2, 3, false), /account/); assert.throws(() => h.store.load(ID, 3), /account/); assert.throws(() => h.store.clear(ID), /account/);
});
test('global record and input bounds prevent unbounded history and avoid storing document metadata', () => {
    const h = fixture();
    for (let i = 0; i < MAX_RECORDS + 4; i++) h.store.save(i.toString(16).padStart(64, '0'), 1, 3, false);
    const raw = h.data.get(STORAGE_KEY), value = JSON.parse(raw);
    assert.equal(value.records.length, MAX_RECORDS); assert.ok(raw.length < MAX_STORAGE_CHARS);
    assert.equal(h.store.load('0'.repeat(64), 3), null);
    assert.deepEqual(Object.keys(value.records[0]), ['owner', 'id', 'page', 'pageCount', 'completed', 'updatedAt']);
    assert.doesNotMatch(raw, /https|%PDF|filename|title|secret|token/);
    h.data.set(STORAGE_KEY, 'x'.repeat(MAX_STORAGE_CHARS + 1)); assert.throws(() => h.store.load(ID, 3), /invalid/);
});
test('malformed, unsupported, duplicate, injected and out-of-range records fail closed', () => {
    const h = fixture(); h.store.save(ID, 2, 3, false);
    const good = JSON.parse(h.data.get(STORAGE_KEY));
    const cases = ['null', '{}', '{', JSON.stringify({ ...good, version: 2 }), JSON.stringify({ ...good, extra: true }), JSON.stringify({ ...good, records: [...good.records, ...good.records] })];
    for (const change of [{ owner: 'user' }, { id: 'url' }, { page: 0 }, { page: 4 }, { pageCount: 5001 }, { pageCount: 1.5 }, { completed: 1 }, { updatedAt: -1 }, { updatedAt: Infinity }, { file: '%PDF' }, { __proto__: { page: 1 } }]) {
        const record = { ...good.records[0], ...change };
        if (Object.keys(change).length) cases.push(JSON.stringify({ version: 1, records: [record] }));
    }
    cases.push('{"version":1,"records":[{"__proto__":{"owner":"' + A + '"}}]}');
    for (const value of cases) { h.data.set(STORAGE_KEY, value); assert.throws(() => h.store.load(ID, 3)); assert.throws(() => h.store.save(ID, 1, 3, false)); }
});
test('storage quota or denied access never reports a successful save', () => {
    const storage = { getItem: () => null, setItem() { throw Error('QuotaExceeded'); } };
    const store = createProgressStore({ storage, owner: A, currentOwner: () => A });
    assert.throws(() => store.save(ID, 1, 3, false), /Quota/);
    assert.throws(() => store.clear(ID), /Quota/);
    storage.getItem = () => { throw Error('Denied'); }; assert.throws(() => store.load(ID, 3), /Denied/);
});

test('LSP nested delivery bytes preserve the legacy root-bytes-only progress digest', async () => {
    const legacy = { providerId: 'doab', id: 'doab-20.500.12854-183626',
        sourceUrl: 'https://directory.doabooks.org/handle/20.500.12854/183626',
        publisher: 'Language Science Press', doi: '10.5281/zenodo.12345678' };
    const document = { numPages: 948, fingerprints: ['abcdef1234567890'], getData() { throw Error('Do not fetch complete PDF'); } };
    const expected = '4db2f2af54e02cee65bb162c76545c28c98eb71179f6e2251cc475ccf4a7b6ea';
    assert.equal(await curatedDocumentId(legacy, document, webcrypto), expected);
    for (const bytes of [67432675, 67432676, undefined]) {
        assert.equal(await curatedDocumentId({ ...legacy, pdfDeliverySource: {
            name: 'Language Science Press · Zenodo', url: 'https://zenodo.org/records/12345678', bytes,
        } }, document, webcrypto), expected);
    }
});
test('reviewed large PDF size differentiates editions without changing legacy progress keys', async () => {
    for (const [bytes, expected] of [[undefined, '17cb3dc51ddb7b9a216f5fdb79508bfde50b14d111b94ff05daa7fc029183b47'],
        [100, '16f5761e85224e5e98f2a9a05663dfb84e4160c4044c5ae6b653e5efb23e3cdf'],
        [67108864, 'e12bc91cb512270b804ad0910e4ca6d96bcd7fb8cc826f03380fe7a6225f0a91']]) {
        assert.equal(await curatedDocumentId({ ...book, bytes }, pdf, webcrypto), expected);
    }
    const large = { ...book, providerId: 'doab', bytes: 93140974,
        pdfSource: { name: 'Open Book Publishers · Zenodo', url: 'https://zenodo.org/records/19850808' } };
    assert.notEqual(await curatedDocumentId(large, pdf, webcrypto), await curatedDocumentId({ ...large, bytes: undefined }, pdf, webcrypto));
    assert.notEqual(await curatedDocumentId(large, pdf, webcrypto), await curatedDocumentId({ ...large, bytes: large.bytes - 1 }, pdf, webcrypto));
    assert.equal(await curatedDocumentId({ ...large, pdfSource: undefined }, pdf, webcrypto),
        await curatedDocumentId({ ...large, pdfSource: undefined, bytes: undefined }, pdf, webcrypto));
});

test('Home reading history keeps file kind, page and owner, and recovers an older classic without reporting other accounts', async () => {
    const { loadActualModule } = require('./helpers/actualModuleHarness.cjs');
    const { createClassicProgress } = require('../src/routes/Books/booksClassics');
    const { CLASSIC_BOOKS } = await import('./fixtures/books.mjs');
    const book = CLASSIC_BOOKS[0], file = { id: 'local:00000000-0000-4000-8000-000000000123', title: 'فصل.cbz' };
    let owner = A;
    const store = new Map(), storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), get length() { return store.size; }, key: i => [...store.keys()][i] };
    const mocks = { '../../common/workspaceAccessRequest': { peekWorkspaceAccess: () => ({ accountId: owner }) } };
    const globals = { URLSearchParams, localStorage: storage, window: { dispatchEvent() {} }, fetch: async path => {
        assert.equal(path, '/books/api/classics/editions');
        return new Response(JSON.stringify([{ id: book.id, title: book.title, text: book.editionVersion, sections: book.pageCount }]));
    } };
    const recent = loadActualModule('routes/Books/booksRecent.js', mocks, globals);
    recent.updateRecent(A, file, 2, 3);
    const row = recent.readRecent(A)[0]; assert.equal(row.kind, 'manga'); assert.equal(row.unit, 'Page'); assert.equal(row.page, 2);
    assert.match(recent.recentHref(row), /^#\/manga\?file=/);
    createClassicProgress({ storage, owner: A, currentOwner: () => owner }).save(book.editionVersion, 'text', 2, 0);
    const previous = loadActualModule('routes/Books/previousReading.js', mocks, globals);
    const entries = await previous(A, new AbortController().signal);
    assert.equal(entries.length, 1); assert.equal(entries[0].title, book.title); assert.equal(entries[0].detail, 'Book · Section 3');
    owner = B; recent.updateRecent(A, file, 3, 3);
    assert.equal(recent.readRecent(A).length, 0); assert.equal(recent.readRecent(B).length, 0);
    assert.equal((await previous(B, new AbortController().signal)).length, 0);
    owner = A; assert.equal(recent.readRecent(A)[0].page, 2);
    recent.updateRecent(A, file, 1, 1, true); assert.equal(recent.readRecent(A).length, 0);
});
