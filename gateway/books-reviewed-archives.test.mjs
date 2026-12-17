import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, open, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { mountBooks, requestPdf, openPdf } from './books.mjs';
import { applyPublisherPdfLink, bookPdfByteLimit, isReviewedPublisherPdf } from './integrations/books-publisher-links.mjs';
import { openAccessFullPdf, probeOpenAccessPdf } from './integrations/books-open-access.mjs';
import { OPEN_ACCESS_BOOKS, createBookCatalogue } from './integrations/books-catalogue.mjs';

const original = JSON.parse(readFileSync(new URL('./integrations/data/doab-books.json', import.meta.url))).books;
const reviewed = JSON.parse(readFileSync(new URL('./integrations/data/reviewed-pdf-archives.json', import.meta.url))).books;
const excluded = JSON.parse(readFileSync(new URL('./integrations/data/reviewed-pdf-archives.json', import.meta.url))).excluded;

test('reviewed non-OBP archives preserve catalogue identity and generic PDF limits', () => {
  for (const link of reviewed) {
    const before = original.find(book => book.id === link.id);
    const book = OPEN_ACCESS_BOOKS.find(book => book.id === link.id);
    const field = link.legacyPdfArchive === true ? 'pdfArchive' : 'pdfDeliverySource';
    assert.deepEqual(book[field], link.delivery === 'publisher' ? { name: link.publisher, url: link.publisherUrl }
      : { name: `${link.institution || link.publisher} · Zenodo`, url: link.archiveUrl, ...(link.reviewedLargePdf ? { bytes: link.pdfBytes } : {}) });
    assert.equal(book.pdfSource, undefined);
    for (const key of ['id', 'providerId', 'provider', 'publisher', 'title', 'authors', 'doi', 'isbn', 'sourceUrl']) {
      assert.deepEqual(book[key], before[key]);
    }
    if (link.delivery === 'institutional-archive') {
      assert.deepEqual(book.catalogueLicense, before.license);
      assert.deepEqual(book.license, { label: link.licenseLabel, url: link.licenseUrl });
      assert.equal(book.rightsNote, link.rightsNote);
    } else {
      assert.deepEqual(book.license, before.license);
      assert.equal(book.rightsNote, link.rightsNote ?? before.rightsNote);
    }
    assert.equal(book.pdfUrl, link.pdfUrl);
    assert.equal(book.pdfBytes, link.pdfBytes);
    assert.equal(book.pdfSha256, link.pdfSha256);
    assert.equal(bookPdfByteLimit(book), link.reviewedLargePdf ? link.pdfBytes : 64 * 1024 * 1024);
    const dto = createBookCatalogue().browse({ q: book.title.slice(0, 80), source: 'doab' }).books.find(item => item.id === book.id);
    assert.deepEqual(dto[field], book[field]);
    for (const key of ['pdfUrl', 'pdfBytes', 'pdfSha256', 'bytes', 'editionVersion']) assert.equal(dto[key], undefined);
    assert.equal(dto.readUrl, `/books/api/pdf/${book.id}`);
  }
});

test('reviewed publisher notices remain visible and cannot be stripped before file delivery', async () => {
  const qualified = reviewed.filter(link => link.delivery === 'publisher' && link.rightsNote !== undefined);
  assert.equal(qualified.length, 6);
  let calls = 0;
  for (const link of qualified) {
    const book = OPEN_ACCESS_BOOKS.find(item => item.id === link.id);
    assert.equal(book.rightsNote, link.rightsNote);
    const dto = createBookCatalogue().browse({ q: book.title.slice(0, 80), source: 'doab' }).books.find(item => item.id === book.id);
    assert.equal(dto.rightsNote, link.rightsNote);
    for (const rightsNote of [undefined, '', 'Other terms', null]) {
      const changed = { ...book, rightsNote };
      assert.equal(isReviewedPublisherPdf(changed), false);
      await assert.rejects(openAccessFullPdf(changed, { transport: async () => { calls++; throw new Error('must_not_request'); } }), /invalid_manifest/);
    }
  }
  assert.equal(calls, 0);
});

test('request negotiation changes only for exact reviewed publisher API files', async t => {
  const seen = [];
  t.mock.method(https, 'get', (url, options, callback) => {
    seen.push({ url: String(url), headers: options.headers });
    queueMicrotask(() => callback({}));
    return new EventEmitter();
  });
  // Only enable the provider adapter after its native transport has been mocked.
  const savedAccess = process.env.SAHILO_ALLOW_REMOTE;
  process.env.SAHILO_ALLOW_REMOTE = '1';
  t.after(() => {
    if (savedAccess === undefined) delete process.env.SAHILO_ALLOW_REMOTE;
    else process.env.SAHILO_ALLOW_REMOTE = savedAccess;
  });
  const api = reviewed.filter(link => link.pdfUrl.startsWith('https://zenodo.org/api/records/'));
  assert.ok(api.length);
  for (const link of api) {
    await requestPdf(new URL(link.pdfUrl), {});
    assert.equal(seen.at(-1).headers.Accept, '*/*');
    assert.equal(seen.at(-1).headers['Accept-Encoding'], 'identity');
  }
  for (const url of [api[0].pdfUrl + '?download=1', api[0].pdfUrl.replace('/content', '/other'),
    'https://zenodo.org/api/records/1/files/unreviewed.pdf/content',
    ...reviewed.filter(link => !api.includes(link)).map(link => link.pdfUrl)]) {
    await requestPdf(new URL(url), {});
    assert.equal(seen.at(-1).headers.Accept, 'application/pdf', url);
  }
});

