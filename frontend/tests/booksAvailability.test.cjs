const test = require('node:test');
const assert = require('node:assert/strict');
const { preparePdf, retrySeconds } = require('../src/routes/Books/booksAvailability');
const lspLarge = { id: 'doab-20.500.12854-183626', providerId: 'doab', publisher: 'Language Science Press',
    doi: '10.5281/zenodo.12345678', pdfDeliverySource: { name: 'Language Science Press · Zenodo',
        url: 'https://zenodo.org/records/12345678', bytes: 67432675 } };

test('LSP nested PDF limit is exact and cannot widen device or generic files', () => {
    const { bookPdfByteLimit, MAX_PDF_BYTES, validLocalPdf } = require('../src/routes/Books/booksPolicy');
    for (const bytes of [MAX_PDF_BYTES + 1, 67432675, 96 * 1024 * 1024]) {
        assert.equal(bookPdfByteLimit({ ...lspLarge, pdfDeliverySource: { ...lspLarge.pdfDeliverySource, bytes } }), bytes);
    }
    for (const change of [{ providerId: 'obp' }, { providerId: 'other' }, { publisher: 'African Minds' },
        { file: {} }, { file: null }, { bytes: 67432675 }, { bytes: null }, { bytes: 10 },
        { pdfSource: null }, { pdfArchive: null }, { doi: undefined }, { doi: '10.5281/zenodo.12345679' },
        { doi: '10.5281/zenodo.12345678\n' }, { pdfDeliverySource: null }, { pdfDeliverySource: [] },
        { pdfDeliverySource: { ...lspLarge.pdfDeliverySource, name: 'African Minds · Zenodo' } },
        ...[undefined, null, '67432675', 0, -1, 1.5, MAX_PDF_BYTES, 96 * 1024 * 1024 + 1, NaN, Infinity]
            .map(bytes => ({ pdfDeliverySource: { ...lspLarge.pdfDeliverySource, bytes } })),
        ...['http://zenodo.org/records/12345678', 'https://zenodo.org.evil/records/12345678',
            'https://user@zenodo.org/records/12345678', 'https://zenodo.org:443/records/12345678',
            'https://zenodo.org/records/12345678?download=1', 'https://zenodo.org/records/12345678#x',
            'https://zenodo.org/records/12345678\n'].map(url => ({ pdfDeliverySource: { ...lspLarge.pdfDeliverySource, url } }))]) {
        assert.equal(bookPdfByteLimit({ ...lspLarge, ...change }), MAX_PDF_BYTES, JSON.stringify(change));
    }
    assert.equal(validLocalPdf({ name: 'large.pdf', size: 67432675 }), false);
    assert.equal(bookPdfByteLimit({ id: lspLarge.id, providerId: 'doab' }), MAX_PDF_BYTES);
});
test('LSP preparation requires the exact nested 67432675-byte HEAD response', async () => {
    const prepare = size => preparePdf(lspLarge, { fetchImpl: async (url, options) => {
        assert.equal(url, '/books/api/pdf/doab-20.500.12854-183626');
        assert.equal(options.method, 'HEAD'); assert.equal(options.credentials, 'same-origin');
        return new Response(null, { headers: { 'content-type': 'application/pdf', 'content-length': String(size) } });
    } });
    assert.equal(await prepare(67432675), 67432675);
    for (const bytes of [67432674, 67432676, 64 * 1024 * 1024]) await assert.rejects(prepare(bytes), /invalid_pdf_response/);
});
const book = { id: 'doab-fixture' };
test('preparation stays same origin and checks a bounded PDF response', async () => {
    const signal = new AbortController().signal;
    const bytes = await preparePdf(book, { signal, fetchImpl: async (url, options) => {
        assert.equal(url, '/books/api/pdf/doab-fixture'); assert.equal(options.method, 'HEAD');
        assert.equal(options.credentials, 'same-origin'); assert.equal(options.signal, signal);
        return new Response(null, { headers: { 'content-type': 'application/pdf', 'content-length': '100' } });
    } });
    assert.equal(bytes, 100);
    for (const headers of [{}, { 'content-type': 'text/html', 'content-length': '100' }, { 'content-type': 'application/pdf', 'content-length': '67108865' }]) {
        await assert.rejects(preparePdf(book, { fetchImpl: async () => new Response(null, { headers }) }), /invalid_pdf_response/);
    }
});
test('preparation preserves auth errors and provider retry timing without auto-retry', async () => {
    for (const status of [401, 403, 429, 503]) {
        let calls = 0;
        await assert.rejects(preparePdf(book, { fetchImpl: async () => { calls++; return new Response(null, { status, headers: { 'retry-after': '120' } }); } }),
            error => error.status === status && (status < 429 || error.retryAfterSeconds === 120));
        assert.equal(calls, 1);
    }
    assert.equal(retrySeconds('invalid'), 60); assert.equal(retrySeconds('999999999'), 86400);
    assert.equal(retrySeconds('Thu, 01 Jan 1970 00:02:00 GMT', 0), 120);
    await assert.rejects(preparePdf({ id: '../private' }), /invalid_book/);
});

