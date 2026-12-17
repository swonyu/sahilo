import { requireProviderAccess } from '../provider-policy.mjs';
// Opt-in reader for a user's separately authorized Komga library. Never configured from HTTP input.
// No credentials, pages, or read progress are stored here; Komga enforces that user's access.
// API contract verified against https://komga.org/docs/openapi/komga-api/ (1.30.0),
// https://raw.githubusercontent.com/gotson/komga/refs/heads/master/komga/docs/openapi.json.
import express from 'express';
import https from 'node:https';
import http from 'node:http';
import { lookup } from 'node:dns';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';

const ACCOUNT = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const PREFIX = '/manga/api/reader';
const PAGE_SIZE = 24;
const MAX_PAGE = 10000;
const SOURCE = { source: 'komga', name: 'My authorized library' };
const ERRORS = {
  reader_setup_required: [503, 'Connect your own authorized library before reading.'],
  reader_auth_required: [401, 'Sign in to read your library.'],
  reader_forbidden: [403, 'This library is not available to your account.'],
  reader_not_found: [404, 'That book, series, or page is not available.'],
  reader_invalid_request: [400, 'Check the reader request and try again.'],
  reader_invalid_body: [400, 'Send a valid JSON page and completion status.'],
  reader_origin_rejected: [403, 'Request origin rejected.'],
  reader_failed: [503, 'Your library is unavailable right now. Try again shortly.'],
  reader_chapter_unavailable: [503, 'This chapter is temporarily unavailable. Try again or choose another chapter.'],
  reader_save_uncertain: [503, 'This save could not be confirmed. The library may have saved it. Retry or reopen the reader to choose your saved place.'],
  reader_public_unavailable: [503, 'This public source could not be verified. Try again shortly.'],
  reader_busy: [503, 'Your library is busy. Try again shortly.'],
};

