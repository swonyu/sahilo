import { isLocalPdfReady } from './integrations/books-local-pdfs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import express from 'express';
import { mountBooks, parseRange, allowedPdfUrl, publicIPv4, openPdf, pdfGuard, MAX_PDF_BYTES } from './books.mjs';
import { BOOKS, CURATED_BOOKS, publicBooks } from './integrations/books-catalog.mjs';
import { allowedPublisherArchivePdfUrl } from './integrations/books-publisher-links.mjs';
import { OPEN_ACCESS_BOOKS } from './integrations/books-catalogue.mjs';
const response = (body, headers = {}, statusCode = 206) => Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headers });
const headers = (book, start, end) => ({ 'content-type': 'application/pdf', 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${book.pdfBytes}` });
const withFixtureBook = fixture => id => id === fixture.id ? fixture : BOOKS.find(book => book.id === id) || OPEN_ACCESS_BOOKS.find(book => book.id === id);

test('a newly restricted book cannot serve HEAD, full, range or download bytes from a warm cache', async t => {
  const body = Buffer.from('%PDF-1.7fixture');
  const book = { ...CURATED_BOOKS[0], pdfBytes: body.length, pdfSha256: createHash('sha256').update(body).digest('hex') };
  const dataDirectory = await mkdtemp(join(tmpdir(), 'streamio-books-rights-'));
  t.after(() => rm(dataDirectory, { recursive: true, force: true }));
  let restricted = false, calls = 0;
  const app = express();
  mountBooks(app, { dataDirectory, getBook: id => id === book.id ? { ...book, ...(restricted ? { readingRestriction: 'rights_conflict' } : {}) } : null,
    requireAuth(req, _res, next) { req.auth = { accountId: 'fixture-account' }; next(); },
    transport: async () => { calls++; return response(body, { 'content-type': 'application/pdf', 'content-length': String(body.length) }, 200); },
    logger: { info() {} } });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/books/api/pdf/${book.id}`;
  const first = await fetch(url); assert.equal(first.status, 200); assert.equal(await first.text(), body.toString());
  restricted = true;
  for (const [suffix, init] of [['', { method: 'HEAD' }], ['', {}], ['', { headers: { Range: 'bytes=0-4' } }], ['?download=1', {}]]) {
    const denied = await fetch(url + suffix, init);
    assert.equal(denied.status, 403);
    if (init.method !== 'HEAD') assert.deepEqual(await denied.json(), { error: 'book_rights_unconfirmed' });
  }
  assert.equal(calls, 1, 'the existing cached file does not bypass a current restriction');
});

test('final PDF streaming honors an explicit reviewed allowance and keeps the generic ceiling', async () => {
  const bytes = MAX_PDF_BYTES + 1;
  function source() {
    const chunk = Buffer.alloc(65536); chunk.write('%PDF-1.7\n');
    return Readable.from((function* () { for (let left = bytes; left > 0; left -= Math.min(left, chunk.length)) yield chunk.subarray(0, Math.min(left, chunk.length)); })());
  }
  const sink = () => new Writable({ write(_chunk, _encoding, done) { done(); } });
  await assert.rejects(pipeline(source(), pdfGuard(bytes, true), sink()), /pdf_size_rejected/);
  let delivered = 0;
  await pipeline(source(), pdfGuard(bytes, true, 96 * 1024 * 1024), new Writable({ write(chunk, _encoding, done) { delivered += chunk.length; done(); } }));
  assert.equal(delivered, bytes);
  assert.throws(() => pdfGuard(bytes, true, 96 * 1024 * 1024 + 1), /pdf_size_limit_invalid/);
});

