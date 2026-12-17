import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { applyPublisherPdfLink, allowedPublisherArchivePdfUrl, bookPdfByteLimit } from './integrations/books-publisher-links.mjs';
import { openAccessFullPdf } from './integrations/books-open-access.mjs';
import { BOOKS, CURATED_BOOKS, publicBooks } from './integrations/books-catalog.mjs';
import { OPEN_ACCESS_BOOKS, createBookCatalogue } from './integrations/books-catalogue.mjs';

const original = JSON.parse(readFileSync(new URL('./integrations/data/doab-books.json', import.meta.url))).books;
const reviewed = JSON.parse(readFileSync(new URL('./integrations/data/obp-pdf-links.json', import.meta.url))).books;
const body = Buffer.from('%PDF-1.7\nfixture');
const digest = createHash('sha256').update(body).digest('hex');
const url = 'https://zenodo.org/records/19851061/files/ead69e08-8bbd-4f87-a5bf-7d5f3b714899_book.pdf';
const record = { id: 'doab-fixture', providerId: 'doab', pdfSource: { name: 'Open Book Publishers · Zenodo' }, pdfUrl: url, pdfBytes: body.length, pdfSha256: digest };
const response = (data = body, headers = {}, statusCode = 200) => Object.assign(Readable.from([data]), { statusCode,
  headers: { 'content-type': 'application/octet-stream', 'content-length': String(data.length), ...headers } });

test('larger publisher delivery is bound to the exact reviewed edition while generic limits remain 64 MiB', () => {
  const ordinary = 64 * 1024 * 1024;
  for (const id of ['doab-20.500.12854-151853', 'doab-20.500.12854-69651', 'doab-20.500.12854-72070', 'doab-20.500.12854-30096']) {
    const book = OPEN_ACCESS_BOOKS.find(item => item.id === id);
    assert.ok(book.pdfBytes > ordinary && book.pdfBytes <= 96 * 1024 * 1024);
    assert.equal(bookPdfByteLimit(book), book.pdfBytes);
    for (const change of [{ id: 'doab-unknown' }, { providerId: 'unknown' }, { providerId: 'obp' }, { doi: '10.11647/obp.0000' },
      { sourceUrl: book.sourceUrl + '-other' }, { pdfUrl: book.pdfUrl + '?other=1' }, { pdfBytes: book.pdfBytes + 1 },
      { pdfSha256: '0'.repeat(64) }, { pdfSource: undefined }, { pdfSource: { ...book.pdfSource, url: 'https://zenodo.org/records/1' } }]) {
      assert.equal(bookPdfByteLimit({ ...book, ...change }), ordinary);
    }
    const dto = createBookCatalogue().browse({ q: book.title.split(/\s+/).slice(0, 3).join(' '), source: 'doab' }).books.find(item => item.id === id);
    assert.equal(dto.bytes, book.pdfBytes);
    assert.equal(dto.pdfSha256, undefined);
  }
  assert.equal(bookPdfByteLimit(record), ordinary);
  assert.equal(bookPdfByteLimit({ ...record, pdfBytes: ordinary + 1 }), ordinary);
});

test('a caller cannot enlarge unreviewed archive or generic repository transfers', async () => {
  let calls = 0;
  const oversized = 64 * 1024 * 1024 + 1;
  for (const maximum of [96 * 1024 * 1024, NaN, Infinity]) {
    await assert.rejects(openAccessFullPdf({ ...record, pdfBytes: oversized }, { maximum,
      transport: async () => { calls++; throw new Error('must not request'); } }), /invalid_manifest/);
  }
  assert.equal(calls, 0);
  const stream = response(body, { 'content-type': 'application/pdf', 'content-length': String(oversized) });
  await assert.rejects(openAccessFullPdf({ providerId: 'doab', pdfUrl: 'https://library.oapen.org/bitstream/generic.pdf' }, {
    maximum: 96 * 1024 * 1024, transport: async () => { calls++; return stream; },
  }), /provider_response_rejected/);
  assert.equal(calls, 1);
  assert.equal(stream.destroyed, true);
});

