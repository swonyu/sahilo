import { requireProviderAccess } from './provider-policy.mjs';
import https from 'node:https';
import { lookup } from 'node:dns';
import { isIP } from 'node:net';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { BOOKS, publicBooks } from './integrations/books-catalog.mjs';
import { mountBooksDiscovery } from './integrations/books-discovery.mjs';
import { mountBookCatalogue, openAccessBook } from './integrations/books-catalogue.mjs';
import { allowedOpenAccessPdfUrl, openAccessFullPdf, openAccessRetryError, openAccessRestrictionError } from './integrations/books-open-access.mjs';
import { createBooksPdfCache } from './integrations/books-pdf-cache.mjs';
import { mountBookClassics } from './integrations/books-classics.mjs';
import { acoBook } from './integrations/books-aco-catalog.mjs';
import { mountAcoReader } from './integrations/books-aco-reader.mjs';
import { openIntroBook } from './integrations/books-openintro.mjs';
import { hasLocalPdf, openLocalPdf, isLocalPdfReady } from './integrations/books-local-pdfs.mjs';
import { bookPdfByteLimit, MAX_REVIEWED_PDF_BYTES, isPdfReadingRestricted, requiresReviewedPublisherPdf,
  isReviewedPublisherPdf, isReviewedPublisherApiPdfUrl } from './integrations/books-publisher-links.mjs';

