const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { validOpenLibraryBook, validOpenLibraryRating, validOpenLibraryTrending, validRemoteBookResults } = require('../src/routes/Books/booksPolicy');
const { booksCopy } = require('../src/routes/Books/booksCopy');
const booksPath = path.resolve(__dirname, '../src/routes/Books/Books.js');
const book = (overrides = {}) => ({
    id: 'ol-OL123W', providerId: 'openlibrary', providerRecordId: 'OL123W', provider: 'Open Library', title: 'Fixture', authors: 'An author', description: '',
    language: 'Unknown', languageCode: '', format: 'Catalogue', accessType: 'metadata_only', sourceUrl: 'https://openlibrary.org/works/OL123W',
    license: null, readUrl: 'https://openlibrary.org/works/OL123W', downloadUrl: null, coverId: 456, coverEditionId: null,
    rating: { average: 4.2, count: 123, outOf: 5, source: 'Open Library' }, ...overrides,
});
const payload = (overrides = {}) => ({ status: 'ok', source: 'Open Library', sourceUrl: 'https://openlibrary.org/trending/daily', period: 'daily',
    fetchedAt: '2026-11-10T12:00:00.000Z', stale: false, results: [book()], ...overrides });

test('trending and search accept catalogue records while preserving nullable work ratings', () => {
    assert.equal(validOpenLibraryTrending(payload()), true);
    assert.equal(validOpenLibraryTrending(payload({ status: 'unavailable', stale: true, results: [book({ rating: null })] })), true);
    assert.equal(validOpenLibraryRating(null), true);
    assert.equal(validRemoteBookResults([book()]), true);
    assert.equal(validRemoteBookResults([book({ rating: { average: 0, count: 12, outOf: 5, source: 'Open Library' } })]), false);
});

test('disabled trending is accepted only as an empty, non-stale envelope with no fetched timestamp', () => {
    const disabled = payload({ status: 'disabled', fetchedAt: null, stale: false, results: [] });
    assert.equal(validOpenLibraryTrending(disabled), true);
    assert.equal(validOpenLibraryTrending({ ...disabled, stale: true }), false);
    assert.equal(validOpenLibraryTrending({ ...disabled, fetchedAt: '2026-11-10T12:00:00.000Z' }), false);
    assert.equal(validOpenLibraryTrending({ ...disabled, results: [book()] }), false);
});

test('trending payload rejects unsafe work links, IDs, cover numbers, and malformed or misleading ratings', () => {
    for (const item of [
        book({ sourceUrl: 'https://evil.example/works/OL123W' }),
        book({ id: 'ol-OL999W' }),
        book({ providerRecordId: 'OL123M' }),
        book({ coverId: '456' }),
        book({ coverId: -9 }),
        book({ rating: { average: 0, count: 10, outOf: 5, source: 'Open Library' } }),
        book({ rating: { average: 5.2, count: 10, outOf: 5, source: 'Open Library' } }),
        book({ rating: { average: 4, count: 0, outOf: 5, source: 'Open Library' } }),
        book({ rating: { average: 4, count: 10, outOf: 10, source: 'Open Library' } }),
        book({ rating: { average: 4, count: 10, outOf: 5, source: 'Unknown' } }),
    ]) assert.equal(validOpenLibraryBook(item), false);
    assert.equal(validOpenLibraryTrending(payload({ results: Array.from({ length: 13 }, (_, i) => book({ id: `ol-OL${i + 1}W`, providerRecordId: `OL${i + 1}W`, sourceUrl: `https://openlibrary.org/works/OL${i + 1}W`, readUrl: `https://openlibrary.org/works/OL${i + 1}W` })) })), false);
    assert.equal(validOpenLibraryTrending(payload({ sourceUrl: 'https://evil.example/trending' })), false);
});

test('Books uses the authenticated trending endpoint, source selector, stale label and metadata-only copy in English and Arabic', () => {
    const source = fs.readFileSync(booksPath, 'utf8');
    assert.match(source, /fetch\('\/books\/api\/trending'/);
    assert.match(source, /cache: 'no-store'/);
    assert.match(source, /<option value=\{'openlibrary'\} disabled=\{trendingStatus === 'disabled'\}>Open Library/);
    assert.match(source, /trendingStatus === 'disabled' && <p role=\{'status'\}>\{copy\.trendingDisabled\}/);
    assert.match(source, /copy\.trendingStale/);
    assert.match(source, /trendingPayload\.results\.map\(renderBook\)/);
    assert.match(source, /aria-hidden=\{'true'\}>★<\/span>/);
    const en = booksCopy('en'), ar = booksCopy('ar-SA');
    for (const copy of [en, ar]) {
        assert.match(copy.trendingTitle, /Open Library/);
        assert.match(copy.trendingIntro, /Open Library/);
        assert.match(copy.trendingIntro, /editions|الطبعات/);
        assert.equal(copy.catalogueOnly, copy === en ? 'Catalogue record' : 'سجل فهرس');
        assert.match(copy.catalogueOnly, /Catalogue|فهرس/);
        assert.match(copy.ratingUnavailable, /rating|تقييم/);
        assert.match(copy.ratingLabel({ average: 4.2, count: 12 }), /across editions|عبر الطبعات/);
        assert.match(copy.trendingDisabled, /Open Library|Open Library/);
        assert.match(copy.notEnabled, /not enabled|غير مفعّل/);
        assert.match(copy.rankingExplanation({ availability: 0.34, title: 0.28, author: 0.16, language: 0.09, source: 0.08, format: 0.05 }), /Exact matches|المطابقات التامة/);
    }
    assert.deepEqual(Object.keys(en).sort(), Object.keys(ar).sort());
});
