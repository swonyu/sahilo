import { pdfFixture } from './test-support/pdf-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mountBooks } from './books.mjs';
import { BOOKS } from './integrations/books-catalog.mjs';
import { OPENINTRO_BOOK } from './integrations/books-openintro.mjs';
import { hasLocalPdf, openLocalPdf } from './integrations/books-local-pdfs.mjs';
import { createBooksPdfCache } from './integrations/books-pdf-cache.mjs';

const book = BOOKS.find(book => book.id === 'obp-0109');
const sha = '9988c2958601f31f32cc451552e0769a9fb903411b40e449a5c7137c832b2521';
const asset = new URL('./integrations/data/pdfs/obp-0109.pdf', import.meta.url);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function temporary(t) {
  const directory = await mkdtemp(join(tmpdir(), 'books-local-pdfs-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
async function sourceCopy(t) {
  const directory = await temporary(t);
  await mkdir(join(directory, 'data', 'pdfs'), { recursive: true });
  for (const path of ['book-assets.mjs', 'books-local-pdfs.mjs', 'books-openintro.mjs', 'books-catalog.mjs', 'books-publisher-links.mjs', 'data/obp-pdf-links.json', 'data/reviewed-pdf-archives.json'])
    await copyFile(new URL(`./integrations/${path}`, import.meta.url), join(directory, path));
  return { directory, loader: await import(pathToFileURL(join(directory, 'books-local-pdfs.mjs')).href),
    target: join(directory, 'data', 'pdfs', 'obp-0109.pdf') };
}
async function serverFixture(t, { mount = mountBooks, directory, getBook } = {}) {
  directory ||= await temporary(t);
  let upstreamCalls = 0;
  const app = express();
  mount(app, { dataDirectory: directory, getBook, requireAuth(req, res, next) {
    if (req.headers.authorization !== 'fixture') return res.sendStatus(401);
    req.auth = { accountId: 'disposable-local-pdf-reader' }; next();
  }, transport: async () => { upstreamCalls++; throw Error('Unexpected upstream request'); }, logger: { info() {} } });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = (path = '/books/api/pdf/obp-0109', options = {}) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    ...options, headers: { authorization: 'fixture', ...options.headers },
  });
  return { request, upstreamCalls: () => upstreamCalls };
}

test('fixed local records retain the 2017 publisher identity, file digest, credits and progress key', async () => {
  assert.equal(book.providerId, 'obp'); assert.equal(book.sourceUrl, 'https://www.openbookpublishers.com/books/10.11647/obp.0109');
  assert.equal(book.license.label, 'CC BY 4.0'); assert.equal(book.pageCount, 446);
  assert.equal(book.pdfSource, undefined); assert.equal(book.pdfSha256, sha); assert.equal(book.accessType, undefined);
  assert.equal(hasLocalPdf(book.id), true); assert.equal(hasLocalPdf(OPENINTRO_BOOK.id), true);
  for (const id of ['obp-0043', '../obp-0109', 'OBP-0109', '/etc/passwd', undefined, { id: 'obp-0109' }]) assert.equal(hasLocalPdf(id), false);
  assert.equal(book.pdfBytes, 2759958);
  for (const change of [{ id: '../obp-0109' }, { providerId: 'doab' }, { pdfUrl: 'https://other.example/book.pdf' },
    { pdfBytes: 4 }, { pdfSha256: '0'.repeat(64) }])
    await assert.rejects(openLocalPdf({ ...book, ...change }), /invalid_local_pdf_record/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(openLocalPdf(book, { signal: controller.signal }), error => error.name === 'AbortError');
});

test('a synthetic local PDF serves authenticated HEAD, ranges and a full checksum-verified download with no upstream', async t => {
  const fixture = await pdfFixture(t, book);
  const f = await serverFixture(t, { mount: fixture.mountBooks });
  assert.equal((await f.request(undefined, { headers: { authorization: '' } })).status, 401);
  const head = await f.request(undefined, { method: 'HEAD' }); assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), '2759958'); assert.equal((await head.arrayBuffer()).byteLength, 0);
  const ranges = await Promise.all(['bytes=0-31', 'bytes=2759926-2759957'].map(range => f.request(undefined, { headers: { range } })));
  const bytes = fixture.bytes;
  for (const [index, response] of ranges.entries()) {
    assert.equal(response.status, 206);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), index ? bytes.subarray(-32) : bytes.subarray(0, 32));
  }
  const download = await f.request('/books/api/pdf/obp-0109?download=1'); assert.equal(download.status, 200);
  assert.match(download.headers.get('content-disposition'), /^attachment; filename="obp-0109.pdf"$/);
  assert.match(download.headers.get('cache-control'), /private, no-store/);
  assert.equal(digest(Buffer.from(await download.arrayBuffer())), fixture.digest);
  for (const range of ['bytes=2759958-', 'bytes=0-2759958', 'bytes=0-1,3-4'])
    assert.equal((await f.request(undefined, { headers: { range } })).status, 416);
  assert.equal((await f.request('/books/api/pdf/obp-0109?url=https://other.example/book.pdf')).status, 404);
  assert.equal(f.upstreamCalls(), 0);
});

