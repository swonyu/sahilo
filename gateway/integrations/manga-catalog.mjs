import { providerFetch } from '../provider-policy.mjs';
// MangaUpdates public metadata only. No chapter/release endpoints, accounts, writes,
// scanlation links, image downloads, or AniList requests are used by this adapter.
// AUP checked 2026-11-09: https://api.mangaupdates.com/ (OpenAPI: /openapi.yaml).
// Credit MangaUpdates, space requests, and cache reasonably. Cover URLs supplied
// by this API are displayed only from its fixed CDN with attribution.
// API cover display does not grant rights to read or redistribute chapters.
import { officialReadingFor } from './manga-reading-sources.mjs';
import { createMangaCovers } from './manga-covers.mjs';
import { normalizeTitle, resolveArabicAlias, aliasesForTitles } from './manga-aliases.mjs';
export { normalizeTitle } from './manga-aliases.mjs';

export const CATALOG_SOURCE = 'mangaupdates';
export const CATALOG_API = 'https://api.mangaupdates.com/v1';
export const CATALOG_PAGE_SIZE = 25; // Live API clamps smaller requests to 25.
export const MAX_TITLE_BATCH = 12; // MU has no public detail batch endpoint.
export const MAX_PROVIDER_BODY_BYTES = 1_500_000;
export const BLOCKED_GENRES = Object.freeze(['Adult', 'Hentai', 'Smut', 'Ecchi', 'Lolicon', 'Shotacon']);
const blockedGenres = new Set(BLOCKED_GENRES.map(normalizeTitle));
const COMIC_TYPES = Object.freeze(['Manga', 'Manhwa', 'Manhua', 'OEL']);
const genres = ['Action', 'Adventure', 'Comedy', 'Doujinshi', 'Drama', 'Fantasy', 'Gender Bender',
  'Harem', 'Historical', 'Horror', 'Josei', 'Martial Arts', 'Mature', 'Mecha', 'Mystery',
  'Psychological', 'Romance', 'School Life', 'Sci-fi', 'Seinen', 'Shoujo', 'Shoujo Ai',
  'Shounen', 'Shounen Ai', 'Slice of Life', 'Sports', 'Supernatural', 'Tragedy', 'Yaoi', 'Yuri'];
const choices = pairs => pairs.map(([value, label]) => ({ value, label }));
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}
export const PROVIDERS = freeze({
  mangaupdates: {
    id: CATALOG_SOURCE, name: 'MangaUpdates', home: 'https://www.mangaupdates.com',
    terms: 'https://api.mangaupdates.com/', metadata: true, covers: true, readerAllowed: false,
    attribution: 'Metadata from MangaUpdates',
    coverage: 'Manga, manhwa, manhua and original English-language comics. Coverage and age labels are incomplete.',
    aliasCoverage: 'A small reviewed Arabic transliteration list, not a complete Arabic catalogue.',
    defaults: { query: '', genre: '', sort: 'auto', kind: '', status: '' },
    filters: {
      genres,
      sorts: choices([['auto', 'Recommended'], ['score', 'Search relevance'], ['rating', 'Rating'],
        ['title', 'Title'], ['year', 'Publication year'], ['date_added', 'Recently added'], ['week_pos', 'Weekly popularity']]),
      kinds: choices([['', 'All supported comics'], ...COMIC_TYPES.map(value => [value, value])]),
      // MU documents a completed filter, but no equivalent ongoing-only filter.
      statuses: choices([['', 'Any status'], ['completed', 'Completed']]),
    },
  },
});
export const HOME_SHELF_LABELS = freeze({ trending: 'Weekly popularity', popular: 'Highest rated', newReleases: 'Recently added' });
const attribution = PROVIDERS.mangaupdates.attribution;
const MAX_ID = 9223372036854775807n;

