import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyPublisherPdfLink, allowedPublisherArchivePdfUrl, isReviewedPublisherPdf, bookPdfByteLimit } from './integrations/books-publisher-links.mjs';
import { openAccessFullPdf } from './integrations/books-open-access.mjs';
import { createBookCatalogue } from './integrations/books-catalogue.mjs';

const original = JSON.parse(readFileSync(new URL('./integrations/data/doab-books.json', import.meta.url))).books
  .find(book => book.id === 'doab-20.500.12854-176751');

test('the Firenze full edition binds its publisher file, licence and checksum before transport', async () => {
  const input = structuredClone(original), book = applyPublisherPdfLink(input);
  assert.deepEqual(input, original);
  assert.equal(isReviewedPublisherPdf(book), true);
  assert.equal(book.pdfUrl, 'https://media.fupress.com/files/pdf/24/16227/45578');
  assert.equal(book.pdfBytes, 3441255);
  assert.equal(book.pdfSha256, 'c2fbb15f89effb659f8f74e9027c551afe92a605d8e9b020519657b9fba2f83e');
  assert.deepEqual(book.license, { label: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' });
  assert.deepEqual(book.pdfDeliverySource, { name: 'Firenze University Press', url: 'https://books.fupress.com/catalogue/hunting-secrets/16227' });
  assert.equal(bookPdfByteLimit(book), 64 * 1024 * 1024);
  const dto = createBookCatalogue().browse({ q: 'Hunting Secrets', source: 'doab' }).books.find(item => item.id === book.id);
  assert.deepEqual(dto.pdfDeliverySource, book.pdfDeliverySource);
  assert.equal(dto.pdfUrl, undefined);
  let calls = 0;
  for (const change of [{ publisher: 'Other' }, { doi: '10.36253/other' }, { sourceUrl: book.sourceUrl + '?other=1' },
    { pdfUrl: book.pdfUrl + '?download=1' }, { pdfBytes: book.pdfBytes + 1 }, { pdfSha256: '0'.repeat(64) },
    { pdfVerifiedAt: 'never' }, { license: { label: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by-nc/4.0/' } },
    { pdfDeliverySource: { ...book.pdfDeliverySource, name: 'Other' } },
    { pdfDeliverySource: { ...book.pdfDeliverySource, url: 'https://books.fupress.com/catalogue/other/16227' } }, { pdfArchive: {} }, { pdfSource: {} }]) {
    const changed = { ...book, ...change };
    assert.equal(isReviewedPublisherPdf(changed), false);
    await assert.rejects(openAccessFullPdf(changed, { transport: async () => { calls++; throw new Error('must not request'); } }), /invalid_manifest/);
  }
  assert.equal(calls, 0);
  await assert.rejects(openAccessFullPdf(book, { transport: async url => {
    calls++; assert.equal(url.href, book.pdfUrl); throw new Error('fixture transport reached');
  } }), /fixture transport reached/);
  assert.equal(calls, 1);
  for (const url of [book.pdfUrl + '?download=1', book.pdfUrl + '#page=2', book.pdfUrl.replace('45578', '45579'),
    book.pdfUrl.replace('media.fupress.com', 'media.fupress.com.evil.test'), book.pdfUrl.replace('https:', 'http:'),
    'https://user:pass@media.fupress.com/files/pdf/24/16227/45578', 'https://media.fupress.com:8443/files/pdf/24/16227/45578']) {
    assert.equal(allowedPublisherArchivePdfUrl(url), null);
  }
});
