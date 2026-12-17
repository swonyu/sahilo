import { isLocalPdfReady } from './integrations/books-local-pdfs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { allowedPublisherArchivePdfUrl } from './integrations/books-publisher-links.mjs';
import { Readable } from 'node:stream';
import express from 'express';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBookCatalogue, OPEN_ACCESS_BOOKS, openAccessBook } from './integrations/books-catalogue.mjs';
import { allowedOpenAccessPdfUrl, probeOpenAccessPdf, createOpenAccessResolver, openAccessRetryError } from './integrations/books-open-access.mjs';
import { mountBooks } from './books.mjs';
import { CLASSIC_BOOKS } from './integrations/books-classics.mjs';
import { BOOKS } from './integrations/books-catalog.mjs';
import { ACO_BOOKS } from './integrations/books-aco-catalog.mjs';

const response = (body, headers, statusCode = 206) => Object.assign(Readable.from([Buffer.from(body)]), { headers, statusCode });
const fixture = { id: 'doab-fixture', providerId: 'doab', pdfUrl: 'https://library.oapen.org/bitstream/20.500.12657/10000/1/book.pdf' };
const probeHeaders = { 'content-type': 'application/pdf', 'content-length': '5', 'content-range': 'bytes 0-4/8' };

test('real snapshot exceeds 1000 distinct catalogue records with source, licence and safe links', () => {
  assert.ok(OPEN_ACCESS_BOOKS.length >= 1500);
  assert.equal(new Set(OPEN_ACCESS_BOOKS.map(book => book.id)).size, OPEN_ACCESS_BOOKS.length);
  assert.equal(new Set(OPEN_ACCESS_BOOKS.map(book => book.sourceUrl)).size, OPEN_ACCESS_BOOKS.length);
  const dois = OPEN_ACCESS_BOOKS.map(book => book.doi).filter(Boolean);
  assert.equal(new Set(dois).size, dois.length);
  for (const book of OPEN_ACCESS_BOOKS) {
    assert.equal(book.providerId, 'doab'); assert.ok(book.title); assert.equal(typeof book.authors, 'string');
    assert.ok(['en', 'ar'].includes(book.languageCode));
    assert.ok(book.pdfSource || book.pdfArchive || book.pdfDeliverySource ? allowedPublisherArchivePdfUrl(book.pdfUrl) : allowedOpenAccessPdfUrl(book.pdfUrl), book.id);
    if (book.readingRestriction) {
      assert.ok(['doab-20.500.12854-183487', 'doab-20.500.12854-163333', 'doab-20.500.12854-82229'].includes(book.id));
      assert.equal(book.readingRestriction, 'rights_conflict');
      assert.equal(book.license.label, 'Licence requires confirmation');
      assert.equal(book.coverUrl, null);
    } else if (book.id === 'doab-20.500.12854-92964') {
      assert.equal(book.license.url, 'https://creativecommons.org/licenses/by-nc-nd/4.0/');
      assert.equal(book.catalogueLicense.url, 'https://creativecommons.org/licenses/by/4.0/');
    } else assert.match(book.license.url, /^https:\/\/creativecommons\.org\/(?:licenses\/(?:by|by-sa)\/|publicdomain\/zero\/)/);
    assert.match(book.sourceUrl, /^https:\/\/directory\.doabooks\.org\/handle\//);
    assert.equal(openAccessBook(book.id), book);
  }
});

test('bounded pages expose all records once without leaking upstream PDF URLs', () => {
  const catalog = createBookCatalogue();
  const first = catalog.browse({});
  assert.equal(first.books.length, 24); assert.equal(first.catalogTotal, OPEN_ACCESS_BOOKS.length + BOOKS.length + CLASSIC_BOOKS.length + ACO_BOOKS.length);
  const ids = [];
  for (let page = 1; page <= first.pages; page++) {
    const payload = catalog.browse({ page: String(page) });
    assert.ok(payload.books.length <= 24);
    for (const book of payload.books) {
      ids.push(book.id); assert.equal(book.pdfUrl, undefined); assert.equal(book.pdfBytes, undefined);
      if (book.id === 'obp-0109' && !isLocalPdfReady(book.id)) {
        assert.equal(book.accessType, 'metadata_only');
        assert.equal(book.availability, 'source_unverified');
        assert.equal(book.readUrl, null); assert.equal(book.downloadUrl, null);
        assert.equal(book.pageCount, 446); assert.equal(book.pdfSha256, undefined);
        continue;
      }
      if (book.id === 'obp-0109') {
        assert.equal(book.accessType, 'verified_pdf'); assert.equal(book.availability, 'verified_pdf');
        assert.equal(book.readUrl, '/books/api/pdf/obp-0109'); assert.equal(book.downloadUrl, '/books/api/pdf/obp-0109?download=1');
        assert.equal(book.pageCount, 446); assert.equal(book.pdfSha256, undefined);
        assert.equal(book.sourceUrl, 'https://www.openbookpublishers.com/books/10.11647/obp.0109');
      }
      assert.equal(book.readUrl, book.providerId === 'aco' ? `/books/api/aco/${book.id}/manifest` : book.providerId === 'gutenberg' ? `/books/api/classics/${book.id}/text` : `/books/api/pdf/${book.id}`);
      assert.equal(book.accessType, book.providerId === 'aco' ? 'public_scan' : book.providerId === 'gutenberg' ? 'verified_text' : book.providerId === 'doab' ? 'open_access_pdf' : 'verified_pdf');
    }
  }
  assert.equal(ids.length, first.total); assert.equal(new Set(ids).size, first.total);
  assert.equal(catalog.browse({ page: String(first.pages + 1) }).books.length, 0);
});

test('catalogue searches and filters the entire collection rather than just visible page', () => {
  const catalog = createBookCatalogue();
  const target = OPEN_ACCESS_BOOKS.at(-1);
  const results = catalog.browse({ q: target.title.slice(0, 80), source: 'doab' });
  assert.ok(results.books.some(book => book.id === target.id));
  assert.equal(catalog.browse({ source: 'obp' }).total, BOOKS.length);
  const ready = catalog.browse({ q: 'A Time Travel Dialogue', source: 'obp', format: 'pdf' }).books;
  assert.equal(ready[0].id, 'obp-0043'); assert.equal(ready[0].accessType, 'verified_pdf');
  assert.equal(catalog.browse({ q: 'Weissman', field: 'author', source: 'obp' }).books[0].id, 'obp-0197');
  assert.equal(catalog.browse({ source: 'doab' }).total, OPEN_ACCESS_BOOKS.length);
  assert.equal(catalog.browse({ format: 'audio' }).total, CLASSIC_BOOKS.filter(book => book.audio).length);
  for (const book of catalog.browse({ language: 'ar' }).books) assert.equal(book.languageCode, 'ar');
  assert.equal(catalog.browse({ q: 'zz-not-a-real-title-zz' }).total, 0);
  const ai = catalog.browse({ q: 'AI in Business' });
  assert.equal(ai.total, 1); assert.equal(ai.books[0].title, 'AI in Business and Government');
  assert.equal(catalog.browse({ q: 'AI in Bus' }).books[0].id, ai.books[0].id);
  const author = target.authors.split(';')[0].trim().slice(0, 80);
  if (author) assert.ok(catalog.browse({ q: author, field: 'author' }).total > 0);
});

test('invalid pagination and query objects fail closed', () => {
  const catalog = createBookCatalogue();
  for (const input of [{ page: '0' }, { page: '-1' }, { page: '1.5' }, { page: '100000' }, { q: [] }, { q: 'x'.repeat(81) },
    { source: 'secret-source' }, { field: 'description' }, { language: 'xx' }, { url: 'https://localhost/' }, { page: 1 }]) assert.throws(() => catalog.browse(input), /invalid_browse/);
});

test('reader refuses arbitrary hosts, local targets, credentials and encoded redirect paths', () => {
  for (const value of ['http://library.oapen.org/bitstream/a.pdf', 'https://library.oapen.org.evil.test/bitstream/a.pdf',
    'https://user:pass@library.oapen.org/bitstream/a.pdf', 'https://library.oapen.org:444/bitstream/a.pdf',
    'https://library.oapen.org/bitstream/a.pdf?url=https://localhost', 'https://127.0.0.1/bitstream/a.pdf',
    'https://library.oapen.org/bitstream/a%2fb.pdf', 'https://library.oapen.org/bitstream/a.html']) assert.equal(allowedOpenAccessPdfUrl(value), null);
  assert.equal(allowedOpenAccessPdfUrl('https://library.oapen.org/bitstream/handle/1/book.pdf;jsessionid=fixture?sequence=1').href,
    'https://library.oapen.org/bitstream/handle/1/book.pdf?sequence=1');
});

test('first-open check validates the PDF signature and total size, then caches bounded metadata', async () => {
  let calls = 0, clock = 0;
  const resolve = createOpenAccessResolver({ now: () => clock, transport: async (_url, { range }) => {
    calls++; assert.equal(range.header, 'bytes=0-4'); return response('%PDF-', probeHeaders);
  } });
  const one = await resolve(fixture); assert.equal(one.pdfBytes, 8);
  assert.equal((await resolve(fixture)).pdfBytes, 8); assert.equal(calls, 1);
  clock = 3600001; await resolve(fixture); assert.equal(calls, 2);
});

test('provider throttling backs off across titles and prevents repeated upstream probes', async () => {
  let calls = 0, clock = 0;
  const resolve = createOpenAccessResolver({ now: () => clock, transport: async () => {
    calls++; return response('', { 'retry-after': '120' }, 429);
  } });
  await assert.rejects(resolve(fixture), error => error.retryAfterMs === 120000);
  await assert.rejects(resolve({ ...fixture, id: 'another-title' }), /provider_busy/);
  assert.equal(calls, 1);
  clock = 120001;
  await assert.rejects(resolve(fixture), /provider_busy/); assert.equal(calls, 2);
  assert.equal(openAccessRetryError({ 'retry-after': '999999999' }).retryAfterMs, 86400000);
  assert.equal(openAccessRetryError({ 'retry-after': 'Fri, 01 Jan 2098 00:00:00 GMT' }).retryAfterMs, 86400000);
  assert.equal(openAccessRetryError({ 'retry-after': 'invalid' }).retryAfterMs, 60000);
});

test('bad content, unknown or excessive size, compression and invalid ranges cannot be PDF books', async () => {
  for (const headers of [{ ...probeHeaders, 'content-type': 'text/html' }, { ...probeHeaders, 'content-range': 'bytes 0-4/999999999' },
    { ...probeHeaders, 'content-range': 'bytes 1-5/8' }, { ...probeHeaders, 'content-length': '6' }, { ...probeHeaders, 'content-encoding': 'gzip' }]) {
    await assert.rejects(probeOpenAccessPdf(fixture, { transport: async () => response('%PDF-', headers) }), /provider_response_rejected/);
  }
  await assert.rejects(probeOpenAccessPdf(fixture, { transport: async () => response('<html', probeHeaders) }), /pdf_signature_rejected/);
  await assert.rejects(probeOpenAccessPdf(fixture, { transport: async () => response('%P', probeHeaders) }), /pdf_signature_rejected/);
  await assert.rejects(probeOpenAccessPdf(fixture, { transport: async () => response('', { location: 'http://169.254.169.254/x.pdf' }, 302) }), /redirect_rejected/);
  const noRange = await probeOpenAccessPdf(fixture, { transport: async () => response('%PDF-1.7', { 'content-type': 'application/pdf', 'content-length': '8' }, 200) });
  assert.equal(noRange.pdfBytes, 8);
});

test('authenticated browse and open-access reader preserve private bounds and download headers', async t => {
  let calls = 0;
  const dataDirectory = await mkdtemp(join(tmpdir(), 'streamio-books-cache-route-'));
  t.after(() => rm(dataDirectory, { recursive: true, force: true }));
  const app = express();
  mountBooks(app, { dataDirectory, requireAuth(req, res, next) { if (req.headers.authorization !== 'fixture') return res.sendStatus(401); req.auth = { accountId: 'synthetic-reader' }; next(); },
    booksDiscovery: { trending: async () => ({}), search: async () => ({ results: [], sources: {} }) }, logger: { info() {} },
    transport: async (_url, { range }) => {
      calls++;
      return range?.header === 'bytes=0-4' ? response('%PDF-', probeHeaders) : response('%PDF-1.7', { 'content-type': 'application/pdf', 'content-length': '8' }, 200);
    } });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`, headers = { authorization: 'fixture' };
  assert.equal((await fetch(base + '/books/api/browse')).status, 401);
  const page = await fetch(base + '/books/api/browse?source=doab&page=2', { headers });
  assert.equal(page.status, 200); assert.match(page.headers.get('cache-control'), /private, no-store/);
  const payload = await page.json(); assert.equal(payload.page, 2); assert.ok(payload.total >= 1500); assert.equal(calls, 0);
  const book = payload.books[0];
  const edition = '/books/api/edition/' + book.id;
  assert.equal((await fetch(base + edition)).status, 401);
  assert.deepEqual(await (await fetch(base + edition, { headers })).json(), book);
  assert.equal((await fetch(base + '/books/api/edition/absent', { headers })).status, 404);
  assert.equal((await fetch(base + book.readUrl)).status, 401);
  assert.equal((await fetch(base + book.readUrl + '?url=https://localhost', { headers })).status, 404); assert.equal(calls, 0);
  const head = await fetch(base + book.readUrl, { method: 'HEAD', headers });
  assert.equal(head.status, 200); assert.equal(head.headers.get('content-length'), '8'); assert.equal(calls, 1);
  const download = await fetch(base + book.downloadUrl, { headers });
  assert.equal(download.status, 200); assert.match(download.headers.get('content-disposition'), /^attachment/);
  assert.equal(await download.text(), '%PDF-1.7'); assert.equal(calls, 1);
  assert.equal((await fetch(base + book.readUrl, { headers: { ...headers, Range: 'bytes=8-9' } })).status, 416);
  assert.equal(calls, 1);
});

test('a throttled transfer backs off the provider while catalogue browsing stays usable', async t => {
  let calls = 0;
  const dataDirectory = await mkdtemp(join(tmpdir(), 'streamio-books-cache-route-'));
  t.after(() => rm(dataDirectory, { recursive: true, force: true }));
  const app = express();
  mountBooks(app, { dataDirectory, requireAuth(req, _res, next) { req.auth = { accountId: 'synthetic-reader' }; next(); },
    booksDiscovery: { trending: async () => ({}), search: async () => ({ results: [], sources: {} }) }, logger: { info() {} },
    transport: async () => { calls++; return response('', { 'retry-after': '120' }, 429); } });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const blocked = await fetch(`${base}/books/api/pdf/${OPEN_ACCESS_BOOKS[0].id}`);
  assert.equal(blocked.status, 503); assert.equal(blocked.headers.get('retry-after'), '120');
  assert.equal((await fetch(`${base}/books/api/pdf/${OPEN_ACCESS_BOOKS[1].id}`)).status, 503);
  const browse = await fetch(base + '/books/api/browse'); assert.equal(browse.status, 200);
  assert.ok((await browse.json()).catalogTotal >= 1504); assert.equal(calls, 1);
});


test('cached PDF ranges survive another title throttle and a non-range origin is fetched once', async t => {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'streamio-books-cache-ranges-'));
  t.after(() => rm(dataDirectory, { recursive: true, force: true }));
  const app = express(); let calls = 0;
  mountBooks(app, { dataDirectory, requireAuth(req, _res, next) { req.auth = { accountId: 'synthetic-reader' }; next(); }, logger: { info() {} },
    transport: async (_url, options) => {
      assert.equal(options.range, null); calls++;
      return calls === 1 ? response('%PDF-1.7', { 'content-type': 'application/pdf', 'content-length': '8' }, 200) : response('', { 'retry-after': '120' }, 429);
    } });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/books/api/pdf/`;
  const first = await fetch(base + OPEN_ACCESS_BOOKS[0].id); assert.equal(await first.text(), '%PDF-1.7');
  assert.equal((await fetch(base + OPEN_ACCESS_BOOKS[1].id)).status, 503);
  const ranges = await Promise.all([0, 1, 2].map(start => fetch(base + OPEN_ACCESS_BOOKS[0].id, { headers: { Range: `bytes=${start}-${start + 2}` } })));
  for (let i = 0; i < ranges.length; i++) { assert.equal(ranges[i].status, 206); assert.equal(await ranges[i].text(), '%PDF-1.7'.slice(i, i + 3)); }
  assert.equal(calls, 2, 'only initial full transfer and one upstream throttle');
});

test('a failed book and its retry do not impose a collection-wide cooldown', async t => {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'streamio-books-cache-failure-'));
  t.after(() => rm(dataDirectory, { recursive: true, force: true }));
  const app = express(); let calls = 0;
  mountBooks(app, { dataDirectory, requireAuth(req, _res, next) { req.auth = { accountId: 'synthetic-reader' }; next(); }, logger: { info() {} },
    transport: async () => { calls++; return calls === 1 ? response('missing', { 'content-type': 'text/html', 'content-length': '7' }, 404) : response('%PDF-1.7', { 'content-type': 'application/pdf', 'content-length': '8' }, 200); } });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/books/api/pdf/`;
  assert.equal((await fetch(base + OPEN_ACCESS_BOOKS[0].id)).status, 502);
  assert.equal((await fetch(base + OPEN_ACCESS_BOOKS[0].id)).status, 503);
  const valid = await fetch(base + OPEN_ACCESS_BOOKS[1].id); assert.equal(valid.status, 200); assert.equal(await valid.text(), '%PDF-1.7');
  assert.equal(calls, 2);
});
