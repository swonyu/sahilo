import { providerFetch } from '../provider-policy.mjs';
import { BOOKS } from './books-catalog.mjs';
import { hasLocalPdf, isLocalPdfReady } from './books-local-pdfs.mjs';
import { createOpenLibrary } from './books-openlibrary.mjs';
import { normalizeBookSearch as normal } from './books-normalize.mjs';

const LIMIT = 8;
const MAX_RESPONSE_BYTES = 256 * 1024;
const DEFAULT_WEIGHTS = Object.freeze({ availability: 0.34, title: 0.28, author: 0.16, language: 0.09, source: 0.08, format: 0.05 });
const SOURCE_HOSTS = Object.freeze({ librivox: 'librivox.org', internetarchive: 'archive.org' });
const PROVIDER_PRIORITY = Object.freeze({ 'Open Book Publishers': 1, 'Arabic Collections Online': 0.95, LibriVox: 0.8, 'Internet Archive': 0.52, 'Open Library': 0.6 });
const SAFE_ID = /^[a-z0-9][a-z0-9_-]{0,99}$/i;
const cleanText = (value, max = 500) => typeof value === 'string' ? value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';

export const DEFAULT_RANK_WEIGHTS = DEFAULT_WEIGHTS;
// Optional JSON service config: BOOKS_SEARCH_WEIGHTS='{"availability":0.4,"title":0.3}' (omitted criteria retain defaults). Invalid config falls back safely.
const WEIGHT_KEYS = Object.keys(DEFAULT_WEIGHTS);
export function parseBooksSearchWeights(value) {
  if (value === undefined || value === null || value === '') return undefined;
  let parsed = value;
  if (typeof value === 'string') { try { parsed = JSON.parse(value); } catch { return undefined; } }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).some(key => !WEIGHT_KEYS.includes(key))) return undefined;
  const entries = Object.entries(parsed);
  if (!entries.length || entries.some(([, weight]) => typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0 || weight > 1) || entries.every(([, weight]) => weight === 0)) return undefined;
  return normalizeSearchWeights(parsed);
}
function configuredWeights(explicit) {
  if (explicit !== undefined) return parseBooksSearchWeights(explicit) || DEFAULT_WEIGHTS;
  return parseBooksSearchWeights(process.env.BOOKS_SEARCH_WEIGHTS) || DEFAULT_WEIGHTS;
}
export const BOOKS_SEARCH_MAX_QUERY = 80;
export const BOOKS_SEARCH_RESULT_LIMIT = 20;

export function normalizeSearchWeights(input = DEFAULT_WEIGHTS) {
  const out = {};
  for (const key of Object.keys(DEFAULT_WEIGHTS)) {
    const value = Number(input?.[key]);
    out[key] = Number.isFinite(value) && value >= 0 && value <= 1 ? value : DEFAULT_WEIGHTS[key];
  }
  const sum = Object.values(out).reduce((total, value) => total + value, 0);
  return sum > 0 ? Object.freeze(Object.fromEntries(Object.entries(out).map(([key, value]) => [key, value / sum]))) : DEFAULT_WEIGHTS;
}

const words = value => normal(value).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const commonTerms = new Set(['the', 'a', 'an', 'of', 'and', 'in', 'to', 'for', 'on', 'by', 'في', 'من', 'على', 'عن', 'و']);
const meaningfulTerms = value => words(value).filter(term => !commonTerms.has(term));
const fieldValue = (book, field) => field === 'author' ? book.authors : book.title;
const exactField = (book, query, field) => words(query).length > 0 && words(fieldValue(book, field)).join(' ') === words(query).join(' ');
const metadataList = value => [...new Set((Array.isArray(value) ? value : [value]).slice(0, 32).map(item => cleanText(item, 80)).filter(Boolean))];
const matchesFormat = (book, format) => format === 'all' || (book.formats || [book.format]).some(value => normal(value).includes(format));

