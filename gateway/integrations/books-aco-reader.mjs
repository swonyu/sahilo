import { requireProviderAccess } from '../provider-policy.mjs';
import { createHash } from 'node:crypto';
import { lookup } from 'node:dns';
import https from 'node:https';
import { isIP } from 'node:net';
import { addAbortSignal } from 'node:stream';

const HOST = 'sites.dlib.nyu.edu';
const BASE = `https://${HOST}/viewer`;
const BOOK_PATH = `${BASE}/api/presentation/books/`;
const CONTEXT = 'http://iiif.io/api/presentation/3/context.json';
const COLLECTION = 'Arabic Collections Online';
const PROVIDER = 'NYU Digital Library Technology Services';
const RIGHTS_ASSESSMENT = 'NYU believes the materials displayed on this site are all in the public domain. However, if you believe that you are the copyright owner of any material displayed here, please see our takedown policy:';
const TAKEDOWN_PATH = 'dlib.nyu.edu/aco/takedownpolicy/';
const PUBLIC_DOMAIN_MARKS = new Set([
  'http://creativecommons.org/publicdomain/mark/1.0/',
  'https://creativecommons.org/publicdomain/mark/1.0/',
  'http://creativecommons.org/publicdomain/zero/1.0/',
  'https://creativecommons.org/publicdomain/zero/1.0/',
]);
const BOOK_ID = /^aco-([A-Za-z0-9]+_aco\d{6})$/;
const PAGE_NUMBER = /^[1-9]\d*$/;
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const MAX_NORMALIZED_BYTES = 768 * 1024;
const MAX_PAGES = 4000;
const MAX_WAITERS = 16;
const MAX_ACCOUNTS = 512;
const ACCOUNT_BUDGET = 12;
const ACCOUNT_WINDOW = 60_000;
const CACHE_TTL = 5 * 60_000;

class ReaderError extends Error {
  constructor(status, code, retryAfterMs) {
    super(code);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

const invalidManifest = () => new ReaderError(502, 'aco_invalid_manifest');
const notFound = () => new ReaderError(404, 'aco_not_found');
const accountRequired = () => new ReaderError(403, 'account_required');
const aborted = () => new ReaderError(499, 'aco_cancelled');

function isPublicIPv4(address) {
  if (isIP(address) !== 4) return false;
  const [a, b, c] = address.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113));
}

// Pin one vetted address in the socket lookup itself, with TLS still using the NYU hostname.
export function lookupAcoAddress(hostname, options, callback, resolveHost = lookup) {
  const rejected = () => callback(new Error('aco_provider_address_rejected'));
  if (hostname !== HOST) return rejected();
  resolveHost(hostname, { all: true, family: 4 }, (error, addresses) => {
    if (error || !addresses?.length || addresses.some(entry => !isPublicIPv4(entry.address))) return rejected();
    const { address } = addresses[0];
    if (options.all) return callback(null, [{ address, family: 4 }]);
    callback(null, address, 4);
  });
}

function requestManifest(url, { signal }) {
  return new Promise((resolve, reject) => {
    requireProviderAccess();
    const request = https.get(url, {
      signal,
      agent: false,
      lookup: lookupAcoAddress,
      headers: {
        'User-Agent': 'SahiloBooks/1.0',
        Accept: 'application/ld+json, application/json',
        'Accept-Encoding': 'identity',
      },
    }, resolve);
    request.once('error', reject);
  });
}

function plain(value, max = 240) {
  if (typeof value !== 'string') return '';
  return value.slice(0, max * 4).replace(/<[^<>]*>/g, '').replace(/[<>]/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, max);
}

function values(map, language) {
  return Array.isArray(map?.[language]) ? map[language] : [];
}

function labels(map, preferred = ['ar', 'en', 'none', 'und'], max = 240) {
  for (const language of preferred) {
    const clean = values(map, language).slice(0, 12).map(value => plain(value, max)).filter(Boolean);
    if (clean.length) return clean;
  }
  return [];
}