test('invalid reviewed identity rejects before consulting a persisted cache entry', async t => {
  const link = reviewed.find(link => link.delivery === 'publisher' && link.pdfBytes < 1024 * 1024);
  const valid = OPEN_ACCESS_BOOKS.find(book => book.id === link.id);
  let selected = { ...valid, publisher: 'Unreviewed publisher' }, calls = 0;
  const directory = await mkdtemp(join(tmpdir(), 'reviewed-cache-boundary-'));
  const cache = join(directory, 'book-pdf-cache'); await mkdir(cache, { mode: 0o700 });
  const key = createHash('sha256').update(valid.id).update('\0').update(valid.pdfUrl).update('\0').update(valid.pdfSha256).digest('hex');
  const path = join(cache, key + '.pdf');
  const file = await open(path, 'wx', 0o600);
  try { await file.truncate(valid.pdfBytes); await file.write(Buffer.from('%PDF-'), 0, 5, 0); }
  finally { await file.close(); }
  const app = express();
  mountBooks(app, { dataDirectory: directory, getBook: () => selected,
    requireAuth(req, res, next) { req.auth = { accountId: 'synthetic-owner' }; next(); },
    transport: async () => { calls++; throw new Error('local fixture has no upstream body'); }, logger: { info() {} } });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(directory, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${server.address().port}/books/api/pdf/${valid.id}`;
  assert.equal((await fetch(url)).status, 502);
  assert.equal((await stat(path)).size, valid.pdfBytes, 'invalid manifest must not consult or evict even a corrupt cache entry');
  assert.equal(calls, 0);
  selected = valid;
  assert.equal((await fetch(url)).status, 502);
  assert.equal(calls, 1, 'positive control: valid identity inspects the stale cache then reaches its injected transport');
  await assert.rejects(stat(path), { code: 'ENOENT' });
});

test('reviewed archive overlays reject original edition or reviewed mapping drift', () => {
  for (const link of reviewed) {
    const book = original.find(item => item.id === link.id);
    for (const change of [{ publisher: 'Other publisher' }, { doi: '10.5281/zenodo.1' },
      { sourceUrl: book.sourceUrl + '-other' }, { pdfUrl: book.pdfUrl + '?other=1' },
      { license: { ...book.license, url: 'https://creativecommons.org/licenses/by-nc/4.0/' } }]) {
      assert.throws(() => applyPublisherPdfLink({ ...book, ...change }), /invalid_reviewed_publisher_pdf/);
    }
    for (const change of [{ id: 'doab-unknown' }, { publisher: 'Other publisher' }, { doi: '10.5281/zenodo.1' },
      { sourceUrl: book.sourceUrl + '-other' }, { originalPdfUrl: book.pdfUrl + '?other=1' },
      { licenseUrl: 'https://creativecommons.org/licenses/by-nc/4.0/' }, { archiveUrl: 'https://zenodo.org/records/1' },
      { pdfUrl: link.pdfUrl + '&other=1' }, { pdfBytes: link.pdfBytes + 1 }, { pdfSha256: '0'.repeat(64) }, { verifiedAt: 'never' }]) {
      assert.throws(() => applyPublisherPdfLink(book, { ...link, ...change }), /invalid_reviewed_publisher_pdf/);
    }
  }
});

test('archive transport admits only the exact reviewed file and identity before requesting', async () => {
  for (const link of reviewed) {
    const book = OPEN_ACCESS_BOOKS.find(item => item.id === link.id);
    const field = link.legacyPdfArchive === true ? 'pdfArchive' : 'pdfDeliverySource';
    const otherField = field === 'pdfArchive' ? 'pdfDeliverySource' : 'pdfArchive';
    const host = new URL(book.pdfUrl).hostname;
    assert.ok(book[field]);
    let calls = 0;
    for (const change of [{ id: 'doab-unknown' }, { publisher: 'Other publisher' }, { doi: '10.5281/zenodo.1' },
      { sourceUrl: book.sourceUrl + '-other' }, { license: { ...book.license, url: 'https://creativecommons.org/licenses/by-nc/4.0/' } },
      { pdfBytes: book.pdfBytes + 1 }, { pdfSha256: '0'.repeat(64) }, { [field]: { ...book[field], url: 'https://zenodo.org/records/1' } },
      { [field]: undefined }, { [field]: undefined, [otherField]: book[field] },
      { [field]: undefined, pdfSource: { name: 'Open Book Publishers · Zenodo', url: link.archiveUrl } },
      { id: 'doab-unreviewed', publisher: 'Other publisher', doi: '10.5281/zenodo.1', [field]: undefined,
        pdfSource: { name: 'Open Book Publishers · Zenodo', url: link.archiveUrl } },
      ...[book.pdfUrl.replace(host, host.toUpperCase()), book.pdfUrl.replace(`https://${host}/`, `https://${host}/./`)].map(pdfUrl => ({
        id: 'doab-unreviewed', [field]: undefined, pdfSource: { name: 'Open Book Publishers · Zenodo', url: link.archiveUrl }, pdfUrl })),
      { [field]: undefined, pdfSource: { name: 'Open Book Publishers · Zenodo', url: 'https://zenodo.org/records/19851061' },
        pdfUrl: 'https://zenodo.org/records/19851061/files/ead69e08-8bbd-4f87-a5bf-7d5f3b714899_book.pdf' },
      { pdfUrl: book.pdfUrl + '&other=1' }]) {
      await assert.rejects(openAccessFullPdf({ ...book, ...change }, { transport: async () => { calls++; throw new Error('must_not_request'); } }), /invalid_manifest/);
    }
    assert.equal(calls, 0);
    const response = Object.assign(Readable.from([]), { statusCode: 200,
      headers: { 'content-type': 'application/octet-stream', 'content-length': String(book.pdfBytes) } });
    const result = await openAccessFullPdf(book, { transport: async url => { calls++; assert.equal(url.href, link.pdfUrl); return response; } });
    assert.equal(result.bytes, link.pdfBytes);
    result.stream.destroy();
    assert.equal(calls, 1);
    await assert.rejects(openAccessFullPdf(book, { transport: async () => Object.assign(Readable.from([]), {
      statusCode: 302, headers: { location: reviewed.find(item => item.id !== book.id).pdfUrl },
    }) }), /redirect_rejected/);
  }
});

