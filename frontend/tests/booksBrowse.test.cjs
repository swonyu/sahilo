require('./fixtures/remoteSources.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { browseUrl, browseKey, validBrowsePayload, validBrowseBook, startBrowseRequest, readBrowseJson, MAX_BROWSE_BYTES } = require('../src/routes/Books/booksBrowse');
const { bookCover } = require('../src/routes/Books/booksCovers');
const book = (n) => ({ id: `doab-20.500.12854-${n}`, providerId: 'doab', provider: 'Directory of Open Access Books', title: `Book ${n}`, authors: 'Author', description: 'Description', language: 'English', languageCode: 'en', format: 'PDF', sourceUrl: `https://directory.doabooks.org/handle/20.500.12854/${n}`, license: { label: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' }, rightsNote: 'Check rights.', publisher: 'Publisher', year: 2026, coverUrl: null, accessType: 'open_access_pdf', readUrl: `/books/api/pdf/doab-20.500.12854-${n}`, downloadUrl: `/books/api/pdf/doab-20.500.12854-${n}?download=1` });
const payload = (page = 1, total = 1504) => ({ books: Array.from({ length: Math.min(24, Math.max(0, total - (page - 1) * 24)) }, (_, n) => book((page - 1) * 24 + n)), total, page, pageSize: 24, pages: Math.ceil(total / 24), catalogTotal: 1504, sourceCounts: { obp: 4, doab: 1500 }, snapshot: { source: 'DOAB', fetchedAt: '2026-11-10T11:00:00Z', metadataLicense: { label: 'CC0 1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' } } });
const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

test('the primary catalogue resolves Witcher searches to the Stok translation and keeps older clients compatible', async () => {
    const { createBookCatalogue } = await import('../../gateway/integrations/books-catalogue.mjs');
    const catalogue = createBookCatalogue();
    const capabilities = { openintro: true, includeEditions: true };
    for (const q of ['The Witcher', 'The Last Wish']) {
        const result = catalogue.browse({ q, source: 'orbit', format: 'pdf', language: 'en' }, capabilities);
        assert.equal(validBrowsePayload(result), true);
        assert.deepEqual(result.books.map(row => row.id), ['orbit-the-last-wish-stok']);
        const entry = result.books[0];
        assert.equal(validBrowseBook({ ...entry, sourceUrl: 'https://other.example/' }), false);
        assert.equal(validBrowseBook({ ...entry, readUrl: entry.sourceUrl }), false);
        assert.equal(validBrowseBook({ ...entry, pdfSource: { url: entry.sourceUrl } }), false);
        assert.ok(bookCover(entry).src.includes('9780316055086'));
    }
    assert.equal(catalogue.browse({ q: 'The Last Wish', language: 'ar' }, capabilities).total, 0);
    assert.equal(catalogue.browse({ q: 'The Last Wish' }, { openintro: true }).sourceCounts.orbit, undefined);
});

test('Firenze publisher provenance requires its public catalogue shape and keeps generic size limits', () => {
    const pdfDeliverySource = { name: 'Firenze University Press', url: 'https://books.fupress.com/catalogue/hunting-secrets/16227' };
    const reviewed = { ...book(176751), publisher: 'Firenze University Press', doi: '10.36253/979-12-215-0836-9', pdfDeliverySource };
    assert.equal(validBrowseBook(reviewed), true);
    for (const change of [{ publisher: 'Other' }, { doi: undefined }, { doi: '10.36253/979-12-215-0836-9\n' }, { doi: '10.5281/zenodo.16227' },
        { pdfSource: {} }, { pdfArchive: {} }, { bytes: 64 * 1024 * 1024 + 1 }]) {
        assert.equal(validBrowseBook({ ...reviewed, ...change }), false);
    }
    for (const change of [{ name: 'Other' }, { url: pdfDeliverySource.url + '?token=private' },
        { url: pdfDeliverySource.url + '#part' }, { url: 'https://books.fupress.com.evil.test/catalogue/hunting-secrets/16227' },
        { url: 'https://user:pass@books.fupress.com/catalogue/hunting-secrets/16227' }, { bytes: 3441255 }]) {
        assert.equal(validBrowseBook({ ...reviewed, pdfDeliverySource: { ...pdfDeliverySource, ...change } }), false);
    }
});

test('publisher archive attribution accepts only the reviewed public record shape', () => {
    const pdfSource = { name: 'Open Book Publishers · Zenodo', url: 'https://zenodo.org/records/19851061' };
    assert.equal(validBrowseBook({ ...book(1), pdfSource }), true);
    for (const change of [{ name: 'Unverified publisher' }, { url: 'https://evil.test/records/19851061' },
        { url: pdfSource.url + '?token=private' }, { url: 'https://user:pass@zenodo.org/records/19851061' }]) {
        assert.equal(validBrowseBook({ ...book(1), pdfSource: { ...pdfSource, ...change } }), false);
    }
});
test('additional archive attribution accepts only the exact reviewed DOAB tuple without changing PDF limits', () => {
    const pdfArchive = { name: 'Language Science Press · Zenodo', url: 'https://zenodo.org/records/19091196' };
    const reviewed = { ...book(183630), pdfArchive };
    assert.equal(validBrowseBook(reviewed), true);
    assert.equal(validBrowseBook(book(183630)), true);
    const africanArchive = { name: 'African Minds · Zenodo', url: 'https://zenodo.org/records/2668475' };
    assert.equal(validBrowseBook({ ...book(34020), pdfArchive: africanArchive }), true);
    assert.equal(validBrowseBook({ ...book(34020), pdfArchive }), false);
    assert.equal(validBrowseBook({ ...reviewed, pdfArchive: africanArchive }), false);
    for (const change of [{ id: 'doab-20.500.12854-183631' }, { providerId: 'obp' },
        { pdfArchive: null }, { pdfArchive: [] }, { pdfArchive: 'Zenodo' },
        { pdfArchive: { ...pdfArchive, name: 'Open Book Publishers · Zenodo' } },
        { pdfArchive: { ...pdfArchive, url: 'https://zenodo.org/records/19091197' } },
        { pdfArchive: { ...pdfArchive, url: pdfArchive.url + '?download=1' } },
        { pdfArchive: { ...pdfArchive, url: 'https://zenodo.org.evil.test/records/19091196' } },
        { pdfSource: { name: 'Open Book Publishers · Zenodo', url: 'https://zenodo.org/records/19851061' } },
        { pdfSource: null }, { bytes: 64 * 1024 * 1024 + 1 }]) {
        assert.equal(validBrowseBook({ ...reviewed, ...change }), false, JSON.stringify(change));
    }
});
test('African Minds delivery provenance validates its public publisher class without enabling larger PDFs', () => {
    const pdfDeliverySource = { name: 'African Minds', url: 'https://www.africanminds.co.za/african_sgcs/' };
    const reviewed = { ...book(184989), publisher: 'African Minds', pdfDeliverySource };
    assert.equal(validBrowseBook(reviewed), true);
    assert.equal(validBrowseBook({ ...book(999999), publisher: 'African Minds', pdfDeliverySource }), true);
    assert.equal(validBrowseBook({ ...reviewed, bytes: 64 * 1024 * 1024 }), true);
    for (const change of [{ publisher: 'Unknown Publisher' }, { publisher: 'Language Science Press' },
        { providerId: 'obp' }, { providerId: 'gutenberg' }, { providerId: 'aco' },
        { pdfDeliverySource: null }, { pdfDeliverySource: [] }, { pdfDeliverySource: 'African Minds' },
        { pdfDeliverySource: {} }, { pdfDeliverySource: { ...pdfDeliverySource, name: 'African Minds · Zenodo' } },
        { pdfDeliverySource: { ...pdfDeliverySource, url: 123 } },
        { pdfSource: null }, { pdfArchive: null },
        { pdfSource: { name: 'Open Book Publishers · Zenodo', url: 'https://zenodo.org/records/19851061' } },
        { pdfArchive: { name: 'African Minds · Zenodo', url: 'https://zenodo.org/records/2668475' } },
        { bytes: 64 * 1024 * 1024 + 1 }]) {
        assert.equal(validBrowseBook({ ...reviewed, ...change }), false, JSON.stringify(change));
    }
    for (const url of ['http://www.africanminds.co.za/flow/', 'https://africanminds.co.za/flow/',
        'https://www.africanminds.co.za.evil.test/flow/', 'https://user:pass@www.africanminds.co.za/flow/',
        'https://www.africanminds.co.za:443/flow/', 'https://www.africanminds.co.za/flow/?download=1',
        'https://www.africanminds.co.za/flow/#credit', 'https://www.africanminds.co.za/books/flow/',
        'https://www.africanminds.co.za/flow.pdf', 'https://www.africanminds.co.za/%66low/',
        'https://www.africanminds.co.za//', 'https://www.africanminds.co.za/Flow/',
        pdfDeliverySource.url + '\n', ' ' + pdfDeliverySource.url, 'https://zenodo.org/records/2668475']) {
        assert.equal(validBrowseBook({ ...reviewed, pdfDeliverySource: { ...pdfDeliverySource, url } }), false, url);
    }
});
test('Language Science Press delivery provenance binds its Zenodo record to the exact DOI', () => {
    const pdfDeliverySource = { name: 'Language Science Press · Zenodo', url: 'https://zenodo.org/records/12345678' };
    const reviewed = { ...book(999998), publisher: 'Language Science Press', doi: '10.5281/zenodo.12345678', pdfDeliverySource };
    assert.equal(validBrowseBook(reviewed), true);
    for (const number of ['1', '999999999999999']) {
        assert.equal(validBrowseBook({ ...reviewed, doi: `10.5281/zenodo.${number}`,
            pdfDeliverySource: { ...pdfDeliverySource, url: `https://zenodo.org/records/${number}` } }), true);
    }
    for (const change of [{ publisher: 'African Minds' }, { publisher: 'Unknown Publisher' }, { providerId: 'obp' },
        { doi: undefined }, { doi: null }, { doi: 12345678 }, { doi: '10.5281/zenodo.12345679' },
        { doi: '10.5281/zenodo.12345678\n' }, { doi: '10.5281/ZENODO.12345678' },
        { pdfDeliverySource: { ...pdfDeliverySource, name: 'African Minds' } },
        { pdfArchive: { name: 'Language Science Press · Zenodo', url: 'https://zenodo.org/records/19091196' } },
        { bytes: 64 * 1024 * 1024 + 1 }]) {
        assert.equal(validBrowseBook({ ...reviewed, ...change }), false, JSON.stringify(change));
    }
    for (const number of ['0', '012345678', '1000000000000000', '12345678x']) {
        assert.equal(validBrowseBook({ ...reviewed, doi: `10.5281/zenodo.${number}`,
            pdfDeliverySource: { ...pdfDeliverySource, url: `https://zenodo.org/records/${number}` } }), false, number);
    }
    for (const url of [pdfDeliverySource.url + '/', pdfDeliverySource.url + '?download=1', pdfDeliverySource.url + '#credit',
        pdfDeliverySource.url + '\n', 'https://zenodo.org:443/records/12345678',
        'https://user:pass@zenodo.org/records/12345678', 'https://zenodo.org.evil.test/records/12345678',
        'https://www.africanminds.co.za/flow/']) {
        assert.equal(validBrowseBook({ ...reviewed, pdfDeliverySource: { ...pdfDeliverySource, url } }), false, url);
    }
});
test('LSP nested delivery bytes reject malformed, mixed and misplaced size proof', () => {
    const pdfDeliverySource = { name: 'Language Science Press · Zenodo', url: 'https://zenodo.org/records/12345678', bytes: 67432675 };
    const reviewed = { ...book(183626), publisher: 'Language Science Press', doi: '10.5281/zenodo.12345678', pdfDeliverySource };
    assert.equal(validBrowseBook(reviewed), true);
    assert.equal(validBrowseBook({ ...reviewed, pdfDeliverySource: { ...pdfDeliverySource, bytes: 96 * 1024 * 1024 } }), true);
    for (const bytes of [null, '67432675', 0, -1, 5.5, 64 * 1024 * 1024, 96 * 1024 * 1024 + 1, NaN, Infinity]) {
        assert.equal(validBrowseBook({ ...reviewed, pdfDeliverySource: { ...pdfDeliverySource, bytes } }), false, String(bytes));
    }
    for (const change of [{ file: {} }, { file: null }, { bytes: 10 }, { bytes: null }, { bytes: 67432675 },
        { pdfSource: null }, { pdfArchive: null }, { publisher: 'Other' }, { providerId: 'obp' },
        { doi: '10.5281/zenodo.12345679' }]) {
        assert.equal(validBrowseBook({ ...reviewed, ...change }), false, JSON.stringify(change));
    }
    const african = { ...book(184989), publisher: 'African Minds',
        pdfDeliverySource: { name: 'African Minds', url: 'https://www.africanminds.co.za/african_sgcs/', bytes: 67432675 } };
    assert.equal(validBrowseBook(african), false);
    assert.equal(validBrowseBook({ ...african, pdfDeliverySource: { ...african.pdfDeliverySource, bytes: 10 } }), false);
    assert.equal(validBrowseBook({ ...reviewed, pdfDeliverySource: { ...pdfDeliverySource, bytes: undefined } }), true);
});
test('gateway rights-conflict editions remain valid catalogue rows without enabling reading', () => {
    const original = book(183487);
    const restricted = { ...original, readingRestriction: 'rights_conflict',
        license: { label: 'Licence requires confirmation', url: 'https://www.ledizioni.it/prodotto/con-senso-2/' },
        rightsNote: 'Publisher and archive licensing conflict; reading is unavailable pending confirmation.' };
    assert.equal(validBrowseBook(original), true);
    assert.equal(validBrowseBook(restricted), true);
    assert.equal(restricted.readUrl, original.readUrl);
    assert.equal(restricted.downloadUrl, original.downloadUrl);
    const firenze = { ...book(163333), readingRestriction: 'rights_conflict',
        license: { label: 'Licence requires confirmation', url: 'https://books.fupress.com/catalogue/text-layout-and-medium/14830' },
        rightsNote: 'Figure credits restrict reproduction; reading is unavailable pending confirmation.' };
    assert.equal(validBrowseBook(firenze), true);
    assert.equal(validBrowsePayload({ ...payload(1, 2), books: [restricted, firenze] }), true);
    assert.equal(validBrowseBook({ ...book(183630), readingRestriction: 'rights_conflict' }), false);
    for (const change of [{ providerId: 'obp' }, { rightsNote: '' }, { rightsNote: ' ' },
        { coverUrl: 'https://directory.doabooks.org/bitstream/handle/20.500.12854/163333/cover.jpg' },
        { license: original.license }]) assert.equal(validBrowseBook({ ...restricted, ...change }), false);
    for (const readingRestriction of [null, false, {}, [], ['rights_conflict'], 'unknown', '']) {
        assert.equal(validBrowseBook({ ...restricted, readingRestriction }), false, JSON.stringify(readingRestriction));
    }
});
test('curated publisher archives retain their identity and an unverified edition has no reading actions', () => {
    const curated = { ...book(1), id: 'obp-0043', providerId: 'obp', provider: 'Open Book Publishers',
        sourceUrl: 'https://www.openbookpublishers.com/books/10.11647/obp.0043', accessType: 'verified_pdf',
        readUrl: '/books/api/pdf/obp-0043', downloadUrl: '/books/api/pdf/obp-0043?download=1',
        pdfSource: { name: 'Open Book Publishers · Zenodo', url: 'https://zenodo.org/records/19845998' } };
    assert.equal(validBrowseBook(curated), true);
    for (const url of ['https://evil.test/records/19845998', curated.pdfSource.url + '?token=private']) {
        assert.equal(validBrowseBook({ ...curated, pdfSource: { ...curated.pdfSource, url } }), false);
    }
    const pending = { ...curated, id: 'obp-0109', sourceUrl: 'https://www.openbookpublishers.com/books/10.11647/obp.0109',
        accessType: 'metadata_only', availability: 'source_unverified', readUrl: null, downloadUrl: null };
    delete pending.pdfSource;
    assert.equal(validBrowseBook(pending), true);
    for (const change of [{ id: 'obp-0043' }, { availability: 'verified_pdf' }, { readUrl: '/books/api/pdf/obp-0109' },
        { downloadUrl: '/books/api/pdf/obp-0109?download=1' }, { pdfSource: curated.pdfSource },
        { sourceUrl: curated.sourceUrl }]) assert.equal(validBrowseBook({ ...pending, ...change }), false);
});

test('browse URL preserves Arabic and every filter/page without accepting query as URL syntax', () => {
    const options = { query: '  كتاب & page=99 ', field: 'author', language: 'ar', format: 'ebook', source: 'doab', page: 3 };
    const url = new URL(browseUrl(options), 'https://streamio.invalid');
    assert.equal(url.pathname, '/books/api/browse'); assert.equal(url.searchParams.get('q'), 'كتاب & page=99');
    for (const key of ['field', 'language', 'format', 'source', 'page']) assert.equal(url.searchParams.get(key), String(options[key]));
    assert.notEqual(browseKey(options), browseKey({ ...options, page: 1 }));
});
test('catalogue envelope is bounded to one consistent page including empty and last page', () => {
    for (const data of [payload(), payload(63), payload(1, 0)]) assert.equal(validBrowsePayload(data), true);
    for (const change of [{ books: Array(1500).fill(book(1)) }, { books: [book(1)] }, { pageSize: 1500 }, { page: 64 }, { pages: 999 }, { total: -1 }, { sourceCounts: { obp: 4, doab: 3 } }, { books: Array(24).fill(book(1)) }]) assert.equal(validBrowsePayload({ ...payload(), ...change }), false);
});
test('PDF catalogue DTO rejects unsafe actions, untrusted covers and oversized text', () => {
    assert.equal(validBrowseBook(book(3)), true);
    for (const change of [{ readUrl: 'https://outside.invalid/book.pdf' }, { downloadUrl: '/books/api/pdf/other?download=1' }, { sourceUrl: 'javascript:alert(1)' }, { sourceUrl: 'https://directory.doabooks.org.evil.invalid/handle/20.500.12854/3' }, { license: { label: 'Rights', url: 'javascript:alert(1)' } }, { coverUrl: 'https://tracker.invalid/book.jpg' }, { title: 'x'.repeat(1001) }, { accessType: 'verified_pdf' }]) assert.equal(validBrowseBook({ ...book(3), ...change }), false);
});
test('directory artwork loads only explicit trusted image paths and preserves neutral fallback', () => {
    for (const host of ['directory.doabooks.org', 'library.oapen.org']) assert.equal(bookCover({ ...book(3), coverUrl: `https://${host}/bitstream/handle/20.500.12854/3/cover.jpg` }).src, `https://${host}/bitstream/handle/20.500.12854/3/cover.jpg`);
    for (const value of ['https://library.oapen.org/bitstream/a.pdf', 'https://user:pass@library.oapen.org/bitstream/a.jpg', 'https://library.oapen.org/bitstream/a.jpg?token=1', 'https://library.oapen.org/bitstream/a%2fb.jpg', 'https://library.oapen.org:8443/bitstream/a.jpg', 'http://library.oapen.org/bitstream/a.jpg', 'https://library.oapen.org/outside/a.jpg', null]) assert.equal(bookCover({ ...book(3), coverUrl: value }), null);
});
test('browse request validates real streamed JSON and cancellation suppresses late unauthorized results', async () => {
    const request = startBrowseRequest({ page: 2 }, { fetchImpl: async (_url, options) => {
        assert.equal(options.credentials, 'same-origin'); assert.equal(options.cache, 'no-store'); return jsonResponse(payload(2));
    } });
    assert.equal((await request.promise).page, 2);
    let release, expired = 0;
    const cancelled = startBrowseRequest({}, { fetchImpl: () => new Promise((resolve) => { release = resolve; }), onSessionExpired() { expired++; } });
    await Promise.resolve(); cancelled.cancel(); release(jsonResponse({}, 401));
    assert.equal(await cancelled.promise, null); assert.equal(expired, 0);
    const invalid = startBrowseRequest({}, { fetchImpl: async () => jsonResponse({ ...payload(), books: [] }) });
    await assert.rejects(invalid.promise, /catalog_invalid/);
});
test('oversized advertised or streamed catalogue bodies are rejected before parsing', async () => {
    await assert.rejects(readBrowseJson(new Response('{}', { headers: { 'Content-Length': String(MAX_BROWSE_BYTES + 1) } })), /catalog_oversized/);
    let cancelled = false;
    const body = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(MAX_BROWSE_BYTES + 1)); }, cancel() { cancelled = true; } });
    await assert.rejects(readBrowseJson(new Response(body)), /catalog_oversized/); assert.equal(cancelled, true);
});