function metadata(manifest, label) {
  if (!Array.isArray(manifest?.metadata)) return undefined;
  return manifest.metadata.find(entry => values(entry?.label, 'en').includes(label))?.value;
}

function pageNumber(value, prefix) {
  return typeof value === 'string' && value.startsWith(prefix) && PAGE_NUMBER.test(value.slice(prefix.length));
}

function normalizePage(canvas, editionPath, imagePath) {
  const { id, width, height } = canvas ?? {};
  const validSize = value => Number.isInteger(value) && value > 0 && value <= 50_000;
  const unknownSize = width === 0 && height === 0;
  const [label] = labels(canvas?.label, undefined, 120);
  if (canvas?.type !== 'Canvas' || !pageNumber(id, `${editionPath}/canvas/`) ||
      !(unknownSize || validSize(width) && validSize(height)) || !label) throw invalidManifest();

  const annotationPage = Array.isArray(canvas.items) && canvas.items.length === 1 && canvas.items[0];
  const painting = Array.isArray(annotationPage?.items) && annotationPage.items.length === 1 && annotationPage.items[0];
  const body = painting?.body;
  const service = Array.isArray(body?.service) && body.service.length === 1 && body.service[0];
  if (annotationPage?.type !== 'AnnotationPage' || painting?.type !== 'Annotation' || painting.motivation !== 'painting' ||
      painting.target !== id || body?.type !== 'Image' || body.format !== 'image/jpeg' ||
      service?.type !== 'ImageService2' || body.id !== service.id || !pageNumber(service.id, imagePath)) throw invalidManifest();
  // NYU's UAE archive manifests use paired literal zeros for unknown geometry.
  // Retain that source fact; the actual JPEG determines layout after loading.
  if (unknownSize && (body.width !== 0 || body.height !== 0)) throw invalidManifest();

  return Object.freeze({ url: `${service.id}/full/!1600,1600/0/default.jpg`, width, height, label });
}

function normalizeManifest(manifest, id, identifier, sourceUrl) {
  const editionPath = BOOK_PATH + identifier;
  const rightsNote = labels(manifest?.requiredStatement?.value, ['en'], 600)[0];
  const hasRights = values(manifest?.requiredStatement?.label, 'en').includes('Rights') &&
    [`http://${TAKEDOWN_PATH}`, `https://${TAKEDOWN_PATH}`].some(url => rightsNote === `${RIGHTS_ASSESSMENT} ${url}`) &&
    (manifest.rights == null || PUBLIC_DOMAIN_MARKS.has(manifest.rights));
  const partner = identifier.split('_')[0];
  const belongsToAco = Array.isArray(manifest?.partOf) && manifest.partOf.some(collection =>
    collection?.type === 'Collection' && values(collection.label, 'en').includes(COLLECTION) &&
    collection.id === `${BASE}/api/presentation/collections/aco:${partner}/manifest.json`);
  const provider = Array.isArray(manifest?.provider) && manifest.provider.some(agent =>
    agent?.type === 'Agent' && agent.id === 'https://wp.nyu.edu/library-dlts/' && values(agent.label, 'en').includes(PROVIDER));
  const [title] = labels(manifest?.label);
  const [language] = labels(metadata(manifest, 'Language'), ['en', 'ar', 'none', 'und'], 48);
  const direction = { 'right-to-left': 'rtl', 'left-to-right': 'ltr' }[manifest?.viewingDirection];
  if (manifest?.type !== 'Manifest' || manifest.id !== `${editionPath}/manifest.json` ||
      ![CONTEXT, CONTEXT.replace('http:', 'https:')].includes(manifest['@context']) ||
      !hasRights || !belongsToAco || !provider || !title || !language || !['rtl', 'ltr'].includes(direction) ||
      !Array.isArray(manifest.items) || !manifest.items.length || manifest.items.length > MAX_PAGES) throw invalidManifest();

  const imagePath = `${BASE}/api/image/books/${identifier}/`;
  const pages = Object.freeze(manifest.items.map(canvas => normalizePage(canvas, editionPath, imagePath)));
  if (new Set(pages.map(page => page.url)).size !== pages.length ||
      new Set(manifest.items.map(canvas => canvas.id)).size !== pages.length) throw invalidManifest();

  const authors = Object.freeze(labels(metadata(manifest, 'Author/Contributor')));
  const identities = pages.map(({ url, width, height }) => [url, width, height]);
  const editionVersion = createHash('sha256').update(JSON.stringify([id, sourceUrl, direction, identities])).digest('hex');
  const result = Object.freeze({
    id, editionVersion, title, authors, language, pageCount: pages.length, direction, pages,
    rightsNote, sourceUrl, downloadUrl: null,
  });
  if (Buffer.byteLength(JSON.stringify(result)) > MAX_NORMALIZED_BYTES) throw invalidManifest();
  return result;
}