export class MangaReaderError extends Error {
  constructor(code = 'reader_failed') {
    super(Object.hasOwn(ERRORS, code) ? code : 'reader_failed');
    this.code = this.message;
  }
}
const fail = (code) => { throw new MangaReaderError(code); };
const account = (value) => {
  if (typeof value !== 'string' || !ACCOUNT.test(value)) fail('reader_auth_required');
  return value;
};
const id = (value) => {
  if (typeof value !== 'string' || !ID.test(value)) fail('reader_invalid_request');
  return value;
};
function pageNumber(value, fallback) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value === 'string' && /^[1-9]\d{0,4}$/.test(value)) value = Number(value);
  if (!Number.isInteger(value) || value < 1 || value > MAX_PAGE) fail('reader_invalid_request');
  return value;
}
function queryText(value = '') {
  if (typeof value !== 'string' || value.length > 100 || /[\u0000-\u001f\u007f]/.test(value))
    fail('reader_invalid_request');
  return value.trim();
}
const plain = (value, limit = 200) => typeof value === 'string'
  ? value.replace(/<[^>]*>/g, '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, limit)
  : '';

// Fail closed for non-public IPv4 space, including cloud metadata and special-purpose ranges.
// Production resolves IPv4 only; the address is pinned in the actual socket lookup to avoid
// DNS rebinding between validation and connection. No user-supplied URL reaches this transport.
function publicIPv4(address) {
  if (isIP(address) !== 4) return false;
  const [a, b, c] = address.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113));
}
function deploymentUrl(value, allowLocalhostHttp) {
  let url;
  try { url = new URL(value); } catch { throw new TypeError('Invalid Komga deployment URL.'); }
  const host = url.hostname;
  const localFixture = allowLocalhostHttp && url.protocol === 'http:' &&
    ['localhost', '127.0.0.1'].includes(host);
  if (typeof value !== 'string' || value.length > 2048 || /[\\\s]/.test(value) ||
      url.username || url.password || url.search || url.hash ||
      !/^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]*$/.test(url.pathname) ||
      (!localFixture && (url.protocol !== 'https:' ||
        (isIP(host) ? !publicIPv4(host) : !host.includes('.') ||
          /(^|\.)(localhost|local|internal|intranet|lan|home|corp|arpa|test|invalid)$/.test(host) || host.endsWith('.')))))
    throw new TypeError('Use a trusted HTTPS Komga deployment URL.');
  url.pathname = url.pathname.replace(/\/$/, '');
  return url;
}
function pinnedTransport(allowLocalhostHttp) {
  return (url, init) => new Promise((resolve, reject) => {
    const target = new URL(url);
    const localFixture = allowLocalhostHttp && target.protocol === 'http:' &&
      ['localhost', '127.0.0.1'].includes(target.hostname);
    if (!localFixture && (target.protocol !== 'https:' || target.username || target.password || target.hash || target.hostname.startsWith('[') ||
        (isIP(target.hostname) && !publicIPv4(target.hostname)))) return reject(new MangaReaderError());
    const transport = localFixture ? http : https;
    if (!localFixture) requireProviderAccess();
    const request = transport.request(target, {
      method: init.method,
      headers: Object.fromEntries(init.headers),
      signal: init.signal,
      agent: false,
      lookup(hostname, options, callback) {
        if (localFixture) {
          return callback(null, ...(options.all ? [[{ address: '127.0.0.1', family: 4 }]] : ['127.0.0.1', 4]));
        }
        lookup(hostname, { family: 4, all: true }, (error, addresses) => {
          if (error || !addresses?.length || addresses.some(({ address }) => !publicIPv4(address)))
            return callback(new Error('Library address unavailable.'));
          const chosen = addresses[0];
          callback(null, ...(options.all ? [[chosen]] : [chosen.address, 4]));
        });
      },
    }, (incoming) => {
      try {
        // This callback runs after the Promise executor; conversion failures must
        // reject the request rather than escape as uncaught process exceptions.
        if (!Number.isInteger(incoming.statusCode) || incoming.statusCode < 200 || incoming.statusCode > 599)
          throw new MangaReaderError();
        const headers = new Headers();
        // Never retain/forward upstream Set-Cookie or arbitrary response headers.
        for (const name of ['content-type', 'content-length', 'retry-after', 'x-ratelimit-retry-after', 'x-cache']) {
          if (typeof incoming.headers[name] === 'string') headers.set(name, incoming.headers[name]);
        }
        const empty = [204, 205, 304].includes(incoming.statusCode);
        if (empty) incoming.resume();
        resolve(new Response(empty ? null : Readable.toWeb(incoming), {
          status: incoming.statusCode, headers,
        }));
      } catch {
        incoming.destroy();
        reject(new MangaReaderError());
      }
    });
    request.on('error', reject);
    request.end(init.body);
  });
}
export { pinnedTransport as createPinnedReaderTransport, limitedBytes as readReaderResponseBytes, raster as isReaderRaster };
async function limitedBytes(response, maximum, signal) {
  const length = response.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maximum)) {
    void response.body?.cancel().catch(() => {});
    fail();
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      if (signal.aborted) fail();
      const { done, value } = await reader.read();
      if (signal.aborted) fail();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) fail();
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, size);
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
    reader.releaseLock();
  }
}
function raster(bytes, type) {
  if (type === 'image/png') return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (type === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (type === 'image/gif') return ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'));
  if (type === 'image/webp') return bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
  return false;
}
function bookDto(book, expectedId) {
  if (!book || typeof book.id !== 'string' || !ID.test(book.id) || (expectedId && book.id !== expectedId)) fail();
  if (book.deleted) fail('reader_not_found');
  const count = book.media?.pagesCount;
  if (book.media?.status !== 'READY' || !Number.isInteger(count) || count < 1 || count > MAX_PAGE)
    fail('reader_failed');
  const saved = book.readProgress?.page;
  return {
    id: book.id,
    seriesId: typeof book.seriesId === 'string' && ID.test(book.seriesId) ? book.seriesId : null,
    title: plain(book.metadata?.title) || plain(book.name) || 'Untitled book',
    number: plain(book.metadata?.number, 32) || (Number.isFinite(book.number) ? String(book.number) : null),
    pageCount: count,
    page: Number.isInteger(saved) ? Math.min(count, Math.max(1, saved)) : 1,
    completed: book.readProgress?.completed === true,
  };
}
function collectionDto(value, page, normalize) {
  if (!value || !Array.isArray(value.content) || value.content.length > PAGE_SIZE ||
      value.number !== page - 1 || typeof value.last !== 'boolean') fail();
  return { items: value.content.map(normalize).filter(Boolean), page, hasNextPage: !value.last };
}
export function readerProgressDto(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !['page', 'completed', 'position'].includes(key)) ||
      !Object.hasOwn(value, 'page') || !Object.hasOwn(value, 'completed') ||
      typeof value.completed !== 'boolean' || !Number.isInteger(value.page)) fail('reader_invalid_body');
  let position;
  if (Object.hasOwn(value, 'position')) {
    const input = value.position;
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).length !== 4 || Object.keys(input).some(key => !['offset', 'mode', 'direction', 'fit'].includes(key)) ||
        typeof input.offset !== 'number' || !Number.isFinite(input.offset) || input.offset < 0 || input.offset > 1 ||
        !['paged', 'webtoon'].includes(input.mode) || !['ltr', 'rtl'].includes(input.direction) || !['width', 'page'].includes(input.fit))
      fail('reader_invalid_body');
    position = { offset: input.offset, mode: input.mode, direction: input.direction, fit: input.fit };
  }
  return { page: pageNumber(value.page), completed: value.completed, ...(position ? { position } : {}) };
}

