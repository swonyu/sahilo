import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import express from 'express';
import { CLASSIC_METADATA, CLASSIC_BOOKS, publicClassic, classicShelves, createClassicReader, mountBookClassics, safeClassicAudioUrl } from './integrations/books-classics.mjs';
import { createBookCatalogue } from './integrations/books-catalogue.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const packed = new Map();
const books = CLASSIC_METADATA.map(book => {
  const bytes = Buffer.from(JSON.stringify({ pages: ['Sample first page ' + book.id, 'Synthetic second page'] }));
  const fixture = gzipSync(bytes);
  packed.set(book.id, fixture);
  return { ...book, pageCount: 2, assetBytes: fixture.length, assetSha256: digest(fixture), editionVersion: digest(bytes) };
});
const readAsset = book => Buffer.from(packed.get(book.id));
const syntheticReader = () => createClassicReader({ books, readAsset });

test('synthetic pages retain title metadata, source and license with a bounded cache', () => {
  const reader = syntheticReader();
  assert.equal(CLASSIC_METADATA.length, 31);
  for (const book of books) {
    let text = '';
    for (let page = 1; page <= book.pageCount; page++) {
      const result = reader.text(book.id, String(page));
      assert.equal(result.page, page); assert.equal(result.editionVersion, book.editionVersion);
      assert.ok(result.text.length > 0 && result.text.length <= 7100); text += result.text;
    }
    assert.match(text, /Synthetic second page/);
    assert.ok(reader.cachedBooks() <= 2);
    const exported = reader.exportBook(book.id);
    assert.equal(exported.pages.join(''), text);
    assert.equal(exported.pages.length, book.pageCount);
    assert.deepEqual(exported.license, book.license);
    assert.equal(exported.sourceUrl, book.sourceUrl);
  }
});

test('reader rejects traversals, malformed pages and corrupt bytes without fetching anything', () => {
  const reader = syntheticReader();
  for (const id of ['../pg-1497', '/etc/passwd', 'https://example.com', 'pg-0']) assert.throws(() => reader.text(id), /not_found/);
  for (const page of ['0', '01', '-1', '2.5', '10000', '9999', ['1'], { page: '1' }]) assert.throws(() => reader.text('pg-1497', page), /not_found/);
  const bad = createClassicReader({ books, readAsset: book => {
    const bytes = readAsset(book); bytes[30] ^= 1; return bytes;
  } });
  assert.throws(() => bad.text('pg-1497'), /integrity_failed/); assert.equal(bad.cachedBooks(), 0);
});

test('separate read and listen capabilities, rankings and catalogue searches are honest', () => {
  const rows = classicShelves(books).rows;
  assert.deepEqual(rows.map(row => row.id), ['popular', 'philosophy', 'science-fiction', 'audio']);
  const popular = rows[0].books;
  assert.ok(popular.every((book, index) => index === 0 || popular[index - 1].downloads >= book.downloads));
  assert.ok(rows[3].books.every(book => book.listenUrl));
  assert.equal(CLASSIC_METADATA.filter(book => book.audio).length, 20);
  const catalogue = createBookCatalogue();
  assert.equal(catalogue.browse({ source: 'gutenberg' }).total, CLASSIC_BOOKS.length);
  assert.equal(catalogue.browse({ format: 'pdf', source: 'gutenberg' }).total, 0);
  assert.equal(catalogue.browse({ format: 'html', source: 'gutenberg' }).total, CLASSIC_BOOKS.length);
  assert.equal(catalogue.browse({ format: 'audio', source: 'gutenberg' }).total, CLASSIC_BOOKS.filter(book => book.audio).length);
  for (const book of books) {
    const dto = publicClassic(book);
    assert.equal(dto.pdfUrl, undefined); assert.equal(dto.downloadUrl, null);
    if (book.audio) {
      assert.ok(book.audio.tracks.every(track => safeClassicAudioUrl(track.url)));
      assert.match(book.audio.textSourceUrl, new RegExp(`/(?:ebooks|etext|files)/${book.gutenbergId}(?:/|$)`));
      assert.ok(!/Books III|Round the Moon/.test(book.audio.title));
    }
  }
  for (const url of ['https://archive.org.evil.test/download/a/a.mp3', 'http://archive.org/download/a/a.mp3', 'https://archive.org/download/a/%2e%2e.mp3', 'https://archive.org/download/a/a.mp3?token=private']) assert.equal(safeClassicAudioUrl(url), false);
});

