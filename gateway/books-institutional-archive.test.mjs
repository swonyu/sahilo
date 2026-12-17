import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyPublisherPdfLink, isReviewedPublisherPdf, isReviewedPublisherApiPdfUrl, bookPdfByteLimit } from './integrations/books-publisher-links.mjs';
import { openAccessFullPdf } from './integrations/books-open-access.mjs';
import { createBookCatalogue } from './integrations/books-catalogue.mjs';

const original = JSON.parse(readFileSync(new URL('./integrations/data/doab-books.json', import.meta.url))).books
  .find(book => book.id === 'doab-20.500.12854-92964');

test('the unchanged institutional edition binds its actual NC-ND grant without rewriting catalogue metadata', async () => {
  const input = structuredClone(original), book = applyPublisherPdfLink(input);
  assert.deepEqual(input, original);
  assert.equal(isReviewedPublisherPdf(book), true);
  for (const key of ['id', 'title', 'authors', 'description', 'publisher', 'year', 'doi', 'isbn', 'sourceUrl', 'coverUrl']) {
    assert.deepEqual(book[key], original[key], key);
  }
  assert.deepEqual(book.catalogueLicense, original.license);
  assert.deepEqual(book.license, { label: 'CC BY-NC-ND 4.0', url: 'https://creativecommons.org/licenses/by-nc-nd/4.0/' });
  assert.equal(book.pdfDeliverySource.name, 'Faculty of Artes Liberales, University of Warsaw · Zenodo');
  assert.equal(book.pdfDeliverySource.url, 'https://zenodo.org/records/3332664');
  assert.equal(bookPdfByteLimit(book), 64 * 1024 * 1024);
  assert.equal(isReviewedPublisherApiPdfUrl(book.pdfUrl), true);
  assert.match(book.rightsNote, /noncommercial sharing only/);
  const dto = createBookCatalogue().browse({ q: 'De viris mulieribusque illustribus', source: 'doab' }).books.find(item => item.id === book.id);
  assert.deepEqual(dto.license, book.license);
  assert.deepEqual(dto.catalogueLicense, original.license);
  assert.deepEqual(dto.pdfDeliverySource, book.pdfDeliverySource);
  assert.equal(dto.pdfUrl, undefined);

  let invalidCalls = 0;
  for (const change of [{ publisher: 'Other' }, { doi: '10.5281/zenodo.1' }, { sourceUrl: book.sourceUrl + '?other=1' },
    { pdfUrl: book.pdfUrl + '?download=1' }, { pdfBytes: book.pdfBytes + 1 }, { pdfSha256: '0'.repeat(64) },
    { pdfVerifiedAt: 'never' }, { license: original.license }, { catalogueLicense: undefined },
    { catalogueLicense: { ...original.license, label: 'Other' } }, { rightsNote: 'Broader reuse allowed' },
    { pdfDeliverySource: { ...book.pdfDeliverySource, url: 'https://zenodo.org/records/1' } },
    { pdfDeliverySource: { ...book.pdfDeliverySource, name: 'Other' } }, { pdfArchive: {} }, { pdfSource: {} }]) {
    const changed = { ...book, ...change };
    assert.equal(isReviewedPublisherPdf(changed), false);
    await assert.rejects(openAccessFullPdf(changed, { transport: async () => { invalidCalls++; throw new Error('must not request'); } }), /invalid_manifest/);
  }
  assert.equal(invalidCalls, 0);
  let validCalls = 0;
  await assert.rejects(openAccessFullPdf(book, { transport: async url => {
    validCalls++; assert.equal(url.href, book.pdfUrl); throw new Error('fixture transport reached');
  } }), /fixture transport reached/);
  assert.equal(validCalls, 1);
  for (const input of [book.pdfUrl + '?download=1', book.pdfUrl + '#part', book.pdfUrl.replace('3332664', '3332665'),
    book.pdfUrl.replace('zenodo.org', 'zenodo.org.evil.test'), book.pdfUrl.replace('https:', 'http:')]) {
    assert.equal(isReviewedPublisherApiPdfUrl(input), false);
  }
});