test('local sources reject missing files, symlinks, directories, wrong sizes and same-size corruption before cache publication', async t => {
  const f = await sourceCopy(t);
  await assert.rejects(f.loader.openLocalPdf(book), error => error.code === 'ENOENT');
  await symlink(fileURLToPath(asset), f.target);
  await assert.rejects(f.loader.openLocalPdf(book), error => error.code === 'ELOOP');
  await rm(f.target); await mkdir(f.target);
  await assert.rejects(f.loader.openLocalPdf(book), /invalid_local_pdf_asset/);
  await rm(f.target, { recursive: true }); await writeFile(f.target, '%PDF-short');
  await assert.rejects(f.loader.openLocalPdf(book), /invalid_local_pdf_asset/);
  const corrupt = Buffer.alloc(book.pdfBytes); corrupt.write('%PDF-'); await writeFile(f.target, corrupt);
  const cache = createBooksPdfCache({ directory: join(f.directory, 'cache') });
  await assert.rejects(cache.ensureAndAcquire(book, { fetchPdf: ({ signal }) => f.loader.openLocalPdf(book, { signal }) }),
    error => error.code === 'books_cache_checksum_rejected');
  assert.deepEqual(await readdir(join(f.directory, 'cache')), []);
});

test('HTTP local-source failures never fall back to the historical publisher or another upstream', async t => {
  const directory = await temporary(t);
  const copy = await pdfFixture(t, book, { install: false });
  const target = copy.path;
  const missing = await serverFixture(t, { mount: copy.mountBooks, directory: join(directory, 'missing-runtime') });
  const absent = await missing.request(); assert.equal(absent.status, 404); assert.deepEqual(await absent.json(), { error: 'book_not_found' });
  assert.equal(missing.upstreamCalls(), 0);
  const corruptBytes = Buffer.alloc(book.pdfBytes); corruptBytes.write('%PDF-'); await writeFile(target, corruptBytes);
  const corrupt = await serverFixture(t, { mount: copy.mountBooks, directory: join(directory, 'corrupt-runtime') });
  const replaced = await corrupt.request(undefined, { headers: { range: 'bytes=0-4' } });
  assert.equal(replaced.status, 404); assert.doesNotMatch(await replaced.text(), /%PDF-/); assert.equal(corrupt.upstreamCalls(), 0);
  const installed = await pdfFixture(t, book);
  const invalid = await serverFixture(t, { mount: installed.mountBooks, getBook: id => id === book.id ? { ...book, pdfSha256: '0'.repeat(64) } : undefined });
  assert.equal((await invalid.request()).status, 502); assert.equal(invalid.upstreamCalls(), 0);
});