function retryDelay(value, stamp) {
  const delay = /^\d+$/.test(value ?? '') ? Number(value) * 1000 : Date.parse(value) - stamp;
  return Math.min(24 * 60 * 60_000, Math.max(1000, Number.isFinite(delay) ? delay : 60_000));
}

async function readManifest(response, signal) {
  const length = response.headers['content-length'];
  const expected = length === undefined ? null : Number(length);
  if (response.statusCode !== 200 ||
      !/^application\/(?:ld\+)?json(?:\s*;|$)/i.test(response.headers['content-type'] ?? '') ||
      response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity' ||
      expected !== null && (!/^\d+$/.test(length) || expected < 2 || expected > MAX_SOURCE_BYTES)) throw invalidManifest();

  const chunks = [];
  let bytes = 0;
  for await (const chunk of addAbortSignal(signal, response)) {
    bytes += chunk.length;
    if (bytes > MAX_SOURCE_BYTES || (expected !== null && bytes > expected)) throw invalidManifest();
    chunks.push(chunk);
  }
  if (expected !== null && bytes !== expected) throw invalidManifest();
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes)));
  } catch {
    throw invalidManifest();
  }
}

function waitFor(promise, signal, cancel = aborted) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const clear = () => signal.removeEventListener('abort', onAbort);
    const onAbort = () => { clear(); reject(cancel()); };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    promise.then(value => { clear(); resolve(value); }, error => { clear(); reject(error); });
  });
}

