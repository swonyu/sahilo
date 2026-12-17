// Only manifest-selected repository files can reach this transport. No request URL is accepted.
import { allowedPublisherArchivePdfUrl, bookPdfByteLimit, DEFAULT_PDF_BYTES, isReviewedPublisherPdf, requiresReviewedPublisherPdf, isPdfReadingRestricted } from './books-publisher-links.mjs';
export function allowedOpenAccessPdfUrl(value) {
  try {
    const url = new URL(value);
    // Public repository redirects may append a session path suffix. It is unnecessary for
    // open-access files and is never retained, forwarded or logged by this gateway.
    url.pathname = url.pathname.replace(/;jsessionid=[A-Za-z0-9.-]+$/i, '');
    const sequence = !url.search || /^\?sequence=[1-9]\d{0,3}$/.test(url.search);
    return url.protocol === 'https:' && ['library.oapen.org', 'directory.doabooks.org'].includes(url.hostname) &&
      !url.username && !url.password && !url.port && sequence && !url.hash &&
      /^\/bitstream\/[A-Za-z0-9%_.\/-]+\.pdf$/i.test(url.pathname) && !/%(?:2f|5c|00)/i.test(url.pathname) ? url : null;
  } catch { return null; }
}

const validType = headers => /^application\/pdf(?:\s*;|$)/i.test(headers['content-type'] || '') && !headers['content-encoding'];
// One full request avoids a probe followed by a burst of upstream PDF.js ranges.
// The caller streams this public, licensed content to a bounded disk cache.
export async function openAccessFullPdf(book, { transport, signal, checkHost = () => {}, maximum = bookPdfByteLimit(book) } = {}) {
  if (isPdfReadingRestricted(book)) throw new Error('book_rights_unconfirmed');
  if (!Number.isSafeInteger(maximum) || maximum < 5) throw new Error('invalid_manifest');
  maximum = Math.min(maximum, bookPdfByteLimit(book));
  if (requiresReviewedPublisherPdf(book) && !isReviewedPublisherPdf(book)) throw new Error('invalid_manifest');
  const archive = Boolean(book.pdfSource || book.pdfArchive || book.pdfDeliverySource);
  const validateUrl = archive ? allowedPublisherArchivePdfUrl : allowedOpenAccessPdfUrl;
  let url = validateUrl(book.pdfUrl);
  if (!url || (book.providerId !== 'doab' && !(book.providerId === 'obp' && archive))) throw new Error('invalid_manifest');
  if (archive && (!/^[a-f0-9]{64}$/.test(book.pdfSha256 || '') || !Number.isSafeInteger(book.pdfBytes) ||
      book.pdfBytes < 5 || book.pdfBytes > maximum)) throw new Error('invalid_manifest');
  for (let redirects = 0; redirects <= 2; redirects++) {
    checkHost(url.hostname);
    const response = await transport(url, { signal, range: null });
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
      if (!url || redirects === 2 || (archive && url.href !== book.pdfUrl)) throw new Error('redirect_rejected');
      continue;
    }
    const bytes = Number(response.headers['content-length']);
    // Zenodo's exact publisher-deposited PDF may use octet-stream. The cache
    // also checks the whole stream against the pinned publisher SHA-256.
    const typeOk = validType(response.headers) || (archive && !response.headers['content-encoding'] &&
      /^application\/octet-stream(?:\s*;|$)/i.test(response.headers['content-type'] || ''));
    if (response.statusCode !== 200 || !typeOk ||
        !Number.isSafeInteger(bytes) || bytes < 5 || bytes > maximum || (archive && bytes !== book.pdfBytes)) {
      response.destroy(); throw new Error('provider_response_rejected');
    }
    return { stream: response, bytes };
  }
  throw new Error('redirect_rejected');
}
export function openAccessRetryError(headers) {
  const retry = headers['retry-after'];
  const wait = /^\d+$/.test(retry || '') ? Number(retry) * 1000 : Date.parse(retry || '') - Date.now();
  const error = new Error('provider_busy');
  // A malformed distant date must not disable the whole collection indefinitely.
  // There is no automatic retry; a new reader action is required after this window.
  error.retryAfterMs = Math.min(24 * 60 * 60_000, Math.max(60_000, Number.isFinite(wait) ? wait : 60_000));
  return error;
}
export function openAccessRestrictionError(host) {
  // Stop repeated requests across titles on a gated host. No challenge solving,
  // credential forwarding or automatic retry is performed by the reader.
  return Object.assign(new Error('provider_restricted'), { upstreamHost: host, retryAfterMs: 5 * 60_000 });
}
export async function probeOpenAccessPdf(book, { transport, signal, maximum = DEFAULT_PDF_BYTES } = {}) {
  if (isPdfReadingRestricted(book)) throw new Error('book_rights_unconfirmed');
  if (!Number.isSafeInteger(maximum) || maximum < 5) throw new Error('invalid_manifest');
  maximum = Math.min(maximum, DEFAULT_PDF_BYTES);
  let url = allowedOpenAccessPdfUrl(book.pdfUrl);
  if (!url) throw new Error('invalid_manifest');
  for (let redirects = 0; redirects <= 2; redirects++) {
    const response = await transport(url, { signal, range: { header: 'bytes=0-4', start: 0, end: 4 } });
    if ([429, 503].includes(response.statusCode)) {
      response.destroy();
      throw openAccessRetryError(response.headers);
    }
    if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
      response.destroy();
      url = allowedOpenAccessPdfUrl(new URL(response.headers.location || '', url).href);
      if (!url || redirects === 2) throw new Error('redirect_rejected');
      continue;
    }
    const range = /^bytes 0-4\/(\d+)$/.exec(response.headers['content-range'] || '');
    const total = response.statusCode === 206 && range ? Number(range[1]) : response.statusCode === 200 ? Number(response.headers['content-length']) : 0;
    if (!validType(response.headers) || !Number.isSafeInteger(total) || total < 5 || total > maximum ||
        (response.statusCode === 206 && Number(response.headers['content-length']) !== 5)) {
      response.destroy(); throw new Error('provider_response_rejected');
    }
    let prefix = Buffer.alloc(0);
    try {
      for await (const chunk of response) {
        prefix = Buffer.concat([prefix, chunk.subarray(0, 5 - prefix.length)]);
        if (prefix.length === 5) break;
      }
    } finally { response.destroy(); }
    if (prefix.toString('ascii') !== '%PDF-') throw new Error('pdf_signature_rejected');
    return { ...book, pdfUrl: url.href, pdfBytes: total };
  }
  throw new Error('redirect_rejected');
}

