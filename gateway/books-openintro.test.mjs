import { pdfFixture } from './test-support/pdf-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, copyFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createBooksPdfCache } from './integrations/books-pdf-cache.mjs';
import { OPENINTRO_BOOK, openIntroBook } from './integrations/books-openintro.mjs';
import { openLocalPdf } from './integrations/books-local-pdfs.mjs';

const ID = 'openintro-os4-screenreader';
const OLD_COUNTS = { obp: 7, doab: 1500, gutenberg: 0, aco: 17699 };
const asset = new URL('./integrations/data/pdfs/openintro-os4-screenreader.pdf', import.meta.url);
const digest = value => createHash('sha256').update(value).digest('hex');
async function fixture(t) {
  const { mountBooks, bytes, digest } = await pdfFixture(t, OPENINTRO_BOOK);
  const directory = await mkdtemp(join(tmpdir(), 'openintro-books-'));
  let upstreamCalls = 0;
  const app = express();
  mountBooks(app, { dataDirectory: directory, requireAuth(req, res, next) {
    if (req.headers.authorization !== 'fixture') return res.sendStatus(401);
    req.auth = { accountId: 'synthetic-openintro-reader' }; next();
  }, transport: async () => { upstreamCalls++; throw Error('Unexpected publisher request'); }, logger: { info() {} } });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(directory, { recursive: true, force: true }); });
  const request = (path, options = {}) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    ...options, headers: { authorization: 'fixture', ...options.headers },
  });
  return { directory, request, bytes, digest, upstreamCalls: () => upstreamCalls };
}

test('OpenIntro is a pinned optional publisher PDF with separate metadata and license', async () => {
  assert.equal(openIntroBook(ID), OPENINTRO_BOOK); assert.equal(openIntroBook('obp-0109'), undefined);
  assert.equal(OPENINTRO_BOOK.providerId, 'openintro'); assert.equal(OPENINTRO_BOOK.provider, 'OpenIntro');
  assert.equal(OPENINTRO_BOOK.pageCount, 465); assert.equal(OPENINTRO_BOOK.license.label, 'CC BY-SA 3.0 Unported');
  assert.match(OPENINTRO_BOOK.authors, /David Diez; Mine Çetinkaya-Rundel; Christopher D Barr/);
  assert.match(OPENINTRO_BOOK.rightsNote, /unchanged.*separately credited photographs/);
  assert.equal(OPENINTRO_BOOK.pdfBytes, 20947445);
  assert.equal(OPENINTRO_BOOK.pdfSha256, 'e261e4aea0eb4f0fd2b9d340604918ee7145e1a98e00313575c88977b671cb40');
  for (const change of [{ id: '../private' }, { providerId: 'obp' }, { pdfUrl: 'https://other.example/book.pdf' }, { pdfBytes: 12 }, { pdfSha256: '0'.repeat(64) }])
    await assert.rejects(openLocalPdf({ ...OPENINTRO_BOOK, ...change }), /invalid_local_pdf_record/);
});

test('legacy catalogue stays exact while capable queries remain isolated and add one source', async t => {
  const { createBookCatalogue } = await pdfFixture(t, OPENINTRO_BOOK);
  const catalogue = createBookCatalogue(); const old = catalogue.browse();
  assert.equal(old.catalogTotal, 19206); assert.deepEqual(old.sourceCounts, OLD_COUNTS);
  const expanded = catalogue.browse({ q: 'OpenIntro Statistics' }, { openintro: true });
  assert.equal(expanded.catalogTotal, 19207); assert.deepEqual(expanded.sourceCounts, { ...OLD_COUNTS, openintro: 1 });
  assert.equal(expanded.total, 1); const book = expanded.books[0];
  assert.equal(book.id, ID); assert.equal(book.providerId, 'openintro'); assert.equal(book.pdfUrl, undefined);
  assert.equal(book.pdfSha256, undefined); assert.equal(book.readUrl, `/books/api/pdf/${ID}`);
  assert.equal(catalogue.browse({ q: 'OpenIntro Statistics' }).total, 0);
  assert.deepEqual(catalogue.browse(), old);
  assert.throws(() => catalogue.browse({ source: 'openintro' }), /invalid_browse/);
  assert.equal(catalogue.browse({ source: 'openintro', field: 'author', q: 'Çetinkaya', format: 'pdf' }, { openintro: true }).total, 1);
  for (const filter of [{ language: 'ar' }, { format: 'audio' }])
    assert.equal(catalogue.browse({ source: 'openintro', ...filter }, { openintro: true }).total, 0);
  const oldIds = [], newIds = [];
  for (let page = 1; page <= old.pages; page++) {
    oldIds.push(...catalogue.browse({ page: String(page) }).books.map(book => book.id));
    newIds.push(...catalogue.browse({ page: String(page) }, { openintro: true }).books.map(book => book.id));
  }
  assert.deepEqual(newIds.filter(id => id !== ID), oldIds); assert.equal(newIds.filter(id => id === ID).length, 1);
});