test('the catalogue reports only installed editions and keeps service-free counts accurate', async () => {
    const { createBookCatalogue } = await import('../../gateway/integrations/books-catalogue.mjs');
    const { CLASSIC_BOOKS } = await import('../../gateway/integrations/books-classics.mjs');
    const { isLocalPdfReady } = await import('../../gateway/integrations/books-local-pdfs.mjs');
    const catalogue = createBookCatalogue();
    const old = catalogue.browse({ q: 'OpenIntro' });
    const expanded = catalogue.browse({ q: 'OpenIntro' }, { openintro: true });
    const installed = Number(isLocalPdfReady('openintro-os4-screenreader'));
    assert.equal(old.sourceCounts.gutenberg, CLASSIC_BOOKS.length);
    assert.equal(old.catalogTotal, 19206 + CLASSIC_BOOKS.length);
    assert.equal(expanded.sourceCounts.openintro, installed);
    assert.equal(expanded.catalogTotal, old.catalogTotal + installed);
    assert.equal(expanded.books.some(book => book.id === 'openintro-os4-screenreader'), Boolean(installed));
    assert.ok(validBrowsePayload(old) && validBrowsePayload(expanded));
});

test('OpenIntro capability preserves old payloads and validates only the exact reviewed edition', async () => {
    const { installedBookResponse } = await import('./fixtures/books.mjs');
    const old = installedBookResponse('OpenIntro');
    const expanded = installedBookResponse('OpenIntro', true);
    assert.equal(validBrowsePayload(old), true); assert.equal(validBrowsePayload(expanded), true);
    assert.equal(old.catalogTotal, 19237); assert.equal(expanded.catalogTotal, 19238);
    assert.equal(expanded.books[0].providerId, 'openintro');
    for (const change of [{ id: 'obp-9999' }, { providerId: 'obp' }, { provider: 'Open Book Publishers' },
        { sourceUrl: 'https://www.openintro.org.evil.invalid/book/os/' }, { readUrl: 'https://www.openintro.org/book/os/' },
        { editionVersion: 'different-edition' }, { bytes: 20 }, { pageCount: 2 },
        { license: { label: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' } }]) {
        assert.equal(validBrowseBook({ ...expanded.books[0], ...change }), false);
    }
    assert.equal(validBrowsePayload({ ...expanded, sourceCounts: { ...expanded.sourceCounts, openintro: 0 } }), false);
    const request = startBrowseRequest({ query: 'OpenIntro' }, { fetchImpl: async (_url, options) => {
        assert.equal(options.headers['X-Streamio-Book-Sources'], 'openintro');
        assert.equal(options.headers.Accept, 'application/json');
        assert.equal(options.credentials, 'same-origin');
        return jsonResponse(old); // A new client also works after a server rollback.
    } });
    assert.equal((await request.promise).catalogTotal, 19237);
});

test('browse permits bounded reviewed large PDF sizes but rejects malformed or unproven sizes', () => {
    const large = { ...book(151853), bytes: 93140974,
        pdfSource: { name: 'Open Book Publishers · Zenodo', url: 'https://zenodo.org/records/19850808' } };
    assert.equal(validBrowseBook(large), true);
    assert.equal(validBrowseBook({ ...large, bytes: 96 * 1024 * 1024 }), true);
    assert.equal(validBrowseBook(book(1)), true);
    for (const bytes of [null, '93140974', 0, -1, 4, 5.5, NaN, Infinity, 96 * 1024 * 1024 + 1]) {
        assert.equal(validBrowseBook({ ...large, bytes }), false, String(bytes));
    }
    assert.equal(validBrowseBook({ ...large, pdfSource: undefined }), false);
    assert.equal(validBrowseBook({ ...large, providerId: 'other' }), false);
    assert.equal(validBrowseBook({ ...large, file: {} }), false);
});


test('institutional archive provenance shows the exact NC-ND grant and separate catalogue metadata', () => {
    const licence = { label: 'CC BY-NC-ND 4.0', url: 'https://creativecommons.org/licenses/by-nc-nd/4.0/' };
    const catalogueLicense = book(92964).license;
    const pdfDeliverySource = { name: 'Faculty of Artes Liberales, University of Warsaw · Zenodo', url: 'https://zenodo.org/records/3332664' };
    const reviewed = { ...book(92964), publisher: '', doi: '10.5281/zenodo.3332664', license: licence, catalogueLicense, pdfDeliverySource };
    assert.equal(validBrowseBook(reviewed), true);
    assert.equal(validBrowsePayload({ ...payload(1, 1), books: [reviewed] }), true);
    for (const change of [{ publisher: 'Other' }, { license: catalogueLicense }, { catalogueLicense: undefined },
        { catalogueLicense: { ...catalogueLicense, label: 'Other' } }, { doi: '10.5281/zenodo.3332665' },
        { pdfDeliverySource: { ...pdfDeliverySource, name: 'Other' } },
        { pdfDeliverySource: { ...pdfDeliverySource, url: pdfDeliverySource.url + '?download=1' } },
        { pdfDeliverySource: { ...pdfDeliverySource, bytes: 100000000 } }, { pdfArchive: {} }, { pdfSource: {} }]) {
        assert.equal(validBrowseBook({ ...reviewed, ...change }), false);
    }
});