export function createOpenAccessResolver({ transport, now = Date.now } = {}) {
  const cache = new Map(), failed = new Map();
  let active = false, nextProbeAt = 0;
  // The caller bounds active requests and account concurrency, including probes.
  return async (book, signal) => {
    const cached = cache.get(book.id);
    if (cached && cached.expires > now() && cached.original === book.pdfUrl) return cached.book;
    if (active || nextProbeAt > now() || (failed.get(book.id) || 0) > now()) {
      const error = new Error('provider_busy');
      error.retryAfterMs = Math.max(1000, nextProbeAt - now(), (failed.get(book.id) || 0) - now());
      throw error;
    }
    active = true; nextProbeAt = now() + 1000;
    try {
      const checked = await probeOpenAccessPdf(book, { transport, signal });
      cache.delete(book.id); cache.set(book.id, { original: book.pdfUrl, book: checked, expires: now() + 60 * 60_000 });
      if (cache.size > 64) cache.delete(cache.keys().next().value);
      return checked;
    } catch (error) {
      if (!signal?.aborted) {
        failed.set(book.id, now() + (error.retryAfterMs || 60_000));
        if (failed.size > 64) failed.delete(failed.keys().next().value);
        if (error.retryAfterMs) nextProbeAt = Math.max(nextProbeAt, now() + error.retryAfterMs);
      }
      throw error;
    } finally { active = false; }
  };
}