test('catalog is bounded, rights explicit, opaque and within transfer limits', () => {
  assert.ok(BOOKS.length >= 7 && BOOKS.length <= 24);
  assert.equal(new Set(BOOKS.map(book => book.id)).size, BOOKS.length);
  for (const book of BOOKS) {
    assert.match(book.license.label, /^CC BY 4\.0$/); assert.match(book.license.url, /^https:\/\/creativecommons.org/);
    assert.ok(book.pdfSource ? allowedPublisherArchivePdfUrl(book.pdfUrl) : allowedPdfUrl(book.pdfUrl)); assert.ok(book.pdfBytes <= MAX_PDF_BYTES);
    assert.ok(book.rightsNote.includes('Third-party'));
  }
  for (const book of publicBooks()) { assert.equal(book.pdfUrl, undefined); assert.equal(book.pdfBytes, undefined); assert.equal(book.pdfSha256, undefined); assert.ok(book.sourceUrl); }
});
test('URL and DNS policies reject credentials, alternate origins, private/rebinding targets', () => {
  for (const url of ['http://books.openbookpublishers.com/10.11647/obp.0225.pdf', 'https://books.openbookpublishers.com.evil.test/10.11647/obp.0225.pdf', 'https://user:pass@books.openbookpublishers.com/10.11647/obp.0225.pdf', 'https://books.openbookpublishers.com/10.11647/obp.0225.pdf?url=http://localhost', 'https://127.0.0.1/a.pdf']) assert.equal(allowedPdfUrl(url), null);
  for (const ip of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '192.168.1.1', '172.16.0.1', '100.64.1.1', '::1', '::ffff:127.0.0.1', '224.1.1.1', '0.0.0.0']) assert.equal(publicIPv4(ip), false);
  assert.equal(publicIPv4('8.8.8.8'), true);
});
test('only one bounded canonical byte range is accepted', () => {
  assert.equal(parseRange(undefined, 100), null);
  assert.equal(parseRange('bytes=0-99', 100).header, 'bytes=0-99');
  assert.equal(parseRange('bytes=10-', 100).end, 99);
  for (const value of ['bytes=-20', 'bytes=0-1,4-5', 'bytes=1-0', 'bytes=100-100', 'bytes=0-100', 'bytes=0-999999999', 'bytes=NaN-2', 'items=0-2']) assert.throws(() => parseRange(value, 100));
});
test('PDF response validates status, MIME, size, content range and redirects', async () => {
  const book = CURATED_BOOKS[0], range = parseRange('bytes=0-15', book.pdfBytes);
  const valid = headers(book, 0, 15);
  for (const bad of [{ ...valid, 'content-type': 'text/html' }, { ...valid, 'content-length': '999' }, { ...valid, 'content-range': 'bytes 0-15/10' }, { ...valid, 'content-encoding': 'gzip' }]) {
    await assert.rejects(openPdf(book, range, { transport: async () => response('ignored', bad) }), /provider_response_rejected/);
  }
  await assert.rejects(openPdf(book, range, { transport: async () => response('', { location: 'http://169.254.169.254/latest/meta-data/' }, 302) }), /redirect_rejected/);
  let calls = 0;
  await assert.rejects(openPdf(book, range, { transport: async () => { calls++; return response('', { location: book.pdfUrl }, 302); } }), /redirect_rejected/);
  assert.equal(calls, 3);
});
test('stream guard rejects non-PDF, truncated and oversized bytes before successful completion', async () => {
  const collect = async (chunks, expected, signature = true) => {
    const output = [];
    await pipeline(Readable.from(chunks.map(value => Buffer.from(value))), pdfGuard(expected, signature), new Writable({ write(chunk, _, callback) { output.push(chunk); callback(); } }));
    return Buffer.concat(output).toString();
  };
  assert.equal(await collect(['%P', 'DF-1.7'], 8), '%PDF-1.7');
  assert.equal(await collect(['%P', 'DF'], 4), '%PDF');
  assert.equal(await collect(['%'], 1), '%');
  await assert.rejects(collect(['<'], 1), /pdf_signature_rejected/);
  await assert.rejects(collect(['<html>bad'], 9), /pdf_signature_rejected/);
  await assert.rejects(collect(['%PDF-'], 8), /pdf_truncated/);
  await assert.rejects(collect(['%PDF-too-many'], 8), /pdf_size_rejected/);
});
test('authenticated routes expose catalog and exact PDF range; unknown URLs never reach transport', async t => {
  const calls = [], logs = [];
  const book = { ...BOOKS.find(item => item.id === 'obp-0104') };
  const body = Buffer.alloc(book.pdfBytes); body.write('%PDF-1.7fixture!');
  book.pdfSha256 = createHash('sha256').update(body).digest('hex');
  const dataDirectory = await mkdtemp(join(tmpdir(), 'streamio-books-obp-'));
  t.after(() => rm(dataDirectory, { recursive: true, force: true }));
  let trendingCalls = 0;
  const app = express();
  mountBooks(app, { dataDirectory, getBook: withFixtureBook(book), requireAuth(req, res, next) { if (req.headers.authorization !== 'fixture') return res.sendStatus(401); req.auth = { accountId: 'fixture-account' }; next(); },
    booksDiscovery: { trending: async () => { trendingCalls++; return { status: 'ok', results: [], stale: false }; }, search: async () => ({ results: [], sources: {} }) },
    transport: async (url, options) => { calls.push({ url: String(url), options }); return response(body, { 'content-type': 'application/pdf', 'content-length': String(book.pdfBytes) }, 200); }, logger: { info: value => logs.push(JSON.parse(value)) } });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}`;
  const auth = { authorization: 'fixture' };
  assert.equal((await fetch(root + '/books/api/catalog')).status, 401);
  assert.equal((await fetch(root + '/books/api/trending')).status, 401);
  assert.equal(trendingCalls, 0);
  const trending = await fetch(root + '/books/api/trending', { headers: auth });
  assert.equal(trending.status, 200); assert.equal((await trending.json()).status, 'ok');
  assert.match(trending.headers.get('cache-control'), /no-store/); assert.equal(trendingCalls, 1);
  const catalog = await fetch(root + '/books/api/catalog', { headers: auth });
  assert.equal((await catalog.json()).books.length, BOOKS.length - Number(!isLocalPdfReady('obp-0109'))); assert.match(catalog.headers.get('cache-control'), /no-store/);
  assert.equal((await fetch(root + '/books/api/pdf/unknown?url=http://localhost', { headers: auth })).status, 404);
  const recovered = await fetch(root + '/books/api/pdf/obp-0109', { method: 'HEAD', headers: auth });
  assert.equal(recovered.status, isLocalPdfReady('obp-0109') ? 200 : 404);
  if (recovered.status === 200) assert.equal(recovered.headers.get('content-length'), '2759958');
  assert.equal(calls.length, 0, 'the local 2017 edition cannot fall back to a provider');
  const reader = root + `/books/api/pdf/${book.id}`;
  assert.equal((await fetch(reader + '?url=http://localhost', { headers: auth })).status, 404);
  assert.equal((await fetch(reader, { headers: { ...auth, Range: 'bytes=0-1,3-4' } })).status, 416);
  assert.equal(calls.length, 0);
  const head = await fetch(reader, { method: 'HEAD', headers: auth });
  assert.equal(head.status, 200); assert.equal(head.headers.get('content-length'), String(book.pdfBytes));
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.equal(calls.length, 1, 'HEAD only succeeds after the complete PDF is validated');
  assert.equal(calls[0].options.range, null);
  const ranges = await Promise.all([0, 2, 4].map(start => fetch(reader, { headers: { ...auth, Range: `bytes=${start}-${start + 3}` } })));
  for (let i = 0; i < ranges.length; i++) {
    assert.equal(ranges[i].status, 206);
    assert.equal(await ranges[i].text(), body.subarray(i * 2, i * 2 + 4).toString());
  }
  const pdf = await fetch(reader + '?download=1', { headers: auth });
  assert.equal(pdf.status, 200); assert.match(pdf.headers.get('content-disposition'), /^attachment/);
  assert.equal(pdf.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await pdf.arrayBuffer()), body);
  assert.equal(calls.length, 1, 'PDF.js ranges and download reuse the complete cached file');
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(logs.some(log => log.outcome === 'ok')); assert.ok(logs.every(log => log.accountId === undefined));
});

test('curated archive route refuses a same-size substitute before serving or caching ranges', async t => {
  const book = BOOKS.find(item => item.id === 'obp-0043');
  const body = Buffer.alloc(book.pdfBytes); body.write('%PDF-1.7substitute');
  const dataDirectory = await mkdtemp(join(tmpdir(), 'streamio-books-archive-integrity-'));
  t.after(() => rm(dataDirectory, { recursive: true, force: true }));
  let calls = 0;
  const app = express();
  mountBooks(app, { dataDirectory, requireAuth(req, _res, next) { req.auth = { accountId: 'fixture-account' }; next(); },
    logger: { info() {} }, transport: async (url, options) => {
      calls++; assert.equal(url.href, book.pdfUrl); assert.equal(url.hostname, 'zenodo.org');
      assert.equal(options.range, null);
      return response(body, { 'content-type': 'application/octet-stream', 'content-length': String(book.pdfBytes) }, 200);
    } });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/books/api/pdf/${book.id}`;
  const first = await fetch(url, { headers: { Range: 'bytes=0-4' } });
  assert.equal(first.status, 502);
  assert.doesNotMatch(await first.text(), /%PDF-/);
  assert.equal(calls, 1, 'one complete-file validation precedes any PDF bytes being served');
});