/**
 * Disabled unless explicitly injected by the deployment owner. authorizationFor(accountId)
 * must return that stable account's own Komga { 'X-API-Key': key } or { Authorization: 'Basic ...' },
 * or null when unconfigured. Never return shared administrator credentials or key by username.
 * Creating/granting persistent credentials and connecting a real library is separate approved work.
 * Custom fetchImpl is a trusted test seam; production uses a DNS-pinned public HTTPS transport.
 */
export function createKomgaReader({
  baseUrl, authorizationFor, fetchImpl, timeoutMs = 10000,
  maxJsonBytes = 1024 * 1024, maxImageBytes = 8 * 1024 * 1024,
  maxInFlight = 4, allowLocalhostHttp = false,
} = {}) {
  const base = deploymentUrl(baseUrl, allowLocalhostHttp);
  if (typeof authorizationFor !== 'function') throw new TypeError('Per-account authorization is required.');
  for (const [value, maximum] of [[timeoutMs, 60000], [maxJsonBytes, 2 * 1024 * 1024],
    [maxImageBytes, 16 * 1024 * 1024], [maxInFlight, 8]]) {
    if (!Number.isInteger(value) || value < 1 || value > maximum) throw new TypeError('Invalid reader limit.');
  }
  const fetcher = fetchImpl || pinnedTransport(allowLocalhostHttp);
  if (typeof fetcher !== 'function') throw new TypeError('Invalid reader transport.');
  let inFlight = 0;

  async function request(who, pathname, { method = 'GET', query, body, image = false, empty = false } = {}) {
    account(who);
    if (inFlight >= maxInFlight) fail('reader_busy');
    inFlight++;
    const controller = new AbortController();
    let timer;
    let response;
    try {
      return await Promise.race([
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new MangaReaderError());
          }, timeoutMs);
        }),
        (async () => {
          const authorization = await authorizationFor(who);
          if (controller.signal.aborted) fail();
          if (!authorization) fail('reader_setup_required');
          const headers = new Headers(authorization);
          const keys = [...headers.keys()];
          if (keys.length !== 1 || !['authorization', 'x-api-key'].includes(keys[0])) fail();
          const credential = headers.get(keys[0]);
          if (!credential || credential.length > 4096 || /[^\x20-\x7e]/.test(credential) ||
              (keys[0] === 'authorization' && !/^Basic [A-Za-z0-9+/]+=*$/.test(credential))) fail();
          headers.set('accept', image ? 'image/jpeg, image/png, image/webp, image/gif' : 'application/json');
          if (body !== undefined) headers.set('content-type', 'application/json');
          const url = new URL(base.href);
          url.pathname = base.pathname.replace(/\/$/, '') + pathname;
          if (query) for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
          response = await fetcher(url.href, {
            method, headers, body: body === undefined ? undefined : JSON.stringify(body),
            signal: controller.signal, redirect: 'manual', credentials: 'omit', cache: 'no-store',
          });
          if (controller.signal.aborted) {
            void response.body?.cancel().catch(() => {});
            fail();
          }
          if (response.redirected || (response.status >= 300 && response.status < 400)) fail();
          if (response.status === 401 || response.status === 403) fail('reader_forbidden');
          if (response.status === 404) fail('reader_not_found');
          if (response.status === 429) fail('reader_busy');
          if (!response.ok) fail();
          if (empty) {
            if (response.status !== 204) fail();
            return null;
          }
          const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
          if (!image && type !== 'application/json') fail();
          if (image && !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(type)) fail();
          const bytes = await limitedBytes(response, image ? maxImageBytes : maxJsonBytes, controller.signal);
          if (image) {
            if (!raster(bytes, type)) fail();
            return { bytes, contentType: type };
          }
          return JSON.parse(bytes.toString('utf8'));
        })(),
      ]);
    } catch (error) {
      if (error instanceof MangaReaderError) throw error;
      throw new MangaReaderError();
    } finally {
      clearTimeout(timer);
      controller.abort();
      if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
      inFlight--;
    }
  }

  const book = async (who, bookId) => {
    account(who); id(bookId);
    return bookDto(await request(who, `/api/v1/books/${encodeURIComponent(bookId)}`), bookId);
  };
  return {
    // Trusted source namespace only; never returned by status or HTTP DTOs.
    progressScope: `komga:${createHash('sha256').update(base.href).digest('hex')}`,
    async status(who) {
      account(who);
      try {
        const result = await request(who, '/api/v1/series/list', {
          method: 'POST', query: { page: 0, size: 1 }, body: {},
        });
        if (!Array.isArray(result?.content) || result.content.length > 1) fail();
        return { ...SOURCE, available: true };
      } catch (error) {
        if (error.code === 'reader_setup_required') return { ...SOURCE, available: false, code: error.code };
        throw error;
      }
    },
    async series(who, { q = '', page = 1 } = {}) {
      account(who); q = queryText(q); page = pageNumber(page);
      const result = await request(who, '/api/v1/series/list', {
        method: 'POST', query: { page: page - 1, size: PAGE_SIZE, sort: 'metadata.titleSort,asc' },
        body: { ...(q ? { fullTextSearch: q } : {}) },
      });
      return collectionDto(result, page, (series) => {
        if (!series || typeof series.id !== 'string' || !ID.test(series.id)) fail();
        if (series.deleted) return null;
        return { id: series.id, title: plain(series.metadata?.title) || plain(series.name) || 'Untitled series',
          description: plain(series.metadata?.summary, 2000) };
      });
    },
    async books(who, seriesId, { page = 1 } = {}) {
      account(who); id(seriesId); page = pageNumber(page);
      const result = await request(who, '/api/v1/books/list', {
        method: 'POST', query: { page: page - 1, size: PAGE_SIZE, sort: 'metadata.numberSort,asc' },
        body: { condition: { seriesId: { operator: 'is', value: seriesId } } },
      });
      return collectionDto(result, page, (entry) => {
        if (entry?.seriesId !== seriesId) fail();
        if (entry.deleted || entry.media?.status !== 'READY' || entry.media?.pagesCount === 0) return null;
        return bookDto(entry);
      });
    },
    book,
    async neighbors(who, bookId) {
      const current = await book(who, bookId);
      const result = { previous: null, next: null };
      for (const direction of ['previous', 'next']) {
        try {
          const raw = await request(who, `/api/v1/books/${encodeURIComponent(bookId)}/${direction}`);
          if (!raw) continue;
          const sibling = bookDto(raw);
          if (sibling.id === current.id || !current.seriesId || sibling.seriesId !== current.seriesId) fail();
          result[direction] = sibling;
        } catch (error) { if (error.code !== 'reader_not_found') throw error; }
      }
      return result;
    },
    async page(who, bookId, number) {
      account(who); id(bookId); number = pageNumber(number);
      const details = await book(who, bookId);
      if (number > details.pageCount) fail('reader_not_found');
      return request(who, `/api/v1/books/${encodeURIComponent(bookId)}/pages/${number}`, {
        image: true, query: { zero_based: false, convert: 'jpeg' },
      });
    },
    async progress(who, bookId, value) {
      account(who); id(bookId);
      const { page, completed } = readerProgressDto(value);
      const progress = { page, completed };
      const details = await book(who, bookId);
      if (progress.page > details.pageCount) fail('reader_invalid_request');
      await request(who, `/api/v1/books/${encodeURIComponent(bookId)}/read-progress`, {
        method: 'PATCH', body: progress, empty: true,
      });
      return book(who, bookId);
    },
  };
}