test('curated publisher PDFs use the same verified preparation', async () => {
    await assert.rejects(preparePdf({ id: 'obp-0104' }, { fetchImpl: async (url) => {
        assert.equal(url, '/books/api/pdf/obp-0104');
        return new Response(null, { status: 503, headers: { 'retry-after': '120' } });
    } }), (error) => error.status === 503 && error.retryAfterSeconds === 120);
});

test('OpenIntro preparation accepts only the exact local edition and uses the existing same-origin HEAD', async () => {
    assert.equal(await preparePdf({ id: 'openintro-os4-screenreader' }, { fetchImpl: async (url, options) => {
        assert.equal(url, '/books/api/pdf/openintro-os4-screenreader'); assert.equal(options.method, 'HEAD');
        assert.equal(options.credentials, 'same-origin');
        return new Response(null, { headers: { 'content-type': 'application/pdf', 'content-length': '20947445' } });
    } }), 20947445);
    for (const id of ['openintro-other', 'openintro-os4-screenreader/../../private', 'https://www.openintro.org/book/os/']) {
        await assert.rejects(preparePdf({ id }, { fetchImpl() { throw Error('Must not fetch'); } }), /invalid_book/);
    }
});

test('reviewed archive size allowance is exact and never applies to generic or local PDFs', async () => {
    const { bookPdfByteLimit, MAX_PDF_BYTES, validLocalPdf } = require('../src/routes/Books/booksPolicy');
    const large = { id: 'doab-20.500.12854-151853', providerId: 'doab', bytes: 93140974,
        pdfSource: { name: 'Open Book Publishers · Zenodo', url: 'https://zenodo.org/records/19850808' } };
    for (const bytes of [MAX_PDF_BYTES + 1, large.bytes, 96 * 1024 * 1024]) {
        assert.equal(bookPdfByteLimit({ ...large, bytes }), bytes);
        assert.equal(bookPdfByteLimit({ ...large, providerId: 'obp', bytes }), bytes);
    }
    for (const change of [{ bytes: undefined }, { bytes: null }, { bytes: '93140974' }, { bytes: 1.5 },
        { bytes: 96 * 1024 * 1024 + 1 }, { providerId: 'openintro' }, { providerId: 'other' }, { file: { size: large.bytes } },
        { pdfSource: undefined }, { pdfSource: { ...large.pdfSource, name: 'Other' } },
        ...['http://zenodo.org/records/1', 'https://zenodo.org.evil/records/1', 'https://user@zenodo.org/records/1',
            'https://zenodo.org:443/records/1', 'https://zenodo.org/records/1?download=1', 'https://zenodo.org/records/1#x',
            'https://zenodo.org/records/0', 'https://zenodo.org/records/1234567890123456', 'https://zenodo.org/records/1\n'].map(url => ({ pdfSource: { ...large.pdfSource, url } }))]) {
        assert.equal(bookPdfByteLimit({ ...large, ...change }), MAX_PDF_BYTES, JSON.stringify(change));
    }
    assert.equal(validLocalPdf({ name: 'large.pdf', size: large.bytes }), false);
    const prepare = (entry, size) => preparePdf(entry, { fetchImpl: async () => new Response(null,
        { headers: { 'content-type': 'application/pdf', 'content-length': String(size) } }) });
    assert.equal(await prepare(large, large.bytes), large.bytes);
    for (const size of [large.bytes - 1, large.bytes + 1, MAX_PDF_BYTES]) await assert.rejects(prepare(large, size), /invalid_pdf_response/);
    await assert.rejects(prepare({ ...large, pdfSource: undefined }, large.bytes), /invalid_pdf_response/);
});