export class CatalogError extends Error {
  constructor(code, status = 503) { super(code); this.name = 'CatalogError'; this.code = code; this.status = status; }
}
const badSearch = () => new CatalogError('invalid_search', 400);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const controls = /[^\x20-\x7e\x80-\uffff]|[\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const clean = (value, max = 300) => typeof value === 'string'
  ? value.replace(/[^\x20-\x7e\x80-\uffff]|[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || null : null;

export function validateSearchOptions(options = {}) {
  if (!isObject(options)) throw badSearch();
  const allowedKeys = new Set(['source', 'query', 'genre', 'page', 'sort', 'kind', 'status']);
  if (Object.keys(options).some(key => !allowedKeys.has(key))) throw badSearch();
  const source = options.source === undefined ? CATALOG_SOURCE : options.source;
  if (source !== CATALOG_SOURCE) throw badSearch();
  const defaults = PROVIDERS.mangaupdates.defaults;
  const result = { source };
  for (const field of ['query', 'genre', 'sort', 'kind', 'status']) {
    const value = options[field] === undefined ? defaults[field] : options[field];
    if (typeof value !== 'string' || controls.test(value) || value.length > (field === 'query' ? 100 : 40)) throw badSearch();
    result[field] = value.trim();
  }
  if (result.query && !normalizeTitle(result.query)) throw badSearch();
  if (result.genre && !genres.includes(result.genre)) throw badSearch();
  for (const [field, list] of [['sort', 'sorts'], ['kind', 'kinds'], ['status', 'statuses']]) {
    if (!PROVIDERS.mangaupdates.filters[list].some(option => option.value === result[field])) throw badSearch();
  }
  const page = options.page === undefined ? 1 : options.page;
  if (!Number.isInteger(page) || page < 1 || page > 50) throw badSearch();
  return { ...result, page };
}

export function canonicalSeriesId(value) {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 1) return null;
    value = String(value);
  }
  if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value)) return null;
  return BigInt(value) <= MAX_ID ? value : null;
}
export function canonicalMangaId(value) {
  if (typeof value !== 'string' || !value.startsWith('mu-')) return null;
  const number = canonicalSeriesId(value.slice(3));
  return number ? `mu-${number}` : null;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };
export function plainText(html, max = 2000) {
  if (typeof html !== 'string') return null;
  const text = html.slice(0, 20000)
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]*>/g, '')
    .replace(/\[([^\]\n]*)\]\([^\s)]*(?:\([^)]*\)[^)]*)?\)/g, '$1')
    .replace(/\[url(?:=[^\]]*)?\]([\s\S]*?)\[\/url\]/gi, '$1')
    .replace(/https?:\/\/[^\s<>]+/gi, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (match, name) => {
      if (ENTITIES[name.toLowerCase()]) return ENTITIES[name.toLowerCase()];
      const code = name[0] === '#' ? name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1)) : NaN;
      return Number.isInteger(code) && code > 31 && code < 0x110000 && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : match;
    })
    .replace(/[^\n\x20-\x7e\x80-\uffff]|[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\n{3,}/g, '\n\n').trim();
  return text ? text.slice(0, max) : null;
}