test('a full title pasted to the query limit still finds its own edition', () => {
  const book = OPEN_ACCESS_BOOKS.find(item => item.id === 'doab-20.500.12854-30096');
  assert.ok(book.title.length > 80);
  const catalogue = createBookCatalogue();
  assert.ok(catalogue.browse({ q: book.title.slice(0, 80), source: 'doab' }).books.some(item => item.id === book.id));
  assert.equal(catalogue.browse({ q: 'Simplified Signs Vo', source: 'doab' }).total, 0, 'ordinary short prefixes keep their existing minimum');
});

test('reviewed archive editions retain DOAB identities, rights, progress keys and provenance', () => {
  assert.ok(reviewed.length > 0 && reviewed.length <= 52);
  assert.equal(new Set(reviewed.map(x => x.id)).size, reviewed.length);
  assert.equal(OPEN_ACCESS_BOOKS.length, original.length);
  const linked = OPEN_ACCESS_BOOKS.filter(book => book.pdfSource);
  assert.equal(linked.length, reviewed.filter(book => book.id.startsWith('doab-')).length);
  for (const book of linked) {
    const before = original.find(x => x.id === book.id);
    for (const key of ['id', 'providerId', 'sourceUrl', 'title', 'authors', 'license', 'isbn', 'doi']) assert.deepEqual(book[key], before[key]);
    assert.ok(allowedPublisherArchivePdfUrl(book.pdfUrl));
    assert.equal(book.pdfSha256, reviewed.find(x => x.id === book.id).pdfSha256);
  }
  const catalogue = createBookCatalogue();
  const dto = catalogue.browse({ q: linked[0].title.slice(0, 80), source: 'doab' }).books.find(x => x.id === linked[0].id);
  assert.deepEqual(dto.pdfSource, linked[0].pdfSource);
  assert.equal(dto.readUrl, `/books/api/pdf/${dto.id}`);
  assert.equal(dto.availability, 'source_listed_pdf');
  for (const key of ['pdfUrl', 'pdfBytes', 'pdfSha256']) assert.equal(dto[key], undefined);
});

test('the review overlay rejects edition/rights drift and unpinned files', () => {
  const link = reviewed[0], book = original.find(x => x.id === link.id);
  for (const change of [{ doi: '10.11647/obp.0000' }, { sourceUrl: book.sourceUrl + '-other' },
    { originalPdfUrl: 'https://library.oapen.org/bitstream/other.pdf' }, { licenseUrl: 'https://creativecommons.org/licenses/by-nc/4.0/' },
    { pdfSha256: '' }, { pdfBytes: 96 * 1024 * 1024 + 1 }, { archiveUrl: 'https://zenodo.org/records/1' },
    { thothWorkId: 'another-edition' }, { verifiedAt: 'never' }]) {
    assert.throws(() => applyPublisherPdfLink(book, { ...link, ...change }), /invalid_reviewed_publisher_pdf/);
  }
  assert.equal(applyPublisherPdfLink(original[0], undefined), original[0]);
});

test('curated archive links preserve book IDs and require the exact publisher edition', () => {
  const linked = BOOKS.filter(book => book.pdfSource);
  assert.equal(linked.length, 6);
  const local = BOOKS.find(book => book.id === 'obp-0109');
  assert.equal(local.pdfSource, undefined, 'the local Conservation Evidence copy is not mislabelled as a Zenodo archive');
  assert.equal(local.pdfSha256, '9988c2958601f31f32cc451552e0769a9fb903411b40e449a5c7137c832b2521');
  for (const book of linked) {
    const before = CURATED_BOOKS.find(item => item.id === book.id);
    const link = reviewed.find(item => item.id === book.id);
    for (const key of ['id', 'providerId', 'sourceUrl', 'title', 'authors', 'license', 'doi']) assert.deepEqual(book[key], before[key]);
    assert.equal(book.pdfUrl, link.pdfUrl);
    assert.equal(book.pdfSha256, link.pdfSha256);
    for (const change of [{ id: 'obp-0000' }, { doi: '10.11647/obp.0000' }, { providerId: 'unknown' },
      { provider: 'Another publisher' }, { sourceUrl: before.sourceUrl + '/other' },
      { pdfUrl: before.pdfUrl.replace('books.openbookpublishers.com', 'evil.test') }, { pdfBytes: before.pdfBytes + 1 }]) {
      assert.throws(() => applyPublisherPdfLink({ ...before, ...change }, link), /invalid_reviewed_publisher_pdf/);
    }
    for (const change of [{ pdfUrl: link.pdfUrl.replace('zenodo.org', 'evil.test') },
      { pdfUrl: link.pdfUrl.replace('_book.pdf', '_chapter.pdf') }, { pdfUrl: link.pdfUrl + '?download=1' }]) {
      assert.throws(() => applyPublisherPdfLink(before, { ...link, ...change }), /invalid_reviewed_publisher_pdf/);
    }
  }
  assert.ok(publicBooks().every(book => !('pdfSha256' in book) && !('pdfUrl' in book)));
});