// Mount only after /manga's authenticated middleware. Identity is checked again here so that
// accidental separate mounting never exposes a configured reader. No default adapter exists.
export function mountMangaReader(app, { reader, originCheck } = {}) {
  const router = express.Router();
  let activeDownloads = 0;
  const errorResponse = (res, error) => {
    const code = error instanceof MangaReaderError ? error.code : 'reader_failed';
    const [status, message] = ERRORS[code] || ERRORS.reader_failed;
    return res.status(status).json({ code, error: message });
  };
  const run = (fn) => async (req, res) => {
    try { await fn(req, res); } catch (error) { errorResponse(res, error); }
  };
  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; sandbox" });
    try { account(req.auth?.accountId); } catch (error) { return errorResponse(res, error); }
    if (['cross-site', 'same-site'].includes(req.get('sec-fetch-site'))) {
      return errorResponse(res, new MangaReaderError('reader_origin_rejected'));
    }
    next();
  });
  const configured = () => { if (!reader) fail('reader_setup_required'); return reader; };
  const source = value => {
    if (value !== undefined && !['taddy-sss', 'private', 'mangadex-en', 'mangadex-ar'].includes(value)) fail('reader_invalid_request');
    return value;
  };
  router.get('/status', run(async (req, res) => {
    res.json(reader ? await reader.status(req.auth.accountId, source(req.query.source)) : { ...SOURCE, available: false, code: 'reader_setup_required' });
  }));
  router.get('/series', run(async (req, res) => {
    const q = queryText(req.query.q);
    const page = pageNumber(req.query.page, 1);
    const selected = source(req.query.source);
    res.json(await configured().series(req.auth.accountId, { q, page, ...(selected ? { source: selected } : {}) }));
  }));
  router.get('/continue', run(async (req, res) => {
    const adapter = configured();
    res.json(typeof adapter.continue === 'function' ? await adapter.continue(req.auth.accountId) : { items: [] });
  }));
  router.get('/series/:id/resume', run(async (req, res) => {
    id(req.params.id);
    const adapter = configured();
    if (typeof adapter.resume === 'function') return res.json(await adapter.resume(req.auth.accountId, req.params.id));
    const result = await adapter.books(req.auth.accountId, req.params.id, { page: 1 });
    const book = result.items.find(book => book.page > 1 || book.completed === true) || result.items[0] || null;
    if (book && book.seriesId !== req.params.id) fail('reader_not_found');
    res.json({ book });
  }));
  router.get('/series/:id/books', run(async (req, res) => {
    id(req.params.id);
    const page = pageNumber(req.query.page, 1);
    res.json(await configured().books(req.auth.accountId, req.params.id, { page }));
  }));
  router.get('/books/:id', run(async (req, res) => {
    id(req.params.id);
    res.json(await configured().book(req.auth.accountId, req.params.id));
  }));
  router.get('/books/:id/neighbors', run(async (req, res) => {
    id(req.params.id);
    res.json(await configured().neighbors(req.auth.accountId, req.params.id));
  }));
  router.get('/books/:id/download', run(async (req, res) => {
    id(req.params.id);
    const adapter = configured();
    if (req.aborted || res.destroyed || res.writableEnded) return;
    if (activeDownloads >= 2) fail('reader_busy');
    activeDownloads++;
    let released = false, workFinished = false, responseFinished = false;
    // A disconnected client does not cancel adapter I/O or archive preparation.
    // Keep its slot until that work settles, and keep completed work's slot until
    // response delivery also finishes. Neither event alone bounds both resources.
    const release = () => {
      if (!released && workFinished && responseFinished) {
        released = true;
        activeDownloads--;
        res.off('finish', finishResponse); res.off('close', finishResponse);
      }
    };
    const finishResponse = () => { responseFinished = true; release(); };
    res.once('finish', finishResponse); res.once('close', finishResponse);
    try {
      if (typeof adapter.download !== 'function') fail('reader_not_found');
      const result = await adapter.download(req.auth.accountId, req.params.id);
      if (req.aborted || res.destroyed || res.writableEnded) return;
      if (!Buffer.isBuffer(result?.bytes) || result.bytes.length > 32 * 1024 * 1024 || result.bytes.subarray(0, 4).toString('hex') !== '504b0304' || !/^[A-Za-z0-9_-]+\.cbz$/.test(result.filename || '')) fail();
      res.set({ 'Content-Type': 'application/vnd.comicbook+zip', 'Content-Disposition': `attachment; filename="${result.filename}"` }).send(result.bytes);
    } finally {
      workFinished = true;
      release();
    }
  }));
  router.get('/books/:id/page-source/:page', run(async (req, res) => {
    id(req.params.id);
    const page = pageNumber(req.params.page);
    const adapter = configured();
    if (typeof adapter.pageSource !== 'function') fail('reader_not_found');
    res.json(await adapter.pageSource(req.auth.accountId, req.params.id, page));
  }));
  router.get('/books/:id/pages/:page', run(async (req, res) => {
    id(req.params.id);
    const page = pageNumber(req.params.page);
    const result = await configured().page(req.auth.accountId, req.params.id, page);
    // Even trusted adapters must return bounded raster bytes, never URLs or upstream HTML.
    if (!Buffer.isBuffer(result?.bytes) || result.bytes.length > 16 * 1024 * 1024 ||
        !raster(result.bytes, result.contentType)) fail();
    res.set('Content-Type', result.contentType).send(result.bytes);
  }));
  router.post('/books/:id/progress', (req, res, next) => {
    if (typeof originCheck !== 'function') return errorResponse(res, new MangaReaderError('reader_origin_rejected'));
    originCheck(req, res, next);
  }, (req, res, next) => {
    if (!req.is('application/json') || req.get('content-encoding'))
      return errorResponse(res, new MangaReaderError('reader_invalid_body'));
    next();
  }, express.json({ limit: '1kb', strict: true, inflate: false }), run(async (req, res) => {
    id(req.params.id);
    const value = readerProgressDto(req.body);
    res.json(await configured().progress(req.auth.accountId, req.params.id, value));
  }));
  // JSON parser errors are intentionally not reflected (the body may contain secrets).
  router.use((error, _req, res, _next) => {
    if (error?.type?.startsWith('entity.') || error?.type === 'encoding.unsupported' || error?.type === 'charset.unsupported')
      return errorResponse(res, new MangaReaderError('reader_invalid_body'));
    return errorResponse(res, error);
  });
  app.use(PREFIX, router);
}