export const MAX_PDF_BYTES = 64 * 1024 * 1024;
export const MAX_RANGE_BYTES = 4 * 1024 * 1024;
const HOST = 'books.openbookpublishers.com';
export function publicIPv4(address) {
  if (isIP(address) !== 4) return false;
  const [a, b, c] = address.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113));
}
export function allowedPdfUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === HOST && !url.port && !url.username && !url.password && !url.search && !url.hash &&
      /^\/10\.11647\/obp\.\d{4}\.pdf$/i.test(url.pathname) ? url : null;
  } catch { return null; }
}
export function parseRange(value, total) {
  if (value === undefined) return null;
  const match = /^bytes=(\d+)-(\d*)$/.exec(value);
  if (!match) throw new Error('invalid_range');
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : Math.min(total - 1, start + MAX_RANGE_BYTES - 1);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= total || end >= total || end - start + 1 > MAX_RANGE_BYTES) throw new Error('invalid_range');
  return { start, end, header: `bytes=${start}-${end}` };
}
export function requestPdf(url, { signal, range, accept }) {
  return new Promise((resolve, reject) => {
    requireProviderAccess();
    const request = https.get(url, { signal, agent: false, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; StreamioBooks/1.0; personal-reader)', Accept: accept ?? (isReviewedPublisherApiPdfUrl(url) ? '*/*' : 'application/pdf'), 'Accept-Encoding': 'identity', ...(range ? { Range: range.header } : {}) },
      lookup(hostname, options, callback) {
        lookup(hostname, { all: true, family: 4 }, (error, addresses) => {
          if (error || !addresses?.length || addresses.some(entry => !publicIPv4(entry.address))) return callback(new Error('provider_address_rejected'));
          callback(null, ...(options.all ? [[addresses[0]]] : [addresses[0].address, 4]));
        });
      },
    }, resolve);
    request.once('error', reject);
  });
}
export async function openPdf(book, range, { signal, transport = requestPdf } = {}) {
  if (isPdfReadingRestricted(book)) throw new Error('book_rights_unconfirmed');
  const validateUrl = book.providerId === 'doab' ? allowedOpenAccessPdfUrl : allowedPdfUrl;
  let url = validateUrl(book.pdfUrl);
  if (!url || book.pdfBytes > MAX_PDF_BYTES || book.pdfBytes <= 0) throw new Error('invalid_manifest');
  for (let redirects = 0; redirects <= 2; redirects++) {
    const response = await transport(url, { signal, range });
    if ([401, 403, 405].includes(response.statusCode) || response.headers['x-amzn-waf-action']) {
      response.destroy();
      throw openAccessRestrictionError(url.hostname);
    }
    if ([429, 503].includes(response.statusCode)) {
      response.destroy();
      const error = openAccessRetryError(response.headers); error.upstreamHost = url.hostname;
      throw error;
    }
    if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
      response.destroy();
      url = validateUrl(new URL(response.headers.location || '', url).href);
      if (!url || redirects === 2) throw new Error('redirect_rejected');
      continue;
    }
    const expectedLength = range ? range.end - range.start + 1 : book.pdfBytes;
    const valid = response.statusCode === (range ? 206 : 200) &&
      /^application\/pdf(?:\s*;|$)/i.test(response.headers['content-type'] || '') &&
      Number(response.headers['content-length']) === expectedLength &&
      !response.headers['content-encoding'] &&
      (!range || response.headers['content-range'] === `bytes ${range.start}-${range.end}/${book.pdfBytes}`);
    if (!valid) { response.destroy(); throw new Error('provider_response_rejected'); }
    return response;
  }
  throw new Error('redirect_rejected');
}
export function pdfGuard(expectedLength, requireSignature, maximum = MAX_PDF_BYTES) {
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > MAX_REVIEWED_PDF_BYTES) throw new Error('pdf_size_limit_invalid');
  let received = 0, prefix = Buffer.alloc(0), checked = !requireSignature;
  return new Transform({
    transform(chunk, encoding, callback) {
      received += chunk.length;
      if (received > expectedLength || received > maximum) return callback(new Error('pdf_size_rejected'));
      if (!checked) {
        prefix = Buffer.concat([prefix, chunk]);
        const signatureBytes = Math.min(5, expectedLength);
        if (prefix.length < signatureBytes) return callback();
        if (prefix.subarray(0, signatureBytes).toString('ascii') !== '%PDF-'.slice(0, signatureBytes)) return callback(new Error('pdf_signature_rejected'));
        checked = true; this.push(prefix); prefix = null;
      } else this.push(chunk);
      callback();
    },
    flush(callback) { callback(received === expectedLength && checked ? undefined : new Error('pdf_truncated')); },
  });
}
export function mountBooks(app, { requireAuth, transport = requestPdf, logger = console, booksDiscovery, booksWeights, dataDirectory,
  getBook = id => BOOKS.find(item => item.id === id) || openAccessBook(id) || openIntroBook(id) } = {}) {
  mountBooksDiscovery(app, { requireAuth, logger, discovery: booksDiscovery, weights: booksWeights });
  const cache = dataDirectory ? createBooksPdfCache({ directory: join(dataDirectory, 'book-pdf-cache') }) : null;
  const hostCooldowns = new Map();
  const bookCooldowns = new Map();
  let active = 0;
  const accounts = new Map();
  app.use('/books/api', requireAuth, (req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; sandbox", 'X-Frame-Options': 'DENY' });
    next();
  });
  app.get('/books/api/catalog', (req, res) => res.json({ scope: 'curated', books: publicBooks().filter(book => !hasLocalPdf(book.id) || isLocalPdfReady(book.id)) }));
  mountBookCatalogue(app, { logger, weights: booksWeights });
  mountBookClassics(app, { logger });
  mountAcoReader(app, { getBook: acoBook, logger });
  // Express also matches HEAD here. Preparing and serving ranges use the same verified disk copy.
  app.get('/books/api/pdf/:id', async (req, res) => {
    const record = getBook(req.params.id);
    if (!record || (hasLocalPdf(record.id) && !isLocalPdfReady(record.id)) || record.accessType === 'metadata_only' || Object.keys(req.query).some(key => key !== 'download') || (req.query.download !== undefined && req.query.download !== '1')) return res.status(404).json({ error: 'book_not_found' });
    if (isPdfReadingRestricted(record)) return res.status(403).json({ error: 'book_rights_unconfirmed' });
    if (requiresReviewedPublisherPdf(record) && !isReviewedPublisherPdf(record)) return res.status(502).json({ error: 'book_unavailable' });
    if (record.pdfBytes) {
      try { parseRange(req.headers.range, record.pdfBytes); }
      catch { return res.status(416).set('Content-Range', `bytes */${record.pdfBytes}`).end(); }
    }
    const account = req.auth?.accountId || req.auth?.username;
    if (!account) return res.status(403).json({ error: 'account_required' });
    // Cached ranges are small disk streams; upstream cache fills stay single-flight.
    // Invalid input must not trigger a fill. Exact bounds for source-listed sizes follow preparation.
    if (req.method !== 'HEAD' && req.headers.range !== undefined) {
      try { parseRange(req.headers.range, record.pdfBytes || MAX_PDF_BYTES); }
      catch {
        if (record.pdfBytes) res.set('Content-Range', `bytes */${record.pdfBytes}`);
        return res.status(416).end();
      }
    }
    if (active >= 16 || (accounts.get(account) || 0) >= 8) return res.status(429).set('Retry-After', '3').json({ error: 'books_busy' });
    active++; accounts.set(account, (accounts.get(account) || 0) + 1);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 115000);
    const abort = () => { if (!res.writableFinished) controller.abort(); };
    res.once('close', abort);
    const started = Date.now(); let outcome = 'ok', lease;
    try {
      if (!cache) throw new Error('books_cache_not_configured');
      const checkCooldown = until => {
        if (until > Date.now()) throw Object.assign(new Error('provider_busy'), { retryAfterMs: until - Date.now() });
      };
      const checkHost = host => checkCooldown(hostCooldowns.get(host));
      lease = await cache.ensureAndAcquire(record, { signal: controller.signal, fetchPdf: async ({ signal }) => {
        checkCooldown(bookCooldowns.get(record.id));
        try {
          if (hasLocalPdf(record.id)) return await openLocalPdf(record, { signal });
          if (record.providerId === 'doab' || record.pdfSource) return await openAccessFullPdf(record, { transport, signal, checkHost });
          checkHost(HOST);
          const stream = await openPdf(record, null, { transport, signal });
          return { stream, bytes: record.pdfBytes };
        } catch (error) {
          if (error.upstreamHost && error.retryAfterMs) hostCooldowns.set(error.upstreamHost, Date.now() + error.retryAfterMs);
          else if (!signal.aborted && !error.retryAfterMs) {
            bookCooldowns.delete(record.id); bookCooldowns.set(record.id, Date.now() + 60000);
            if (bookCooldowns.size > 64) bookCooldowns.delete(bookCooldowns.keys().next().value);
          }
          throw error;
        }
      } });
      const book = { ...record, pdfBytes: lease.bytes };
      if (req.method === 'HEAD') {
        res.set({ 'Content-Type': 'application/pdf', 'Content-Length': String(book.pdfBytes), 'Accept-Ranges': 'bytes',
          'Content-Disposition': `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${book.id}.pdf"` }).end();
        return;
      }
      let range;
      try { range = parseRange(req.headers.range, book.pdfBytes); }
      catch { outcome = 'invalid_range'; res.status(416).set('Content-Range', `bytes */${book.pdfBytes}`).end(); return; }
      const response = createReadStream(lease.path, range ? { start: range.start, end: range.end } : {});
      res.status(range ? 206 : 200).set({ 'Content-Type': 'application/pdf', 'Accept-Ranges': 'bytes',
        'Content-Length': String(range ? range.end - range.start + 1 : book.pdfBytes),
        'Content-Disposition': `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${book.id}.pdf"`,
        ...(range ? { 'Content-Range': `bytes ${range.start}-${range.end}/${book.pdfBytes}` } : {}),
      });
      await pipeline(response, pdfGuard(range ? range.end - range.start + 1 : book.pdfBytes, !range || range.start === 0, bookPdfByteLimit(record)), res, { signal: controller.signal });
    } catch (error) {
      outcome = controller.signal.aborted ? 'cancelled' : error.retryAfterMs ? 'retry_later' : 'error';
      if (!res.headersSent && !res.destroyed) {
        res.removeHeader('Content-Length');
        if (error.retryAfterMs) res.set('Retry-After', String(Math.ceil(error.retryAfterMs / 1000)));
        res.status(error.retryAfterMs ? 503 : 502).type('json').json({ error: 'book_unavailable' });
      }
      else if (!res.destroyed) res.destroy();
    } finally {
      clearTimeout(timer); res.off('close', abort); controller.abort(); active--;
      lease?.release();
      const remaining = (accounts.get(account) || 1) - 1;
      if (remaining) accounts.set(account, remaining); else accounts.delete(account);
      logger.info(JSON.stringify({ timestamp: new Date().toISOString(), surface: 'books', event: 'pdf_request', bookId: record.id, outcome, latencyMs: Date.now() - started }));
    }
  });
}