test('curated editions reuse the pinned archive transport without admitting repository URLs', async () => {
  const result = await openAccessFullPdf({ ...record, providerId: 'obp' }, { transport: async selected => {
    assert.equal(selected.href, url); return response();
  } });
  assert.equal(result.bytes, body.length); result.stream.destroy();
  let calls = 0;
  for (const change of [{ pdfSource: undefined, pdfUrl: 'https://library.oapen.org/bitstream/other.pdf' },
    { providerId: 'unknown' }, { pdfUrl: url.replace('zenodo.org', 'evil.test') }]) {
    await assert.rejects(openAccessFullPdf({ ...record, providerId: 'obp', ...change }, {
      transport: async () => { calls++; return response(); }
    }), /invalid_manifest/);
  }
  assert.equal(calls, 0);
});

test('archive transport refuses arbitrary hosts, paths, queries, credentials and unpinned content', async () => {
  for (const input of [url.replace('https:', 'http:'), url.replace('zenodo.org', 'zenodo.org.evil.test'),
    url.replace('zenodo.org', 'user:pass@zenodo.org'), url + '?download=1', url + '#fragment',
    url.replace('_book.pdf', '_chapter.pdf'), url.replace('ead69e08', '%65ad69e08'), 'https://127.0.0.1/a.pdf']) {
    assert.equal(allowedPublisherArchivePdfUrl(input), null);
  }
  let calls = 0;
  for (const change of [{ pdfSha256: undefined }, { pdfBytes: undefined }, { pdfBytes: 0 }, { pdfUrl: 'https://zenodo.org/private' }]) {
    await assert.rejects(openAccessFullPdf({ ...record, ...change }, { transport: async () => { calls++; return response(); } }), /invalid_manifest/);
  }
  assert.equal(calls, 0);
});

test('archive accepts only the pinned whole-file response and preserves throttling', async () => {
  const hosts = [];
  const result = await openAccessFullPdf(record, { checkHost: h => hosts.push(h), transport: async (_url, options) => {
    assert.equal(options.range, null); return response();
  } });
  assert.equal(result.bytes, body.length); result.stream.destroy(); assert.deepEqual(hosts, ['zenodo.org']);
  for (const headers of [{ 'content-type': 'text/html' }, { 'content-encoding': 'gzip' }, { 'content-length': String(body.length + 1) }]) {
    await assert.rejects(openAccessFullPdf(record, { transport: async () => response(body, headers) }), /provider_response_rejected/);
  }
  await assert.rejects(openAccessFullPdf(record, { transport: async () => response(body, { location: url.replace('/19851061/', '/999/') }, 302) }), /redirect_rejected/);
  await assert.rejects(openAccessFullPdf(record, { transport: async () => response(body, { 'retry-after': '120' }, 429) }),
    error => error.retryAfterMs === 120000 && error.upstreamHost === 'zenodo.org');
  for (const status of [401, 403, 405]) await assert.rejects(openAccessFullPdf(record, { transport: async () => response(body, {}, status) }),
    error => error.message === 'provider_restricted' && error.retryAfterMs === 300000 && error.upstreamHost === 'zenodo.org');
  await assert.rejects(openAccessFullPdf(record, { transport: async () => response(body, { 'x-amzn-waf-action': 'captcha' }) }), /provider_restricted/);
});
