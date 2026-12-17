const test = require('node:test');
const assert = require('node:assert/strict');
const { booksCopy } = require('../src/routes/Books/booksCopy');
const { searchBooks, validLocalPdf, canvasScale, MAX_PDF_BYTES, MAX_CANVAS_PIXELS } = require('../src/routes/Books/booksPolicy');
test('book search is local, Unicode-aware and requires all search terms', () => {
    const books = [{ title: 'Before Computers', authors: 'Stephen Robertson', language: 'English' }, { title: 'كِتابُ المعرفة', authors: 'مؤلف عربي', language: 'Arabic' }];
    assert.equal(searchBooks(books, 'COMPUTERS stephen')[0], books[0]);
    assert.equal(searchBooks(books, 'كتاب المعرفة')[0], books[1]);
    assert.equal(searchBooks(books, 'Computers missing').length, 0);
    assert.equal(searchBooks(books, '').length, 2);
});
test('local file and canvas allocation bounds reject oversize and non-PDF inputs', () => {
    assert.equal(validLocalPdf({ name: 'book.PDF', size: MAX_PDF_BYTES }), true);
    for (const file of [{ name: 'book.pdf', size: MAX_PDF_BYTES + 1 }, { name: 'book.html', size: 12 }, { name: 'empty.pdf', size: 0 }]) assert.equal(validLocalPdf(file), false);
    const scale = canvasScale(10000, 10000, 3);
    assert.ok(10000 * 10000 * scale * scale <= MAX_CANVAS_PIXELS);
});
test('Books has complete English/Arabic interface copy and honest device scope', () => {
    const en = booksCopy('en'), ar = booksCopy('AR-sa');
    assert.deepEqual(Object.keys(en), Object.keys(ar));
    assert.equal(ar.direction, 'rtl'); assert.equal(en.direction, 'ltr');
    assert.equal(en.doabSource, 'DOAB'); assert.equal(ar.doabSource, en.doabSource);
    assert.equal(en.openIntroSource, 'OpenIntro'); assert.equal(ar.openIntroSource, en.openIntroSource);
    const weights = { availability: 0.4, title: 0.3, author: 0.1, language: 0.1, source: 0.05, format: 0.05 };
    assert.match(en.rankingExplanation(weights), /availability 40%/);
    assert.match(ar.rankingExplanation(weights), /الإتاحة 40٪/);
    assert.match(en.localHelp, /not uploaded/); assert.match(ar.localHelp, /64/);
    for (const [key, value] of Object.entries(ar)) if (!['direction', 'pdf', 'doabSource', 'openIntroSource'].includes(key)) {
        const sample = key === 'catalogueRange' ? value(1, 24, 1504) : key === 'catalogueSourceCounts' ? value({ obp: 4, doab: 1500 }) : key === 'ratingLabel' ? value({ average: 4.2, count: 12 }) : key === 'trendingStale' ? value('2026-11-10') : key === 'rankingExplanation' ? value(weights) : typeof value === 'function' ? value(1, 2) : value;
        assert.match(sample, /[\u0600-\u06ff]/, key);
    }
});

test('book counts use English singular and Arabic singular, dual and plural forms', () => {
    const en = booksCopy('en'), ar = booksCopy('ar');
    assert.equal(en.results(1), '1 book');
    assert.equal(en.results(2), '2 books');
    assert.equal(ar.results(1), '1 كتاب');
    assert.equal(ar.results(2), '2 كتابان');
    assert.equal(ar.results(3), '3 كتب');
    assert.equal(ar.results(10), '10 كتب');
    assert.equal(ar.results(11), '11 كتاباً');
});