test('the selected text editions retain their provenance and exclude unverified audio', () => {
  for (const [id, query, translator] of [
    ['pg-216', 'Tao Teh King', 'Legge, James'],
    ['pg-11696', 'Food of the Gods', ''],
  ]) {
    const book = publicClassic(books.find(item => item.id === id));
    assert.ok(book.title.includes(query));
    assert.ok(book, id);
    assert.equal(book.translators, translator);
    assert.equal(book.accessType, 'verified_text');
    assert.equal(book.readUrl, `/books/api/classics/${id}/text`);
    assert.equal(book.sourceUrl, `https://www.gutenberg.org/ebooks/${id.slice(3)}`);
    assert.equal(book.listenUrl, null); assert.equal(book.downloadUrl, null);
    assert.equal(CLASSIC_METADATA.find(item => item.id === id).audio, null);
    assert.ok(!classicShelves(books).rows.find(row => row.id === 'audio').books.some(item => item.id === id));
  }
  assert.ok(!CLASSIC_METADATA.some(book => ['pg-132', 'pg-1998'].includes(book.id)), 'editions outside the contributor review remain excluded');
});

test('HTTP classics require authentication, reject arbitrary queries and rate-limit per account', async () => {
  const app = express(); let now = 100000;
  app.use((req, res, next) => { if (req.headers['x-test-user']) req.auth = { accountId: req.headers['x-test-user'] }; next(); });
  mountBookClassics(app, { books, reader: syntheticReader(), logger: { warn() {} }, now: () => now });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const get = (path, account = 'one') => fetch(url + path, { headers: account ? { 'x-test-user': account } : {} });
  try {
    for (const path of ['/books/api/shelves', '/books/api/classics/pg-1497/text', '/books/api/classics/pg-1497/audio']) assert.equal((await get(path, null)).status, 401);
    assert.equal((await get('/books/api/shelves?url=private')).status, 400);
    assert.equal((await get('/books/api/classics/pg-1497/text?page=1&page=2')).status, 404);
    const page = await (await get('/books/api/classics/pg-1497/text?page=2')).json(); assert.equal(page.page, 2);
    assert.equal((await get('/books/api/classics/pg-1497/export')).status, 409);
    const exported = await fetch(url + '/books/api/classics/pg-1497/export', { headers: { 'x-test-user': 'one', 'x-streamio-account': 'one' } });
    assert.equal(exported.status, 200);
    const complete = await exported.json();
    assert.equal(complete.pages[1], page.text);
    assert.equal(complete.pages.length, books.find(book => book.id === 'pg-1497').pageCount);
    const audio = await (await get('/books/api/classics/pg-1497/audio')).json(); assert.equal(audio.id, 'pg-1497'); assert.equal(audio.recordingId, '2707');
    assert.equal((await get('/books/api/classics/pg-8438/audio')).status, 404);
    for (const id of ['pg-216', 'pg-11696']) {
      assert.equal((await get(`/books/api/classics/${id}/text`)).status, 200);
      assert.equal((await get(`/books/api/classics/${id}/audio`)).status, 404);
    }
    for (let n = 0; n < 120; n++) assert.equal((await get('/books/api/shelves', 'budget')).status, 200);
    const limited = await get('/books/api/shelves', 'budget'); assert.equal(limited.status, 429); assert.equal(limited.headers.get('retry-after'), '60');
    assert.equal((await get('/books/api/shelves', 'other')).status, 200);
    now += 60001; assert.equal((await get('/books/api/shelves', 'budget')).status, 200);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