for (const providerStatus of [429, 405]) test(`publisher ${providerStatus} cooldown keeps warm copies and the other provider usable`, async t => {
  const retry = providerStatus === 429 ? '120' : '300';
  const dataDirectory = await mkdtemp(join(tmpdir(), 'streamio-books-provider-cooldown-'));
  t.after(() => rm(dataDirectory, { recursive: true, force: true }));
  const warm = { ...BOOKS.find(book => book.id === 'obp-0104') };
  const warmPdf = Buffer.alloc(warm.pdfBytes); warmPdf.write('%PDF-1.7');
  warm.pdfSha256 = createHash('sha256').update(warmPdf).digest('hex');
  const calls = [];
  const app = express();
  mountBooks(app, { dataDirectory, getBook: withFixtureBook(warm), requireAuth(req, _res, next) { req.auth = { accountId: 'fixture-account' }; next(); },
    logger: { info() {} }, transport: async (url, options) => {
      assert.equal(options.range, null); calls.push(url.hostname);
      if (url.href === warm.pdfUrl) return response(warmPdf, { 'content-type': 'application/pdf', 'content-length': String(warm.pdfBytes) }, 200);
      if (url.hostname === 'zenodo.org') return response('', { 'retry-after': '120' }, providerStatus);
      return response('%PDF-1.7', { 'content-type': 'application/pdf', 'content-length': '8' }, 200);
    } });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/books/api/pdf/`;
  assert.equal((await fetch(base + warm.id, { method: 'HEAD' })).status, 200);
  const throttled = await fetch(base + 'obp-0225', { method: 'HEAD' });
  assert.equal(throttled.status, 503); assert.equal(throttled.headers.get('retry-after'), retry);
  const stillThrottled = await fetch(base + 'obp-0177', { method: 'HEAD' });
  assert.equal(stillThrottled.status, 503); assert.equal(stillThrottled.headers.get('retry-after'), retry);
  const range = await fetch(base + warm.id, { headers: { Range: 'bytes=0-4' } });
  assert.equal(range.status, 206); assert.equal(await range.text(), '%PDF-');
  const independent = await fetch(base + OPEN_ACCESS_BOOKS[0].id);
  assert.equal(independent.status, 200); assert.equal(await independent.text(), '%PDF-1.7');
  assert.deepEqual(calls, ['zenodo.org', 'zenodo.org', 'library.oapen.org']);
});
