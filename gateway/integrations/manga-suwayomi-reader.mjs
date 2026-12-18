import { requireProviderAccess } from '../provider-policy.mjs';
// Optional single-account Suwayomi v2.4 reader. Deployment-owned configuration only.
// No extension installation, source scraping, global library sharing or upstream progress writes.
import https from 'node:https';
import http from 'node:http';
import { lookup } from 'node:dns';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { MangaReaderError } from './manga-reader.mjs';

const ACCOUNT = /^[a-f0-9]{64}$/;
const fail = (code = 'reader_failed') => { throw new MangaReaderError(code); };
const plain = (value, limit = 200) => typeof value === 'string'
  ? value.replace(/<[^>]*>/g, '').replace(/[^\x20-\x7e\x80-\uffff]/g, ' ').trim().slice(0, limit) : '';
function numericId(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,9}$/.test(value) || Number(value) > 2147483647)
    fail('reader_invalid_request');
  return Number(value);
}
function positive(value, maximum = 10000) {
  if (typeof value === 'string' && /^[1-9]\d{0,4}$/.test(value)) value = Number(value);
  if (!Number.isInteger(value) || value < 1 || value > maximum) fail('reader_invalid_request');
  return value;
}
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
  try { url = new URL(value); } catch { throw new TypeError('Invalid Suwayomi deployment URL.'); }
  const host = url.hostname;
  const localFixture = allowLocalhostHttp && url.protocol === 'http:' &&
    ['localhost', '127.0.0.1'].includes(host);
  if (typeof value !== 'string' || value.length > 2048 || /[\\\s]/.test(value) ||
      url.username || url.password || url.search || url.hash ||
      !/^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]*$/.test(url.pathname) ||
      (!localFixture && (url.protocol !== 'https:' ||
        (isIP(host) ? !publicIPv4(host) : !host.includes('.') ||
          /(^|\.)(localhost|local|internal|intranet|lan|home|corp|arpa|test|invalid)$/.test(host) || host.endsWith('.')))))
    throw new TypeError('Use a trusted HTTPS Suwayomi deployment URL.');
  url.pathname = url.pathname.replace(/\/$/, '');
  return url;
}
function pinnedTransport(allowLocalhostHttp) {
  return (url, init) => new Promise((resolve, reject) => {
    const target = new URL(url);
    const localFixture = allowLocalhostHttp && target.protocol === 'http:' &&
      ['localhost', '127.0.0.1'].includes(target.hostname);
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
        for (const name of ['content-type', 'content-length']) {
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

const CHAPTER_FIELDS = 'id mangaId name sourceOrder pageCount chapterNumber';
const QUERIES = {
  // Connection queries return an empty list for removed records; non-null single
  // record fields instead turn deletion into an indistinguishable GraphQL error.
  manga: 'query ReaderManga($id:Int!){manga:mangas(filter:{id:{equalTo:$id}},first:1){nodes{id title description inLibrary} pageInfo{hasNextPage}}}',
  chapter: `query ReaderChapter($id:Int!){chapter:chapters(filter:{id:{equalTo:$id}},first:1){nodes{${CHAPTER_FIELDS}} pageInfo{hasNextPage}}}`,
  prepare: `mutation ReaderPages($id:Int!){fetchChapterPages(input:{chapterId:$id}){pages chapter{${CHAPTER_FIELDS}}}}`,
};

/**
 * One instance is bound to one stable Streamio account. The approved manga IDs are
 * an operator-reviewed content allowlist, not an assertion of universal source rights.
 * authorizationFor must recheck access and return this account's server-side header.
 * Page preparation may consult upstream KOReader sync; the operator must review that
 * side effect. This adapter never enables sync or sends upstream progress mutations.
 * All progress lives in the existing protected local resume store.
 */
export function createSuwayomiReader({ baseUrl, accountId, approvedMangaIds,
  authorizationFor, fetchImpl, allowLocalhostHttp = false,
  pagePreparationApproved = false, timeoutMs = 8000,
  maxJsonBytes = 2 * 1024 * 1024, maxImageBytes = 8 * 1024 * 1024,
  maxInFlight = 2, requestsPerMinute = 240, now = Date.now, logger = console,
} = {}) {
  const base = deploymentUrl(baseUrl, allowLocalhostHttp);
  if (typeof accountId !== 'string' || !ACCOUNT.test(accountId) ||
      typeof authorizationFor !== 'function' || pagePreparationApproved !== true ||
      !Array.isArray(approvedMangaIds) || approvedMangaIds.length < 1 || approvedMangaIds.length > 256)
    throw new TypeError('An exclusive account, reviewed manga IDs and page-preparation consent are required.');
  const allowed = new Set(approvedMangaIds.map(value => numericId(String(value))));
  if (allowed.size !== approvedMangaIds.length) throw new TypeError('Duplicate manga IDs.');
  for (const [value, maximum] of [[timeoutMs, 30000], [maxJsonBytes, 2 * 1024 * 1024],
    [maxImageBytes, 16 * 1024 * 1024], [maxInFlight, 4], [requestsPerMinute, 600]])
    if (!Number.isInteger(value) || value < 1 || value > maximum) throw new TypeError('Invalid reader limit.');
  const checkAccount = who => {
    if (typeof who !== 'string' || !ACCOUNT.test(who)) fail('reader_auth_required');
    if (who !== accountId) fail('reader_forbidden');
  };
  const fetcher = fetchImpl || pinnedTransport(allowLocalhostHttp);
  if (typeof fetcher !== 'function') throw new TypeError('Invalid reader transport.');
  let inFlight = 0, windowStart = now(), windowCount = 0;
  const prepared = new Map();
  const waiting = [];
  function release() {
    const next = waiting.shift();
    if (next) { clearTimeout(next.timer); next.resolve(); }
    else inFlight--;
  }
  async function acquire() {
    if (inFlight < maxInFlight) { inFlight++; return; }
    if (waiting.length >= 12) fail('reader_busy');
    await new Promise((resolve, reject) => {
      const entry = { resolve };
      entry.timer = setTimeout(() => {
        const index = waiting.indexOf(entry);
        if (index !== -1) waiting.splice(index, 1);
        reject(new MangaReaderError('reader_busy'));
      }, timeoutMs);
      waiting.push(entry);
    });
  }
  async function request(who, pathname, { method = 'GET', query, body, image = false, empty = false } = {}) {
    checkAccount(who);
    await acquire();
    if (now() - windowStart >= 60000) { windowStart = now(); windowCount = 0; }
    if (++windowCount > requestsPerMinute) { release(); fail('reader_busy'); }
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
          if (keys.length !== 1 || keys[0] !== 'authorization') fail();
          const credential = headers.get(keys[0]);
          if (!credential || credential.length > 4096 || /[^\x20-\x7e]/.test(credential) ||
              (keys[0] === 'authorization' && !/^(?:Basic [A-Za-z0-9+/]+=*|Bearer [A-Za-z0-9._~-]+)$/.test(credential))) fail();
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
      logger.warn?.(JSON.stringify({ surface: 'manga', event: 'suwayomi_request_failed', code: error instanceof MangaReaderError ? error.code : 'reader_failed' }));
      if (error instanceof MangaReaderError) throw error;
      throw new MangaReaderError();
    } finally {
      clearTimeout(timer);
      controller.abort();
      if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
      release();
    }
  }

  async function graphql(who, query, variables) {
    const result = await request(who, '/api/graphql', { method: 'POST', body: { query, variables } });
    // Upstream GraphQL errors may contain stack traces and private paths. Never forward them.
    if (!result || (result.errors && (!Array.isArray(result.errors) || result.errors.length)) ||
        !result.data || typeof result.data !== 'object') fail();
    return result.data;
  }
  function chapter(value, expectedId, mangaId) {
    if (!value) fail('reader_not_found');
    if (!Number.isInteger(value.id) || numericId(String(value.id)) !== value.id ||
        (expectedId !== undefined && value.id !== expectedId) ||
        (mangaId !== undefined && value.mangaId !== mangaId) ||
        !Number.isInteger(value.sourceOrder) || value.sourceOrder < 0 || value.sourceOrder > 2147483647 ||
        !Number.isInteger(value.pageCount) || value.pageCount < -1 || value.pageCount > 10000) fail();
    if (!allowed.has(value.mangaId)) fail('reader_not_found');
    return value;
  }
  function dto(value, count = value.pageCount) {
    positive(count);
    return { id: String(value.id), seriesId: String(value.mangaId),
      title: plain(value.name) || 'Untitled chapter',
      number: Number.isFinite(value.chapterNumber) ? String(value.chapterNumber) : null,
      pageCount: count, page: 1, completed: false,
      source: 'suwayomi', downloadable: false, pageDelivery: 'proxy' };
  }
  function connection(value, maximum) {
    if (!value || !Array.isArray(value.nodes) || value.nodes.length > maximum ||
        typeof value.pageInfo?.hasNextPage !== 'boolean') fail();
    const ids = new Set(value.nodes.map(entry => entry?.id));
    if (ids.size !== value.nodes.length) fail();
    return value;
  }
  async function metadata(who, value) {
    checkAccount(who);
    const id = numericId(value);
    return chapter(connection((await graphql(who, QUERIES.chapter, { id })).chapter, 1).nodes[0], id);
  }
  async function prepare(who, current) {
    const key = `${current.id}:${current.mangaId}:${current.sourceOrder}`;
    const cached = prepared.get(key);
    if (cached && cached.until > now() && cached.pages.length === current.pageCount) return cached;
    let payload;
    try { payload = (await graphql(who, QUERIES.prepare, { id: current.id })).fetchChapterPages; }
    catch (error) {
      if (error instanceof MangaReaderError && error.code === 'reader_failed') fail('reader_chapter_unavailable');
      throw error;
    }
    const fresh = chapter(payload?.chapter, current.id, current.mangaId);
    if (fresh.sourceOrder !== current.sourceOrder || !Array.isArray(payload.pages)) fail();
    if (fresh.pageCount === 0 && payload.pages.length === 0) fail('reader_chapter_unavailable');
    if (payload.pages.length < 1 || payload.pages.length > 10000 ||
        payload.pages.length !== fresh.pageCount) fail();
    // Accept only the exact generated page route for this manga/chapter/index. No
    // absolute URLs, queries, encoded traversal, alternate origins or upstream cookies.
    const prefix = `/api/v1/manga/${fresh.mangaId}/chapter/${fresh.sourceOrder}/page/`;
    if (payload.pages.some((path, index) => path !== prefix + index)) fail();
    const entry = { pages: payload.pages, until: now() + 30000 };
    for (const [name, value] of prepared) if (value.until <= now()) prepared.delete(name);
    if (prepared.size >= 16) prepared.delete(prepared.keys().next().value);
    prepared.set(key, entry);
    return entry;
  }
  async function ready(who, value) {
    const current = chapter(value);
    if (current.pageCount > 0) return dto(current);
    return dto(current, (await prepare(who, current)).pages.length);
  }
  async function readyIfAvailable(who, value) {
    try { return await ready(who, value); }
    catch (error) {
      if (error instanceof MangaReaderError && error.code === 'reader_chapter_unavailable') return null;
      throw error;
    }
  }
  async function manga(who, value) {
    checkAccount(who);
    const id = numericId(value);
    if (!allowed.has(id)) fail('reader_not_found');
    const item = connection((await graphql(who, QUERIES.manga, { id })).manga, 1).nodes[0];
    if (!item) fail('reader_not_found');
    if (item.id !== id || item.inLibrary !== true) fail('reader_not_found');
    return item;
  }
  const book = async (who, id) => {
    const current = await metadata(who, id);
    await manga(who, String(current.mangaId));
    return ready(who, current);
  };
  const raw = {
    localProgressOnly: true,
    progressScope: `suwayomi:${createHash('sha256').update(base.href).update(accountId).digest('hex')}`,
    hasAccount: who => who === accountId,
    async status(who) {
      await raw.series(who, { page: 1 });
      return { available: true, source: 'suwayomi', name: 'My connected manga library' };
    },
    async series(who, { q = '', page = 1 } = {}) {
      checkAccount(who); page = positive(page);
      if (typeof q !== 'string' || q.length > 100 || /[^\x20-\x7e\x80-\uffff]/.test(q)) fail('reader_invalid_request');
      const filter = { id: { in: [...allowed] }, ...(q.trim() ? { title: { includesInsensitive: q.trim() } } : {}) };
      const query = `query ReaderSeries($filter:MangaFilterInput!,$offset:Int!){
        mangas(condition:{inLibrary:true},filter:$filter,first:24,offset:$offset,
          order:[{by:TITLE,byType:ASC},{by:ID,byType:ASC}]){
          nodes{id title description inLibrary} pageInfo{hasNextPage}}}`;
      const result = connection((await graphql(who, query, { filter, offset: (page - 1) * 24 })).mangas, 24);
      return { page, hasNextPage: result.pageInfo.hasNextPage,
        items: result.nodes.map(item => {
          if (!allowed.has(item.id) || item.inLibrary !== true) fail();
          return { id: String(item.id), title: plain(item.title) || 'Untitled manga',
            description: plain(item.description, 2000), source: 'suwayomi' };
        }) };
    },
    async books(who, id, { page = 1 } = {}) {
      page = positive(page);
      const series = await manga(who, id);
      const query = `query ReaderChapters($id:Int!,$offset:Int!){
        chapters(condition:{mangaId:$id},first:6,offset:$offset,
          order:[{by:SOURCE_ORDER,byType:ASC},{by:ID,byType:ASC}]){
          nodes{${CHAPTER_FIELDS}} pageInfo{hasNextPage}}}`;
      const result = connection((await graphql(who, query, { id: series.id, offset: (page - 1) * 6 })).chapters, 6);
      // Six chapters bound preparation work. A single preparation runs at a time,
      // leaving transport capacity for reader navigation and respecting upstream limits.
      const items = [];
      for (const entry of result.nodes) {
        const item = await readyIfAvailable(who, chapter(entry, undefined, series.id));
        if (item) items.push(item);
      }
      return { items, page, hasNextPage: result.pageInfo.hasNextPage, incomplete: items.length !== result.nodes.length };
    },
    book,
    async firstBook(who, id) {
      const series = await manga(who, id);
      const query = `query ReaderFirstChapter($id:Int!){
        chapters(condition:{mangaId:$id},first:1,
          order:[{by:SOURCE_ORDER,byType:ASC},{by:ID,byType:ASC}]){
          nodes{${CHAPTER_FIELDS}} pageInfo{hasNextPage}}}`;
      const entry = connection((await graphql(who, query, { id: series.id })).chapters, 1).nodes[0];
      return entry ? readyIfAvailable(who, chapter(entry, undefined, series.id)) : null;
    },
    async neighbors(who, id) {
      const current = await metadata(who, id);
      await manga(who, String(current.mangaId));
      const query = `query ReaderNeighbors($id:Int!,$before:ChapterFilterInput!,$after:ChapterFilterInput!){
        previous:chapters(condition:{mangaId:$id},filter:$before,first:1,
          order:[{by:SOURCE_ORDER,byType:DESC},{by:ID,byType:DESC}]){nodes{${CHAPTER_FIELDS}} pageInfo{hasNextPage}}
        next:chapters(condition:{mangaId:$id},filter:$after,first:1,
          order:[{by:SOURCE_ORDER,byType:ASC},{by:ID,byType:ASC}]){nodes{${CHAPTER_FIELDS}} pageInfo{hasNextPage}}}`;
      const filter = comparison => ({ or: [
        { sourceOrder: { [comparison]: current.sourceOrder } },
        { sourceOrder: { equalTo: current.sourceOrder }, id: { [comparison]: current.id } },
      ] });
      const result = await graphql(who, query, { id: current.mangaId, before: filter('lessThan'), after: filter('greaterThan') });
      const output = {};
      for (const direction of ['previous', 'next']) {
        const entry = connection(result[direction], 1).nodes[0];
        if (!entry) { output[direction] = null; continue; }
        chapter(entry, undefined, current.mangaId);
        const compare = entry.sourceOrder - current.sourceOrder || entry.id - current.id;
        if ((direction === 'previous' && compare >= 0) || (direction === 'next' && compare <= 0)) fail();
        output[direction] = await readyIfAvailable(who, entry);
      }
      return output;
    },
    async page(who, id, number) {
      number = positive(number);
      const current = await metadata(who, id);
      await manga(who, String(current.mangaId));
      const entry = await prepare(who, current);
      if (number > entry.pages.length) fail('reader_not_found');
      return request(who, entry.pages[number - 1], { image: true, query: { updateProgress: false } });
    },
  };
  logger.info?.(JSON.stringify({ surface: 'manga', event: 'suwayomi_reader_created', approvedMangaCount: allowed.size }));
  // The connected-reader layer owns the one account-scoped progress store.
  return raw;
}