// Legacy generic-image entry point stays fail-closed; only provider-specific cover paths are accepted.
export function safeImage(_value) { return null; }
export const OFFICIAL_READING_HOSTS = new Map([
  ['mangaplus.shueisha.co.jp', 'MANGA Plus'], ['www.viz.com', 'VIZ'],
  ['shonenjumpplus.com', 'Shonen Jump+'], ['www.shonenjump.com', 'Shonen Jump'],
  ['comikey.com', 'Comikey'], ['www.azuki.co', 'Azuki'], ['azuki.co', 'Azuki'],
  ['comics.inkr.com', 'INKR'], ['kmanga.kodansha.com', 'K MANGA'],
  ['www.webtoons.com', 'WEBTOON'], ['tapas.io', 'Tapas'], ['mangamo.com', 'Mangamo'],
  ['www.mangamo.com', 'Mangamo'], ['comic-days.com', 'Comic Days'],
  ['pocket.shonenmagazine.com', 'Magazine Pocket'], ['www.sunday-webry.com', 'Sunday Webry'],
  ['piccoma.com', 'Piccoma'], ['global.manga-up.com', 'Manga UP!'],
  ['www.yenpress.com', 'Yen Press'], ['j-novel.club', 'J-Novel Club'],
  ['www.lezhin.com', 'Lezhin'], ['www.tappytoon.com', 'Tappytoon'],
]);
function parsedSecureUrl(value) {
  if (typeof value !== 'string' || value.length > 1024 || /[^\x20-\x7e\x80-\uffff]|[\s\\]/.test(value) || /%(?:00|0a|0d)/i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port ? url : null;
  } catch { return null; }
}
export function officialLink(link) {
  const url = parsedSecureUrl(link?.url);
  const site = url && OFFICIAL_READING_HOSTS.get(url.hostname);
  return site ? { site, url: url.href, language: clean(link.language, 40) || 'Unspecified' } : null;
}
export function officialReadingFromDescription(description) {
  if (typeof description !== 'string') return [];
  const out=[],seen=new Set();let official=false;
  const languages=new Set(['English','French','German','Indonesian','Portuguese','Portugese','Spanish','Thai','Vietnamese','Japanese','Korean','Chinese','Arabic']);
  for(const line of description.slice(0,50000).split(/\r?\n/)) {
    const heading=line.replace(/\*\*/g,'').trim();
    if (/^Official(?: Japanese| Translations?| English| Links?)?\s*:/i.test(heading)) official=true;
    else if (/^[A-Za-z][A-Za-z -]{0,60}\s*:/.test(heading)) official=false;
    if(!official)continue;
    for(const match of line.matchAll(/\[([^\]\r\n]{1,80})\]\((https:\/\/[^\s)]+)\)/g)) {
      const link=officialLink({url:match[2],language:languages.has(match[1])?match[1]:'Unspecified'});
      if(!link||seen.has(link.url))continue;seen.add(link.url);out.push({...link,mode:'external',provenance:'MangaUpdates official-links section'});
      if(out.length===12)return out;
    }
  }
  return out;
}
function sourceLink(value, id) {
  const url = parsedSecureUrl(value);
  if (url && ['mangaupdates.com', 'www.mangaupdates.com'].includes(url.hostname) && !url.search && !url.hash) {
    const match = /^\/series\/([a-z0-9]+)(?:\/[a-z0-9-]+)?\/?$/.exec(url.pathname);
    if (match && match[1] === BigInt(id).toString(36)) return url.href;
  }
  return `https://www.mangaupdates.com/series/${BigInt(id).toString(36)}`;
}
export function matchedOn(item, query) {
  const wanted = normalizeTitle(query);
  if (!wanted) return null;
  const has = name => typeof name === 'string' && normalizeTitle(name).includes(wanted);
  if (has(item.titles?.english)) return 'English title';
  if (has(item.titles?.romaji)) return 'Romanized title';
  if (has(item.titles?.native)) return 'Original title';
  if ((item.arabicAliases || []).some(name => normalizeTitle(name) === wanted)) return 'Arabic alias (reviewed)';
  if (has(item.title)) return 'Catalogue title';
  if ((item.titles?.alternatives || []).some(has)) return 'Alternative title';
  return null;
}
export function dedupe(items, seen = new Set()) {
  const out = [];
  for (const item of items) {
    if (!item) continue;
    const alias = `${normalizeTitle(item.titles?.romaji || item.title)}|${item.year ?? ''}`;
    if (seen.has(item.id) || seen.has(alias)) continue;
    seen.add(item.id); seen.add(alias); out.push(item);
  }
  return out;
}

export function mangaUpdatesCover(value) {
  return typeof value === 'string' && /^https:\/\/cdn\.mangaupdates\.com\/image\/(?:thumb\/)?i[1-9][0-9]*\.(?:jpg|jpeg|png|webp|gif)$/.test(value) ? value : null;
}