export function createAcoReader({ getBook, transport = requestManifest, now = Date.now }) {
  const cache = new Map();
  const accounts = new Map();
  let flight;
  let nextRequestAt = 0;
  let cooldownUntil = 0;

  function chargeAccount(accountId, stamp) {
    for (const [key, budget] of accounts) if (budget.until <= stamp) accounts.delete(key);
    let budget = accounts.get(accountId);
    if (!budget) {
      if (accounts.size >= MAX_ACCOUNTS) throw new ReaderError(429, 'aco_busy', ACCOUNT_WINDOW);
      budget = { until: stamp + ACCOUNT_WINDOW, count: 0 };
      accounts.set(accountId, budget);
    }
    if (budget.count >= ACCOUNT_BUDGET) throw new ReaderError(429, 'aco_account_limit', budget.until - stamp);
    budget.count++;
  }

  async function fetchEdition(id, identifier, sourceUrl, signal) {
    const url = new URL(`${BOOK_PATH}${identifier}/manifest.json`);
    let response;
    try {
      // Dispose a late response even if an injected transport resolves after cancellation.
      const pending = Promise.resolve(transport(url, { signal })).then(result => {
        response = result;
        if (signal.aborted) result.destroy();
      });
      await waitFor(pending, signal, () => signal.reason);
      signal.throwIfAborted();
      if (response.statusCode === 429 || response.statusCode === 503) {
        const stamp = now();
        const delay = retryDelay(response.headers['retry-after'], stamp);
        cooldownUntil = stamp + delay;
        throw new ReaderError(503, 'aco_provider_busy', delay);
      }
      const manifest = await readManifest(response, signal);
      return normalizeManifest(manifest, id, identifier, sourceUrl);
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error instanceof ReaderError) throw error;
      throw new ReaderError(502, 'aco_provider_unavailable');
    } finally {
      response?.destroy();
    }
  }

  async function getManifest(id, { accountId, signal } = {}) {
    if (typeof accountId !== 'string' || !accountId || accountId.length > 256) throw accountRequired();
    const match = typeof id === 'string' && id.length <= 96 && BOOK_ID.exec(id);
    if (!match) throw notFound();
    const [, identifier] = match;
    const sourceUrl = `${BASE}/books/${identifier}/1`;
    const book = await getBook(id);
    if (book?.id !== id || book.sourceUrl !== sourceUrl) throw notFound();
    if (signal?.aborted) throw aborted();

    const stamp = now();
    chargeAccount(accountId, stamp);
    const cached = cache.get(id);
    if (cached && cached.expires > stamp) {
      cache.delete(id);
      cache.set(id, cached);
      return cached.manifest;
    }
    cache.delete(id);
    if (cooldownUntil > stamp) throw new ReaderError(503, 'aco_provider_busy', cooldownUntil - stamp);
    if (flight && (flight.id !== id || flight.waiters >= MAX_WAITERS || flight.controller.signal.aborted)) {
      throw new ReaderError(429, 'aco_busy', Math.max(1000, nextRequestAt - stamp));
    }

    if (!flight) {
      if (nextRequestAt > stamp) throw new ReaderError(429, 'aco_busy', nextRequestAt - stamp);
      nextRequestAt = stamp + 1000;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(new ReaderError(504, 'aco_timeout')), 15_000);
      timeout.unref();
      const promise = fetchEdition(id, identifier, sourceUrl, controller.signal).then(manifest => {
        cache.set(id, { manifest, expires: now() + CACHE_TTL });
        if (cache.size > 4) cache.delete(cache.keys().next().value);
        return manifest;
      }).finally(() => {
        clearTimeout(timeout);
        flight = undefined;
      });
      flight = { id, controller, promise, waiters: 0 };
    }

    const pending = flight;
    pending.waiters++;
    try {
      return await waitFor(pending.promise, signal);
    } finally {
      pending.waiters--;
      if (flight === pending && pending.waiters === 0) pending.controller.abort(aborted());
    }
  }

  return { getManifest };
}

export function mountAcoReader(app, { getBook, logger = console, reader = createAcoReader({ getBook }) }) {
  // Mount after the shared /books/api authentication middleware.
  app.get('/books/api/aco/:id/manifest', async (req, res) => {
    const disconnected = () => req.aborted || res.destroyed;
    if (disconnected()) return;

    const accountId = req.auth?.accountId || req.auth?.username;
    if (!accountId) return res.status(403).json({ error: 'account_required' });
    if (req.originalUrl.includes('?')) return res.status(404).json({ error: 'aco_not_found' });
    if (req.method !== 'GET') return res.set('Allow', 'GET').status(405).end();

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    const onClose = () => { if (!res.writableFinished) onAbort(); };
    req.once('aborted', onAbort);
    res.once('close', onClose);
    const started = Date.now();
    let status = 200;
    try {
      if (disconnected()) onAbort();
      if (controller.signal.aborted) return;
      res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
      const manifest = await reader.getManifest(req.params.id, { accountId, signal: controller.signal });
      if (!controller.signal.aborted) res.json(manifest);
    } catch (error) {
      status = error instanceof ReaderError ? error.status : 502;
      if (controller.signal.aborted) return;
      if (error instanceof ReaderError && error.retryAfterMs) {
        res.set('Retry-After', String(Math.max(1, Math.ceil(error.retryAfterMs / 1000))));
      }
      res.status(status).json({ error: error instanceof ReaderError ? error.message : 'aco_provider_unavailable' });
    } finally {
      req.off('aborted', onAbort);
      res.off('close', onClose);
      logger.info?.(JSON.stringify({
        surface: 'books', event: 'aco_manifest', status: controller.signal.aborted ? 499 : status, latencyMs: Date.now() - started,
      }));
    }
  });
}
