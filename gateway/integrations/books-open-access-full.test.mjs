import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { openAccessFullPdf } from './books-open-access.mjs';
const book = { id: 'doab-fixture', providerId: 'doab', pdfUrl: 'https://library.oapen.org/bitstream/1/1/book.pdf' };
const response = (statusCode = 200, headers = {}) => Object.assign(Readable.from(['%PDF-test']), {
  statusCode, headers: { 'content-type': 'application/pdf', 'content-length': '9', ...headers },
});
test('full open-access transfer makes one request without a probe or Range header', async () => {
  let calls = 0;
  const result = await openAccessFullPdf(book, { transport: async (_url, options) => {
    calls++; assert.equal(options.range, null); return response();
  } });
  assert.equal(result.bytes, 9); assert.equal(calls, 1);
  let body = ''; for await (const chunk of result.stream) body += chunk;
  assert.equal(body, '%PDF-test');
});
test('full transfer rejects invalid types, lengths, encoding and redirects', async () => {
  for (const [status, headers] of [[206, {}], [200, { 'content-length': '0' }], [200, { 'content-length': '67108865' }],
    [200, { 'content-type': 'text/html' }], [200, { 'content-encoding': 'gzip' }],
    [302, { location: 'http://127.0.0.1/private' }]]) {
    const value = response(status, headers);
    await assert.rejects(openAccessFullPdf(book, { transport: async () => value }));
    assert.equal(value.destroyed, true);
  }
});
test('upstream throttling is surfaced with Retry-After and no retry loop', async () => {
  let calls = 0;
  await assert.rejects(openAccessFullPdf(book, { transport: async () => { calls++; return response(429, { 'retry-after': '120' }); } }),
    error => error.retryAfterMs === 120000);
  assert.equal(calls, 1);
});