export function fromMangaUpdates(record, hitTitle = null) {
  if (!isObject(record)) throw new CatalogError('provider_failed');
  const id = canonicalSeriesId(record.series_id);
  const title = clean(record.title, 200);
  if (!id || !title || typeof record.type !== 'string') throw new CatalogError('provider_failed');
  if (!COMIC_TYPES.includes(record.type)) return null;
  if (record.isAdult === true || record.is_adult === true || record.adult === true || record.nsfw === true) return null;
  if (record.genres !== null && record.genres !== undefined && !Array.isArray(record.genres)) throw new CatalogError('provider_failed');
  const allGenres = (record.genres || []).map(entry => clean(entry?.genre, 40)).filter(Boolean);
  if (allGenres.some(genre => blockedGenres.has(normalizeTitle(genre)))) return null;
  if ((record.genres || []).some(entry => !isObject(entry) || typeof entry.genre !== 'string')) throw new CatalogError('provider_failed');
  const associated = Array.isArray(record.associated) ? record.associated.slice(0, 80).map(entry => clean(entry?.title, 200)).filter(Boolean) : [];
  const hit = clean(hitTitle, 200);
  const alias = aliasesForTitles([title, ...associated]);
  const arabicAliases = alias?.aliases.slice() || [];
  const alternatives = [...new Set([...associated, ...(hit && hit !== title ? [hit] : []), ...arabicAliases])].slice(0, 40);
  const rating = record.bayesian_rating;
  const year = typeof record.year === 'string' && /^\d{4}$/.test(record.year) ? Number(record.year) : null;
  return {
    id: `mu-${id}`, source: CATALOG_SOURCE, sourceUrl: sourceLink(record.url, id), title,
    // MU does not label each title's language; do not guess English/romaji/native.
    titles: { english: null, romaji: null, native: null, alternatives }, arabicAliases,
    authors: Array.isArray(record.authors) ? record.authors.map(author => clean(author?.name, 160)).filter(Boolean).slice(0, 12) : [],
    kind: record.type, country: null, format: record.type, status: clean(record.status, 120),
    year: year !== null && year >= 1000 && year <= 2200 ? year : null,
    genres: [...new Set(allGenres)].slice(0, 20), cover: mangaUpdatesCover(record.image?.url?.original) || mangaUpdatesCover(record.image?.url?.thumb), color: null, banner: null,
    description: plainText(record.description),
    chapters: null, volumes: null, // latest_chapter is a release tracker, not total chapters.
    score: typeof rating === 'number' && Number.isFinite(rating) && rating >= 0 && rating <= 10 ? Math.round(rating * 10) : null,
    popularity: Number.isSafeInteger(record.rank?.lists?.reading) && record.rank.lists.reading >= 0 ? record.rank.lists.reading : null,
    reading: [...new Map([...officialReadingFor(`mu-${id}`),...officialReadingFromDescription(record.description)].map(link=>[link.url,link])).values()], readerAllowed: false, attribution,
  };
}

// Preserve exact large integer tokens before JSON.parse rounds them. Strings are
// scanned separately; text containing an ID-looking substring is never rewritten.
function parseProviderJSON(text) {
  let out = '', index = 0;
  while (index < text.length) {
    if (text[index] === '"') {
      const start = index++;
      while (index < text.length) {
        if (text[index] === '\\') { index += 2; continue; }
        if (text[index++] === '"') break;
      }
      out += text.slice(start, index);
    } else if (text[index] === '-' || /\d/.test(text[index])) {
      const token = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(index));
      if (!token) { out += text[index++]; continue; }
      const number = token[0];
      out += /^-?\d{16,}$/.test(number) && !Number.isSafeInteger(Number(number)) ? JSON.stringify(number) : number;
      index += number.length;
    } else { out += text[index++]; }
  }
  return JSON.parse(out);
}