test('an internally conflicting licence is excluded from delivery while catalogue identity remains discoverable', async () => {
  for (const id of ['doab-20.500.12854-183487', 'doab-20.500.12854-163333', 'doab-20.500.12854-82229']) {
    const book = OPEN_ACCESS_BOOKS.find(item => item.id === id);
    assert.equal(book.readingRestriction, 'rights_conflict');
    assert.equal(book.pdfArchive, undefined);
    assert.equal(book.coverUrl, null, 'the conflicting edition does not reuse its separately unverified cover');
    assert.equal(book.license.label, 'Licence requires confirmation');
    const dto = createBookCatalogue().browse({ q: book.title.slice(0, 80), source: 'doab' }).books.find(item => item.id === id);
    assert.equal(dto.readingRestriction, 'rights_conflict');
    assert.equal(dto.availability, 'rights_unconfirmed');
    assert.equal(dto.availabilityScore, 0.1);
    assert.equal(dto.sourceUrl, original.find(item => item.id === id).sourceUrl);
    let calls = 0;
    const transport = async () => { calls++; throw new Error('must_not_request'); };
    for (const record of [book, { ...book, readingRestriction: undefined }]) {
      await assert.rejects(openAccessFullPdf(record, { transport }), /book_rights_unconfirmed/);
      await assert.rejects(openPdf(record, null, { transport }), /book_rights_unconfirmed/);
      await assert.rejects(probeOpenAccessPdf(record, { transport }), /book_rights_unconfirmed/);
    }
    assert.equal(calls, 0);
  }
});

test('known conflicting editions deny owner and viewer PDF requests before cache or upstream access', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'streamio-excluded-editions-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let calls = 0;
  const app = express();
  mountBooks(app, { dataDirectory: directory,
    getBook: id => {
      const book = OPEN_ACCESS_BOOKS.find(item => item.id === id);
      return book && { ...book, readingRestriction: undefined };
    },
    requireAuth(req, _res, next) { req.auth = { accountId: req.headers['x-test-account'] }; next(); },
    transport: async () => { calls++; throw new Error('must_not_request'); }, logger: { info() {} } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  for (const account of ['owner-fixture', 'viewer-fixture']) for (const { id } of excluded) {
    for (const [suffix, init] of [['', { method: 'HEAD' }], ['', {}], ['', { headers: { Range: 'bytes=0-4' } }], ['?download=1', {}]]) {
      const denied = await fetch(`http://127.0.0.1:${server.address().port}/books/api/pdf/${id}${suffix}`, {
        ...init, headers: { ...init.headers, 'x-test-account': account } });
      assert.equal(denied.status, 403, `${account} ${id} ${init.method || 'GET'} ${suffix}`);
      if (init.method !== 'HEAD') assert.deepEqual(await denied.json(), { error: 'book_rights_unconfirmed' });
    }
  }
  assert.equal(calls, 0);
  await assert.rejects(stat(join(directory, 'book-pdf-cache')), { code: 'ENOENT' });
});