function termCoverage(query, candidate) {
  const terms = normal(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const tokens = new Set(words(candidate));
  if (!terms.length || !tokens.size) return 0;
  return terms.reduce((n, term) => n + (tokens.has(term) ? 1 : 0), 0) / terms.length;
}

function titleRelevance(query, title) {
  const queryTerms = normal(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const titleTerms = normal(title).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  // Keep the published title weight, but penalize extra words in companion titles.
  return termCoverage(query, title) / (1 + Math.max(0, titleTerms.length - queryTerms.length) * 0.5);
}

function scoreBook(book, { query, language, format, source }, weights) {
  const availability = book.availabilityScore ?? (book.accessType === 'verified_pdf' ? 1 : book.accessType === 'official_audio_page' ? 0.8 : 0.1);
  const features = {
    availability,
    title: titleRelevance(query, book.title),
    author: termCoverage(query, book.authors),
    language: !language || language === 'all' ? 0.5 : (book.languageCode === language || book.languageCodes?.includes(language) ? 1 : book.languageCode ? 0 : 0.25),
    source: source && source !== 'all' ? (book.providerId === source ? 1 : 0) : (PROVIDER_PRIORITY[book.provider] ?? 0.4),
    format: !format || format === 'all' ? 0.5 : (normal(book.format).includes(normal(format)) ? 1 : 0),
  };
  return Object.entries(weights).reduce((total, [key, weight]) => total + weight * features[key], 0);
}

export function rankBooks(results, options = {}) {
  const weights = normalizeSearchWeights(options.weights);
  const ranking = { query: options.query ?? '', language: options.language ?? 'all', format: options.format ?? 'all', source: options.source ?? 'all' };
  return [...results].map((book, index) => ({ book, index, exact: Number(exactField(book, ranking.query, options.field)), score: scoreBook(book, ranking, weights) }))
    .sort((a, b) => b.exact - a.exact || b.score - a.score || a.index - b.index)
    .map(({ book }) => book);
}

export function safeProviderUrl(value, provider) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname.toLowerCase() === SOURCE_HOSTS[provider] && !url.port && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function safeLicense(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname.toLowerCase() === 'creativecommons.org' ? url.href : null;
  } catch { return null; }
}

function escapeArchiveToken(value) {
  return value.replace(/[+\-!(){}\[\]^"~*?:\\/|&]/g, '\\$&');
}

function archiveQuery(query, field) {
  const terms = normal(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 8);
  if (!terms.length) return '';
  const clauses = terms.map(term => `${field === 'author' ? 'creator' : 'title'}:${escapeArchiveToken(term)}`);
  return `${clauses.join(' AND ')} AND mediatype:texts`;
}

function fixedSeedBooks(query, options) {
  const terms = meaningfulTerms(query);
  if (!terms.length) return [];
  if (options.source && options.source !== 'all' && options.source !== 'obp') return [];
  if (options.language && options.language !== 'all' && options.language !== 'en') return [];
  if (options.format && options.format !== 'all' && options.format !== 'pdf') return [];
  return BOOKS.filter(book => {
    const tokens = new Set(words(fieldValue(book, options.field)));
    return terms.every(term => tokens.has(term));
  }).map(book => {
    const missingLocalPdf = hasLocalPdf(book.id) && !isLocalPdfReady(book.id);
    const accessType = missingLocalPdf ? 'metadata_only' : book.accessType || 'verified_pdf';
    const readUrl = accessType === 'metadata_only' ? null : `/books/api/pdf/${encodeURIComponent(book.id)}`;
    return {
      id: book.id, providerId: 'obp', provider: book.provider, providerRecordId: book.id,
      title: book.title, authors: book.authors, description: book.description, language: book.language,
      languageCode: 'en', format: 'PDF', accessType,
      availability: missingLocalPdf ? 'source_unverified' : book.availability || 'verified_pdf',
      availabilityScore: accessType === 'metadata_only' ? 0.1 : 1,
      sourceUrl: book.sourceUrl, license: book.license, rightsNote: book.rightsNote,
      ...(book.pdfSource && !missingLocalPdf ? { pdfSource: book.pdfSource } : {}),
      readUrl, downloadUrl: readUrl ? `${readUrl}?download=1` : null,
    };
  });
}

async function readJsonBounded(response, maximum = MAX_RESPONSE_BYTES) {
  if (!response.ok) throw new Error(`provider_http_${response.status}`);
  const type = response.headers.get('content-type') || '';
  if (!/^application\/(?:json|[^;]+\+json)(?:\s*;|$)/i.test(type)) throw new Error('provider_non_json');
  const advertised = Number(response.headers.get('content-length'));
  if (Number.isFinite(advertised) && advertised > maximum) throw new Error('provider_body_too_large');
  let bytes = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    const value = Buffer.from(chunk);
    bytes += value.length;
    if (bytes > maximum) throw new Error('provider_body_too_large');
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
}

function authorsText(value) {
  const list = Array.isArray(value) ? value : value == null ? [] : [value];
  return cleanText(list.map(author => typeof author === 'string' ? author : author?.first_name || author?.last_name ? `${author.first_name || ''} ${author.last_name || ''}` : author?.name || '').filter(Boolean).join('; '), 300);
}

function mapLibriVox(payload, language) {
  const rows = Array.isArray(payload?.books) ? payload.books : Array.isArray(payload?.books?.book) ? payload.books.book : [];
  return rows.slice(0, LIMIT).flatMap(record => {
    const providerRecordId = String(record?.id ?? '');
    const sourceUrl = safeProviderUrl(record?.url_librivox, 'librivox');
    const title = cleanText(record?.title, 300);
    if (!/^\d{1,9}$/.test(providerRecordId) || !SAFE_ID.test(providerRecordId) || !sourceUrl || !title) return [];
    const languageName = cleanText(record?.language, 50) || 'Unknown';
    const languageCode = ({ English: 'en', Arabic: 'ar' })[languageName] || '';
    if (language && language !== 'all' && languageCode !== language) return [];
    return [{
      id: `librivox-${providerRecordId}`, providerId: 'librivox', provider: 'LibriVox', providerRecordId,
      title, authors: authorsText(record?.authors), description: cleanText(record?.description, 500), language: languageName, languageCode,
      format: 'Audio', accessType: 'official_audio_page', availability: 'official_source', availabilityScore: 0.8,
      sourceUrl, license: { label: 'Public domain in the United States; check local law', url: 'https://librivox.org/pages/public-domain/' },
      rightsNote: 'Open the LibriVox catalog page to listen. No audio file is hosted or downloaded by Sahilo; public-domain status may differ by country.',
      readUrl: sourceUrl, downloadUrl: null,
    }];
  });
}

function mapInternetArchive(payload, language) {
  const rows = payload?.response?.docs;
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, LIMIT).flatMap(record => {
    const providerRecordId = cleanText(record?.identifier, 100);
    const title = cleanText(record?.title, 300);
    if (!SAFE_ID.test(providerRecordId) || !title) return [];
    const languages = metadataList(record?.language);
    const languageCodes = [...new Set(languages.map(value => ({ eng: 'en', english: 'en', ara: 'ar', arabic: 'ar' })[normal(value)]).filter(Boolean))];
    const languageText = languages.join('; ').slice(0, 300) || 'Unknown';
    const languageCode = languages.length === 1 && languageCodes.length === 1 ? languageCodes[0] : '';
    if (language && language !== 'all' && !languageCodes.includes(language)) return [];
    const formats = metadataList(record?.format);
    const licenseUrl = safeLicense(record?.licenseurl);
    const licenseName = licenseUrl?.match(/creativecommons\.org\/licenses\/([^/]+)/)?.[1]?.toUpperCase().replaceAll('-', ' ') || (licenseUrl ? 'Provider-supplied license metadata; verify terms' : 'Not identified in search metadata');
    const sourceUrl = `https://archive.org/details/${encodeURIComponent(providerRecordId)}`;
    return [{
      id: `ia-${providerRecordId}`, providerId: 'internetarchive', provider: 'Internet Archive', providerRecordId,
      title, authors: authorsText(record?.creator), description: '', language: languageText, languageCode, languageCodes,
      formats, format: formats.join('; ').slice(0, 300) || 'Unknown', accessType: 'metadata_only', availability: 'source_status_unknown', availabilityScore: 0.12,
      sourceUrl, license: licenseUrl ? { label: licenseName, url: licenseUrl } : null,
      rightsNote: 'Search metadata does not establish full-text availability or reuse rights. Check access and item rights on Internet Archive.',
      readUrl: sourceUrl, downloadUrl: null,
    }];
  });
}

function sourceError(message) {
  if (/provider_not_enabled/.test(message)) return 'not_enabled';
  if (/provider_rate_limited/.test(message)) return 'throttled';
  if (/AbortError|timeout/i.test(message)) return 'timeout';
  return 'unavailable';
}

export function createBooksDiscovery({
  fetchImpl = providerFetch,
  now = Date.now,
  timeoutMs = 5000,
  maxConcurrent = 2,
  cacheTtlMs = 60_000,
  cacheEntries = 100,
  librivoxMinIntervalMs = 3000,
  archiveMinIntervalMs = 1000,
  weights,
  openLibrary,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('fetch implementation required');
  const cache = new Map(), inflight = new Map(), activeSources = new Set(), lastStarted = new Map();
  const normalizedWeights = normalizeSearchWeights(configuredWeights(weights));
  const openLibraryDiscovery = openLibrary || createOpenLibrary({ fetchImpl, now, timeoutMs, acquire: () => {
    if (activeSources.size >= maxConcurrent || activeSources.has('openlibrary')) return null;
    activeSources.add('openlibrary');
    return () => activeSources.delete('openlibrary');
  } });

  async function requestJson(source, url) {
    const key = `${source}:${url}`;
    const cached = cache.get(key);
    if (cached && cached.expires > now()) return cached.value;
    if (inflight.has(key)) return inflight.get(key);
    const minimum = source === 'librivox' ? librivoxMinIntervalMs : archiveMinIntervalMs;
    const last = lastStarted.get(source) ?? -Infinity;
    if (activeSources.size >= maxConcurrent || activeSources.has(source) || now() - last < minimum) throw new Error('provider_rate_limited');
    activeSources.add(source); lastStarted.set(source, now());
    const task = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error('provider_timeout')), timeoutMs);
      try {
        const response = await fetchImpl(url, { method: 'GET', redirect: 'error', signal: controller.signal,
          headers: { Accept: 'application/json', 'User-Agent': 'StreamioBooks/1.5.0' } });
        const value = await readJsonBounded(response);
        cache.set(key, { value, expires: now() + cacheTtlMs });
        if (cache.size > cacheEntries) cache.delete(cache.keys().next().value);
        return value;
      } finally { controller.abort(); clearTimeout(timer); activeSources.delete(source); inflight.delete(key); }
    })();
    inflight.set(key, task);
    return task;
  }

  async function queryLibriVox(query, field, language) {
    const params = new URLSearchParams({ [field === 'author' ? 'author' : 'title']: query, format: 'json', limit: String(LIMIT),
      fields: '{id,title,authors,language,description,url_librivox,url_zip_file}' });
    const url = `https://librivox.org/api/feed/audiobooks?${params}`;
    return mapLibriVox(await requestJson('librivox', url), language);
  }

  async function queryInternetArchive(query, language, field) {
    const params = new URLSearchParams();
    params.set('q', archiveQuery(query, field)); params.set('output', 'json'); params.set('rows', String(LIMIT)); params.set('page', '1');
    for (const field of ['identifier', 'title', 'creator', 'language', 'year', 'licenseurl', 'format']) params.append('fl[]', field);
    const url = `https://archive.org/advancedsearch.php?${params}`;
    return mapInternetArchive(await requestJson('internetarchive', url), language);
  }

  async function search({ query = '', language = 'all', format = 'all', source = 'all', field = 'title' } = {}) {
    const q = cleanText(query, BOOKS_SEARCH_MAX_QUERY);
    field = field === 'author' ? 'author' : 'title';
    const ranking = { mode: 'exact-field-first', field, weightsWithinBands: true };
    if (q.length < 2) return { query: q, results: [], sources: { librivox: 'not_searched', internetarchive: 'not_searched', openlibrary: 'not_searched' }, weights: normalizedWeights, ranking };
    const allowedSources = ['all', 'obp', 'librivox', 'internetarchive', 'openlibrary'];
    if (!allowedSources.includes(source)) source = 'all';
    if (!['all', 'en', 'ar'].includes(language)) language = 'all';
    if (!['all', 'pdf', 'audio', 'html', 'ebook'].includes(format)) format = 'all';
    const results = fixedSeedBooks(q, { language, format, source, field });
    const sources = { librivox: 'not_searched', internetarchive: 'not_searched', openlibrary: 'not_searched' };
    const jobs = [];
    if (source === 'all' || source === 'librivox') jobs.push(['librivox', queryLibriVox(q, field === 'author' ? 'author' : 'title', language)]);
    if (source === 'all' || source === 'internetarchive') jobs.push(['internetarchive', queryInternetArchive(q, language, field)]);
    await Promise.all(jobs.map(async ([name, promise]) => {
      try { const rows = (await promise).filter(book => matchesFormat(book, format)); results.push(...rows); sources[name] = rows.length ? 'ok' : 'empty'; }
      catch (error) { sources[name] = sourceError(String(error?.name === 'AbortError' ? 'AbortError' : error?.message || error)); }
    }));
    // Run after the first provider pair: at most two search upstream requests run at once.
    if ((source === 'all' || source === 'openlibrary') && format === 'all') {
      try {
        const rows = await openLibraryDiscovery.search(q, field, language);
        results.push(...rows); sources.openlibrary = rows.length ? 'ok' : 'empty';
      } catch (error) { sources.openlibrary = sourceError(String(error?.message || error)); }
    }
    const unique = new Map();
    for (const book of results) if (!unique.has(book.id)) unique.set(book.id, book);
    const ranked = rankBooks([...unique.values()].filter(book => matchesFormat(book, format)), { query: q, language, format, source, field, weights: normalizedWeights });
    return { query: q, results: ranked.slice(0, BOOKS_SEARCH_RESULT_LIMIT), sources, weights: normalizedWeights, ranking };
  }

  return Object.freeze({ search, trending: openLibraryDiscovery.trending, clearCache: () => cache.clear(), stats: () => ({ cachedQueries: cache.size, activeProviders: activeSources.size }) });
}

export function mountBooksDiscovery(app, { requireAuth, discovery, weights, logger = console } = {}) {
  if (!app?.get || typeof requireAuth !== 'function') throw new TypeError('app and auth middleware required');
  const booksDiscovery = discovery || createBooksDiscovery({ weights });
  app.get('/books/api/search', requireAuth, async (req, res) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; sandbox" });
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (query.length < 2 || query.length > BOOKS_SEARCH_MAX_QUERY) return res.status(400).json({ error: 'invalid_query' });
    const started = Date.now();
    try {
      const result = await booksDiscovery.search({ query, language: req.query.language, format: req.query.format, source: req.query.source, field: req.query.field });
      logger.info?.(JSON.stringify({ surface: 'books', event: 'discovery_search', providers: result.sources, resultCount: result.results.length, latencyMs: Date.now() - started }));
      return res.json(result);
    } catch {
      return res.status(503).json({ error: 'discovery_unavailable' });
    }
  });
  app.get('/books/api/trending', requireAuth, async (_req, res) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; sandbox" });
    try { return res.json(await booksDiscovery.trending()); }
    catch { return res.status(503).json({ error: 'trending_unavailable' }); }
  });
}