export function createMangaCatalog({ fetchImpl = providerFetch, now = () => Date.now(), perMinute = 25,
  coverLookup = createMangaCovers(), timeoutMs = 20000, minIntervalMs = 1000, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  if (typeof fetchImpl !== 'function' || typeof now !== 'function' || typeof sleep !== 'function'
    || !Number.isFinite(perMinute) || perMinute < 1 || perMinute > 60
    || !Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000
    || !Number.isFinite(minIntervalMs) || minIntervalMs < 0 || minIntervalMs > 60000) throw new TypeError('Invalid catalogue configuration');
  const cache = new Map(), inflight = new Map(), knownItems = new Map();
  const remember = item => { knownItems.delete(item.id); knownItems.set(item.id, item); while (knownItems.size > 2000) knownItems.delete(knownItems.keys().next().value); return item; };
  let tokens = perMinute, refilled = now(), blockedUntil = 0, lastRequestAt = -Infinity;
  let queue = Promise.resolve(), pending = 0;
  const take = () => {
    const time = now();
    tokens = Math.min(perMinute, tokens + Math.max(0, time - refilled) / 60_000 * perMinute);
    refilled = time;
    if (tokens < 1) return false;
    tokens -= 1; return true;
  };
  async function readBody(response) {
    const length = Number(response.headers.get('content-length'));
    if (length > MAX_PROVIDER_BODY_BYTES) { await response.body?.cancel().catch(() => {}); throw new CatalogError('provider_failed'); }
    const reader = response.body?.getReader();
    if (!reader) throw new CatalogError('provider_failed');
    let size = 0; const parts = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_PROVIDER_BODY_BYTES) { await reader.cancel(); throw new CatalogError('provider_failed'); }
      parts.push(Buffer.from(value));
    }
    return parseProviderJSON(Buffer.concat(parts).toString('utf8'));
  }
  async function upstream(path, body) {
    if (pending >= 24 || now() < blockedUntil) throw new CatalogError('provider_busy', 429);
    pending++;
    const work = queue.then(async () => {
      if (now() < blockedUntil) throw new CatalogError('provider_busy', 429);
      const delay = Math.max(0, lastRequestAt + minIntervalMs - now());
      if (delay) await sleep(delay);
      if (now() < blockedUntil || !take()) throw new CatalogError('provider_busy', 429);
      lastRequestAt = now();
      let response;
      try {
        response = await fetchImpl(CATALOG_API + path, {
          method: body === undefined ? 'GET' : 'POST',
          headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        });
        if (response.status === 429) {
          const retry = response.headers.get('retry-after');
          const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : NaN;
          const deadline = Number.isFinite(seconds) ? now() + Math.max(1, seconds) * 1000 : Date.parse(retry || '');
          blockedUntil = Number.isFinite(deadline) && deadline > now() ? deadline : now() + 60_000;
          await response.body?.cancel().catch(() => {});
          throw new CatalogError('provider_busy', 429);
        }
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          throw new CatalogError(response.status === 404 && body === undefined ? 'not_found' : 'provider_failed', response.status === 404 && body === undefined ? 404 : 503);
        }
        const type = response.headers.get('content-type') || '';
        if (!/^application\/(?:[a-z0-9.+-]*\+)?json(?:\s*;|$)/i.test(type)) {
          await response.body?.cancel().catch(() => {});
          throw new CatalogError('provider_failed');
        }
        return await readBody(response);
      } catch (error) { if (error instanceof CatalogError) throw error; throw new CatalogError('provider_failed'); }
    });
    queue = work.catch(() => {});
    try { return await work; } finally { pending--; }
  }
  async function cached(key, ttlMs, load) {
    const hit = cache.get(key);
    if (hit && hit.expires > now()) return { ...hit.value, cached: true };
    if (inflight.has(key)) return inflight.get(key);
    if (inflight.size >= 32) throw new CatalogError('provider_busy', 429);
    const promise = (async () => {
      try {
        const value = await load();
        cache.delete(key); cache.set(key, { value, expires: now() + ttlMs });
        while (cache.size > 200) cache.delete(cache.keys().next().value);
        return value;
      } catch (error) {
        if (hit && now() - hit.expires < 24 * 60 * 60_000 && ['provider_failed', 'provider_busy'].includes(error.code)) {
          return { ...hit.value, stale: true, warning: error.code };
        }
        if (error.code === 'not_found') cache.delete(key);
        throw error;
      } finally { inflight.delete(key); }
    })();
    inflight.set(key, promise); return promise;
  }
  const resultOptions = options => ({ source: options.source, query: options.query, genre: options.genre,
    sort: options.sort, kind: options.kind, status: options.status, page: options.page });
  async function search(input = {}) {
    const options = validateSearchOptions(input);
    // Keep full query text in the key: case/diacritic/Arabic folding changes display
    // match provenance and is not assumed equivalent for the provider's own search.
    const key = `search:${JSON.stringify(resultOptions(options))}`;
    return cached(key, 10 * 60_000, async () => {
      const alias = resolveArabicAlias(options.query);
      const providerQuery = alias ? alias.searchTitle : options.query;
      // The documented rank order returns HTTP 500 with keyword searches in live
      // host and production-network probes. Recommend relevance for text, weekly
      // popularity for browsing; never send an unverified empty relevance query.
      const effectiveSort = options.sort === 'auto'
        ? (providerQuery ? 'score' : 'week_pos')
        : options.sort === 'score' && !providerQuery ? 'week_pos' : options.sort;
      const data = await upstream('/series/search', {
        // Search is optional, but MU rejects an explicitly empty string (HTTP 400).
        ...(providerQuery ? { search: providerQuery } : {}), stype: 'title', page: options.page, perpage: CATALOG_PAGE_SIZE,
        type: options.kind ? [options.kind] : COMIC_TYPES,
        orderby: effectiveSort, genre: options.genre ? [options.genre] : [],
        exclude_genre: BLOCKED_GENRES, include_rank_metadata: true,
        ...(options.status === 'completed' ? { filters: ['completed'] } : {}),
      });
      if (!isObject(data) || !Array.isArray(data.results) || data.results.length > 100
        || !Number.isSafeInteger(data.total_hits) || data.total_hits < 0
        || data.page !== options.page || data.per_page !== CATALOG_PAGE_SIZE
        || data.results.length > data.per_page || data.results.length > data.total_hits) throw new CatalogError('provider_failed');
      const items = dedupe(data.results.slice(0, CATALOG_PAGE_SIZE).map(result => {
        if (!isObject(result) || !isObject(result.record)) throw new CatalogError('provider_failed');
        const item = fromMangaUpdates(result.record, result.hit_title);
        if (item) remember(item);
        if (!item || (options.kind && item.kind !== options.kind) || (options.genre && !item.genres.includes(options.genre))) return null;
        const matched = matchedOn(item, options.query);
        return { ...item, matchedOn: matched,
          matchOrigin: matched === 'Arabic alias (reviewed)' ? 'reviewed-arabic-alias' : matched ? 'provider-title' : null };
      }));
      return { items, page: options.page, hasNextPage: options.page < 50 && options.page * data.per_page < data.total_hits,
        source: CATALOG_SOURCE, attribution, filters: resultOptions(options), effectiveSort,
        ...(alias ? { aliasSearch: { query: options.query, searchTitle: alias.searchTitle, origin: 'reviewed-arabic-alias' } } : {}) };
    });
  }
  async function title(id) {
    const canonical = canonicalMangaId(id);
    if (!canonical) throw new CatalogError('not_found', 404);
    return cached(`title:${CATALOG_SOURCE}:${canonical}`, 60 * 60_000, async () => {
      const data = await upstream(`/series/${canonical.slice(3)}`);
      if (!isObject(data) || canonicalSeriesId(data.series_id) !== canonical.slice(3) || !clean(data.title, 200)) throw new CatalogError('provider_failed');
      const item = fromMangaUpdates(data);
      if (!item) throw new CatalogError('not_found', 404);
      remember(item);
      return { item, source: CATALOG_SOURCE, attribution };
    });
  }
  return {
    search, title,
    async covers(ids) {
      if (!Array.isArray(ids) || ids.length > 8 || !ids.length || ids.some(id => !canonicalMangaId(id))) throw badSearch();
      // Only titles already returned by this catalogue, never arbitrary user search terms.
      const items = [...new Set(ids)].map(id => knownItems.get(id)).filter(Boolean);
      return { covers: await coverLookup.lookup(items) };
    },
    async home(input = {}) {
      const options = validateSearchOptions(input);
      const lists = [];
      for (const sort of ['week_pos', 'rating', 'date_added']) lists.push(await search({ ...options, page: 1, sort }));
      return { trending: lists[0].items, popular: lists[1].items, newReleases: lists[2].items,
        genres: genres.slice(), source: CATALOG_SOURCE, attribution, shelfLabels: HOME_SHELF_LABELS,
        stale: lists.some(list => list.stale === true), ...(lists.some(list => list.warning) ? { warning: lists.find(list => list.warning).warning } : {}) };
    },
    async titles(ids) {
      if (!Array.isArray(ids) || ids.length > 50 || ids.some(id => typeof id !== 'string')) throw badSearch();
      const unique = [...new Set(ids)];
      const valid = unique.filter(id => canonicalMangaId(id));
      if (valid.length > MAX_TITLE_BATCH) throw new CatalogError('too_many_titles', 400);
      const items = [], unavailable = unique.filter(id => !canonicalMangaId(id));
      let stale = false, warning;
      for (const id of valid) {
        try {
          const result = await title(id); items.push(result.item);
          stale ||= result.stale === true; warning ||= result.warning;
        } catch (error) {
          if (error.code === 'not_found') unavailable.push(id); else throw error;
        }
      }
      return { items, source: CATALOG_SOURCE, attribution, unavailable, stale, ...(warning ? { warning } : {}) };
    },
  };
}
