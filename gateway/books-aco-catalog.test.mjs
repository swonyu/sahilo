import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { ACO_BOOKS, ACO_SNAPSHOT, acoBook } from './integrations/books-aco-catalog.mjs';
import { createBookCatalogue } from './integrations/books-catalogue.mjs';
import { normalizeBookSearch } from './integrations/books-normalize.mjs';
import { rankBooks } from './integrations/books-discovery.mjs';

const require = createRequire(import.meta.url);
const { validBrowsePayload, MAX_BROWSE_BYTES } = require('../frontend/src/routes/Books/booksBrowse.js');

test('every imported edition and every aggregate page passes the actual reader catalogue contract', () => {
  const catalogue = createBookCatalogue();
  assert.ok(ACO_BOOKS.length > 17000);
  const shelf = catalogue.browse({ source: 'aco' }).books.slice(0, 12);
  assert.equal(new Set(shelf.map(book => normalizeBookSearch(book.title).trim())).size, 12);
  assert.ok(new Set(shelf.map(book => book.partner)).size >= 5);
  for (const source of ['all', 'aco']) {
    const first = catalogue.browse({ source });
    const ids = new Set();
    for (let page = 1; page <= first.pages; page++) {
      const payload = catalogue.browse({ source, page: String(page) });
      assert.ok(validBrowsePayload(payload), `${source} page ${page}`);
      assert.ok(Buffer.byteLength(JSON.stringify(payload)) < MAX_BROWSE_BYTES);
      for (const book of payload.books) { assert.equal(ids.has(book.id), false); ids.add(book.id); }
    }
    assert.equal(ids.size, first.total);
    if (source === 'aco') assert.equal(ids.size, ACO_BOOKS.length);
  }
  for (const book of ACO_BOOKS) {
    assert.equal(acoBook(book.id), book);
    assert.equal(book.availability, 'source_listed_scan');
    assert.equal(book.downloadUrl, null);
    assert.equal(book.offline, undefined);
  }
  assert.equal(ACO_SNAPSHOT.bookContentIncluded, undefined);
  assert.match(ACO_SNAPSHOT.contentChecks, /every remote page has not been verified/);
});

test('Arabic query normalization handles hamza, madda, diacritics, tatweel and transliteration', () => {
  for (const [plain, marked] of [['احمد', 'أَحْـمَد'], ['ابراهيم', 'إبراهيم'], ['قران', 'قُرْآن'], ['علي', 'عَلَى'], ['ا', 'ٱ']]) {
    assert.equal(normalizeBookSearch(plain), normalizeBookSearch(marked));
  }
  const catalogue = createBookCatalogue();
  for (const [plain, marked] of [['احمد', 'أحمد'], ['ابراهيم', 'إبراهيم'], ['قران', 'قُرْآن']]) {
    const one = catalogue.browse({ source: 'aco', q: plain });
    const two = catalogue.browse({ source: 'aco', q: marked });
    assert.ok(one.total > 0);
    assert.equal(one.total, two.total);
    assert.deepEqual(one.books.map(x => x.id), two.books.map(x => x.id));
  }
  assert.ok(catalogue.browse({ source: 'aco', field: 'author', q: 'ابن سينا', language: 'ar' }).total > 0);
  assert.ok(catalogue.browse({ source: 'aco', q: 'Shaytan' }).total > 0);
  const arabic = catalogue.browse({ source: 'aco', language: 'ar' });
  assert.equal(arabic.total, ACO_BOOKS.filter(book => book.languageCode === 'ar').length);
  assert.ok(arabic.total > 17000);
  assert.equal(catalogue.browse({ source: 'aco', language: 'en' }).total, 10);
  assert.equal(catalogue.browse({ source: 'aco', format: 'audio' }).total, 0);
  assert.equal(catalogue.browse({ source: 'aco', format: 'pdf' }).total, 0);
  assert.equal(catalogue.browse({ source: 'aco', format: 'scan' }).total, ACO_BOOKS.length);
  const ranked = rankBooks([{ id: 'companion', title: 'أحمد في التاريخ', authors: '' }, { id: 'exact', title: 'أحمد', authors: '' }], { query: 'احمد' });
  assert.equal(ranked[0].id, 'exact');
});

test('the bibliographic snapshot matches its digest and source totals without media', () => {
  const bytes = readFileSync(new URL('./integrations/data/aco-books.json.gz', import.meta.url));
  const data = JSON.parse(gunzipSync(bytes));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), 'edbfe671da4d5ef9c9b80d6201cceb2e98995865f6900e5ae39d4453596a354b');
  assert.equal(data.bookContentIncluded, false);
  assert.equal(data.books.length, 17699);
  assert.equal(new Set(data.books.map(book => book.identifier)).size, data.books.length);
  for (const book of data.books) {
    assert.ok(book.sourceRowIds.length >= 1);
    assert.ok(!('pages' in book || 'media' in book || 'text' in book));
  }
  assert.equal(data.books.reduce((n, book) => n + book.sourceRows, 0) + data.rejectedRows, data.sourceRows);
  assert.equal(data.books.length + data.duplicateDescriptions + data.rejectedRows, data.sourceRows);
});