test('HTTP capability is explicit; old clients keep counts and capable clients get the exact record', async t => {
  const f = await fixture(t); const path = '/books/api/browse?q=OpenIntro';
  const capable = await f.request(path, { headers: { 'X-Streamio-Book-Sources': 'openintro' } });
  assert.equal(capable.status, 200); assert.match(capable.headers.get('vary'), /X-Streamio-Book-Sources/i);
  assert.equal((await capable.json()).books[0].providerId, 'openintro');
  for (const headers of [{}, { 'X-Streamio-Book-Sources': 'openintro,unreviewed' }]) {
    const result = await (await f.request(path, { headers })).json();
    assert.equal(result.total, 0); assert.equal(result.catalogTotal, 19206); assert.deepEqual(result.sourceCounts, OLD_COUNTS);
  }
  assert.equal((await f.request('/books/api/browse?source=openintro')).status, 400);
  assert.equal((await f.request('/books/api/browse?source=openintro', { headers: { 'X-Streamio-Book-Sources': 'openintro' } })).status, 200);
  assert.equal((await f.request(path, { headers: { authorization: '' } })).status, 401);
  assert.equal(f.upstreamCalls(), 0);
});

test('synthetic local PDF supports authenticated HEAD, full checksum, bounded ranges and downloads without publisher calls', async t => {
  const f = await fixture(t); const path = `/books/api/pdf/${ID}`;
  assert.equal((await f.request(path, { headers: { authorization: '' } })).status, 401);
  const invalid = await f.request(path, { headers: { range: 'bytes=0-4194304' } }); assert.equal(invalid.status, 416);
  const head = await f.request(path, { method: 'HEAD' }); assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), '20947445'); assert.equal(head.headers.get('accept-ranges'), 'bytes');
  assert.match(head.headers.get('cache-control'), /private, no-store/);
  const range = await f.request(path, { headers: { range: 'bytes=0-31' } });
  assert.equal(range.status, 206); assert.equal(range.headers.get('content-range'), 'bytes 0-31/20947445');
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), f.bytes.subarray(0, 32));
  const end = await f.request(path, { headers: { range: 'bytes=20947413-20947444' } }); assert.equal(end.status, 206); await end.arrayBuffer();
  const download = await f.request(path + '?download=1'); assert.equal(download.status, 200);
  assert.match(download.headers.get('content-disposition'), /attachment; filename="openintro-os4-screenreader.pdf"/);
  assert.equal(digest(Buffer.from(await download.arrayBuffer())), f.digest);
  assert.equal((await f.request(path + '?url=https://other.example/book.pdf')).status, 404);
  assert.equal((await f.request('/books/api/pdf/openintro-other')).status, 404);
  assert.equal(f.upstreamCalls(), 0);
});

test('local source rejects missing files and symlinks; the shared cache rejects same-size corruption', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'openintro-source-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'data'), { recursive: true });
  for (const path of ['book-assets.mjs', 'books-local-pdfs.mjs', 'books-openintro.mjs', 'books-catalog.mjs', 'books-publisher-links.mjs', 'data/obp-pdf-links.json', 'data/reviewed-pdf-archives.json'])
    await copyFile(new URL(`./integrations/${path}`, import.meta.url), join(directory, path));
  const moduleFile = join(directory, 'books-local-pdfs.mjs');
  const copy = await import(pathToFileURL(moduleFile).href);
  await assert.rejects(copy.openLocalPdf(OPENINTRO_BOOK), error => error.code === 'ENOENT');
  const folder = join(directory, 'data', 'pdfs'); await mkdir(folder, { recursive: true });
  const target = join(folder, 'openintro-os4-screenreader.pdf');
  await symlink(fileURLToPath(asset), target);
  await assert.rejects(copy.openLocalPdf(OPENINTRO_BOOK), error => error.code === 'ELOOP');
  await rm(target); const corrupt = Buffer.alloc(OPENINTRO_BOOK.pdfBytes); corrupt.write('%PDF-'); await writeFile(target, corrupt);
  const cache = createBooksPdfCache({ directory: join(directory, 'cache') });
  await assert.rejects(cache.ensureAndAcquire(OPENINTRO_BOOK, { fetchPdf: ({ signal }) => copy.openLocalPdf(OPENINTRO_BOOK, { signal }) }), error => error.code === 'books_cache_checksum_rejected');
  assert.deepEqual(await readdir(join(directory, 'cache')), []);
  for (const change of [{ id: 'openintro-other' }, { pdfUrl: 'https://other.example/file.pdf' }, { pdfSha256: '0'.repeat(64) }])
    await assert.rejects(cache.ensureAndAcquire({ ...OPENINTRO_BOOK, ...change }, { fetchPdf() { throw Error('Must not fetch'); } }), error => error.code === 'invalid_book');
});
