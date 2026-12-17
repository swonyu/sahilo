// Anonymous, online-only MangaDex reader. API permission is conditional on the
// published AUP; this adapter does not assert a licence for every uploaded work.
// https://gitlab.com/mangadex-pub/mangadex-api-docs/-/raw/main/index.md
import { MangaReaderError, createPinnedReaderTransport } from './manga-reader.mjs';
const API = 'https://api.mangadex.org';
const REPORT = 'https://api.mangadex.network/report';
const POLICY = 'https://api.mangadex.org/docs/';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const fail = (code = 'reader_public_unavailable') => { throw new MangaReaderError(code); };
const text = (value, maximum = 200) => typeof value === 'string' ? value.replace(/<[^>]*>/g, '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, maximum) : '';
const account = who => { if (typeof who !== 'string' || !/^[a-f0-9]{64}$/.test(who)) fail('reader_auth_required'); };
const positive = (value, max = 10000) => { if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) value = Number(value); if (!Number.isInteger(value) || value < 1 || value > max) fail('reader_invalid_request'); return value; };
const MAX_PENDING_REPORTS = 8;
const makeLimits = () => ({ active: 0, waiting: 0, next: 0, cooldown: 0, atHome: [], pendingReports: 0, reportTail: Promise.resolve() });
// Both language adapters share the same outbound budget, including image reports.
const defaultLimits = makeLimits();
const injectedLimits = new WeakMap();
function limitsFor(fetchImpl) {
  if (!fetchImpl) return defaultLimits;
  if (!injectedLimits.has(fetchImpl)) injectedLimits.set(fetchImpl, makeLimits());
  return injectedLimits.get(fetchImpl);
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function raster(bytes, type) {
  if (type === 'image/png') return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (type === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (type === 'image/gif') return ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'));
  return type === 'image/webp' && bytes.length >= 12 && bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP';
}
async function bytes(response, maximum, signal, transfer) {
  const length = response.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maximum)) { void response.body?.cancel().catch(() => {}); fail(); }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader(), chunks = []; let size = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    while (true) {
      if (signal.aborted) fail();
      const part = await reader.read();
      if (signal.aborted) fail();
      if (part.done) break;
      size += part.value.byteLength;
      if (transfer) transfer.bytes = size;
      if (size > maximum) fail();
      chunks.push(Buffer.from(part.value));
    }
    return Buffer.concat(chunks, size);
  } catch (error) { abort(); throw error; }
  finally { signal.removeEventListener('abort', abort); reader.releaseLock(); }
}
function cachePut(cache, key, value, until) {
  if (cache.size >= 16) cache.delete(cache.keys().next().value);
  cache.set(key, { value, until });
}
function delivery(payload, count) {
  if (payload?.result !== 'ok' || typeof payload.baseUrl !== 'string' || payload.baseUrl.length > 1024 || /[\\\s%]/.test(payload.baseUrl)) fail();
  let base; try { base = new URL(payload.baseUrl); } catch { fail(); }
  // The provider may return other CDN origins. Those remain unavailable until
  // explicitly reviewed; never fall back to a hardcoded image host.
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash ||
      !(base.hostname === 'uploads.mangadex.org' || /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+mangadex\.network$/.test(base.hostname)) ||
      !/^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]*$/.test(base.pathname)) fail();
  const chapter = payload.chapter;
  if (!chapter || !/^[a-f0-9]{32}$/.test(chapter.hash) || !Array.isArray(chapter.data) || !Array.isArray(chapter.dataSaver) ||
      chapter.data.length !== count || chapter.dataSaver.length !== count ||
      [...chapter.data, ...chapter.dataSaver].some(name => typeof name !== 'string' || (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,199}\.(?:jpg|jpeg|png|gif|webp)$/.test(name) || name.includes('..'))) ||
      new Set(chapter.data).size !== count || new Set(chapter.dataSaver).size !== count) fail();
  return { base: base.href.replace(/\/$/, ''), hash: chapter.hash, files: chapter.data };
}
export function createMangaDexReader({ language = 'en', fetchImpl, isBlocked = async () => false,
  now = Date.now, logger = console, timeoutMs = 8000 } = {}) {
  if (!['en', 'ar'].includes(language) || typeof isBlocked !== 'function' || typeof now !== 'function' ||
      (fetchImpl !== undefined && typeof fetchImpl !== 'function') || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 8000)
    throw new TypeError('Invalid MangaDex reader configuration.');
  const fetcher = fetchImpl || createPinnedReaderTransport(false), limits = limitsFor(fetchImpl);
  const prefix = `md-${language}-`, source = `mangadex-${language}`;
  const metadataCache = new Map(), homeCache = new Map(), reportJobs = new Set();
  let closing = false;
  const native = id => { if (typeof id !== 'string' || !id.startsWith(prefix) || !UUID.test(id.slice(prefix.length))) fail('reader_not_found'); return id.slice(prefix.length); };
  const blocked = async scope => {
    try { const result = await isBlocked({ mangaId: scope.mangaId || null, chapterId: scope.chapterId || null, groupIds: scope.groupIds || [], language }); if (typeof result !== 'boolean') fail(); return result; }
    catch { fail(); }
  };
  const allowed = async scope => { if (await blocked(scope)) fail('reader_not_found'); };
  async function acquire(atHome) {
    if (limits.waiting >= 12 || limits.cooldown > now()) fail('reader_busy');
    limits.waiting++; const deadline = Date.now() + timeoutMs;
    try {
      while (limits.active >= 2) { if (Date.now() >= deadline) fail('reader_busy'); await delay(Math.min(10, deadline - Date.now())); }
      limits.active++;
      try {
        const current = now();
        if (limits.cooldown > current) fail('reader_busy');
        const wait = Math.max(0, limits.next - current);
        if (Date.now() + wait >= deadline) fail('reader_busy');
        limits.next = Math.max(current, limits.next) + 250;
        if (wait) await delay(wait);
        if (Date.now() >= deadline) fail('reader_busy');
        if (limits.cooldown > now()) fail('reader_busy');
        if (atHome) {
          limits.atHome = limits.atHome.filter(time => time > now() - 60000);
          if (limits.atHome.length >= 40) fail('reader_busy');
          limits.atHome.push(now());
        }
      } catch (error) { limits.active--; throw error; }
    } finally { limits.waiting--; }
  }
  async function request(url, { image = false, report, atHome = false, diagnostic, transfer } = {}) {
    await acquire(atHome);
    const controller = new AbortController(); let timer, response;
    try {
      return await Promise.race([
        new Promise((_, reject) => { timer = setTimeout(() => { if (diagnostic) diagnostic.timeout = true; controller.abort(); reject(new MangaReaderError('reader_public_unavailable')); }, timeoutMs); }),
        (async () => {
          const headers = new Headers({ 'User-Agent': 'Streamio-MangaReader/1.0', Accept: image ? 'image/png,image/jpeg,image/webp,image/gif' : 'application/json' });
          if (report) headers.set('Content-Type', 'application/json');
          response = await fetcher(url, { method: report ? 'POST' : 'GET', headers, signal: controller.signal, redirect: 'manual', ...(report ? { body: JSON.stringify(report) } : {}) });
          if (transfer) transfer.cached = (response.headers.get('x-cache') || '').startsWith('HIT');
          if (diagnostic) diagnostic.status = response.status;
          if (controller.signal.aborted) { void response.body?.cancel().catch(() => {}); fail(); }
          if (response.status === 429 || response.status === 403) {
            const retry = response.headers.get('retry-after'), reset = Number(response.headers.get('x-ratelimit-retry-after')) * 1000;
            const retryTime = retry && /^\d+$/.test(retry) ? now() + Number(retry) * 1000 : Date.parse(retry || '');
            limits.cooldown = Math.max(limits.cooldown, now() + 60000, Number.isFinite(retryTime) ? retryTime : 0, Number.isFinite(reset) ? reset : 0);
            void response.body?.cancel().catch(() => {}); fail('reader_busy');
          }
          if (!response.ok || response.status >= 300) { void response.body?.cancel().catch(() => {}); fail(response.status === 404 ? 'reader_not_found' : 'reader_public_unavailable'); }
          const body = await bytes(response, image ? 8 * 1024 * 1024 : 2 * 1024 * 1024, controller.signal, transfer);
          if (image) {
            const contentType = (response.headers.get('content-type') || '').split(';')[0].toLowerCase();
            if (!raster(body, contentType)) fail();
            return { bytes: body, contentType, cached: (response.headers.get('x-cache') || '').startsWith('HIT') };
          }
          if (report) return null;
          if (!(response.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) fail();
          let payload; try { payload = JSON.parse(body); } catch { fail(); }
          if (payload?.result !== 'ok') fail();
          return payload;
        })(),
      ]);
    } catch (error) { if (error instanceof MangaReaderError) throw error; fail(); }
    finally { clearTimeout(timer); controller.abort(); limits.active--; }
  }
  function reserveReport() {
    // Reserve before image delivery: a stalled reporting service must not create
    // an unbounded backlog or permit images whose report cannot be retained.
    if (limits.pendingReports >= MAX_PENDING_REPORTS) fail('reader_busy');
    limits.pendingReports++;
    let finish;
    const owned = new Promise(resolve => { finish = resolve; });
    reportJobs.add(owned);
    return payload => {
      // Serial across both languages. Queued reports hold no content slot; the
      // one active report still uses the shared two-request/four-per-second budget.
      limits.reportTail = limits.reportTail.then(async () => {
        const diagnostic = { timeout: false };
        try { await request(REPORT, { report: payload, diagnostic }); }
        catch (error) {
          const code = ['reader_busy', 'reader_not_found'].includes(error?.code) ? error.code : 'reader_public_unavailable';
          try { logger.warn?.(JSON.stringify({ surface: 'manga', event: 'mangadex_report_failed', code, ...diagnostic })); }
          catch { /* A failed diagnostic sink must not leak a rejection or capacity. */ }
        } finally {
          limits.pendingReports--;
          reportJobs.delete(owned);
          finish();
        }
      });
    };
  }
  const api = (path, params = []) => API + path + (params.length ? '?' + new URLSearchParams(params) : '');
  async function cached(key, url) {
    const current = metadataCache.get(key);
    if (current && current.until > now()) return current.value;
    const payload = await request(url); cachePut(metadataCache, key, payload, now() + 30000); return payload;
  }
  function entity(value, type, id) {
    if (!value || value.type !== type || !UUID.test(value.id) || (id && value.id !== id) || !value.attributes || typeof value.attributes !== 'object') fail();
    return value;
  }
  function chapter(value, expected, mangaId) {
    entity(value, 'chapter', expected);
    if (!Array.isArray(value.relationships) || value.relationships.length > 32) fail();
    const mangas = value.relationships.filter(x => x.type === 'manga'), groups = value.relationships.filter(x => x.type === 'scanlation_group');
    if (mangas.length !== 1 || !UUID.test(mangas[0].id) || (mangaId && mangas[0].id !== mangaId) || groups.some(x => !UUID.test(x.id)) || new Set(groups.map(x => x.id)).size !== groups.length) fail();
    const a = value.attributes;
    if (a.translatedLanguage !== language) fail();
    if (a.externalUrl !== null || a.isUnavailable === true || !Number.isInteger(a.pages) || a.pages < 1 || a.pages > 10000) return null;
    if (a.isUnavailable !== undefined && typeof a.isUnavailable !== 'boolean') fail();
    return { value, mangaId: mangas[0].id, chapterId: value.id, groupIds: groups.map(x => x.id), groups };
  }
  function dto(current) {
    const { value, groups } = current, a = value.attributes;
    const names = groups.map(group => text(group.attributes?.name) || `Group ${group.id}`);
    return { id: prefix + value.id, seriesId: prefix + current.mangaId,
      title: text(a.title) || (text(a.chapter) ? `Chapter ${text(a.chapter)}` : 'Chapter'), number: text(a.chapter) || null,
      pageCount: a.pages, page: 1, completed: false, source, language, direction: language === 'ar' ? 'rtl' : 'ltr',
      downloadable: false, pageDelivery: 'proxy', sourceUrl: `https://mangadex.org/chapter/${value.id}`,
      attribution: ['MangaDex', ...names].join(' · '), creators: names,
      groups: groups.map((group, index) => ({ id: group.id, name: names[index], url: `https://mangadex.org/group/${group.id}` })),
      mangaDex: { mangaId: current.mangaId, chapterId: current.chapterId, groupIds: current.groupIds, language },
      license: 'Available through MangaDex under its API usage policy; availability may change.', policyUrl: POLICY };
  }
  async function manga(who, id) {
    account(who); await allowed({ mangaId: id });
    const result = entity((await cached('m:' + id, api('/manga/' + id))).data, 'manga', id);
    if (!['safe', 'suggestive'].includes(result.attributes.contentRating)) fail('reader_not_found');
    await allowed({ mangaId: id }); return result;
  }
  async function currentChapter(who, id, expectedManga) {
    account(who); await allowed({ chapterId: id, ...(expectedManga ? { mangaId: expectedManga } : {}) });
    const result = chapter((await cached('c:' + id, api('/chapter/' + id, [['includes[]', 'scanlation_group']]))).data, id, expectedManga);
    if (!result) fail('reader_not_found');
    await allowed(result); await manga(who, result.mangaId); await allowed(result); return result;
  }
  function collection(payload, page) {
    if (!Array.isArray(payload.data) || payload.data.length > Math.min(24, 10000 - (page - 1) * 24) || payload.offset !== (page - 1) * 24 || payload.limit !== Math.min(24, 10000 - (page - 1) * 24) ||
        !Number.isInteger(payload.total) || payload.total < 0 || new Set(payload.data.map(x => x?.id)).size !== payload.data.length) fail();
    return { page, hasNextPage: page * 24 < Math.min(10000, payload.total) };
  }
  const raw = {
    source, progressScope: `public:mangadex:${language}:v1`, localProgressOnly: true,
    close() { closing = true; },
    async settle() { while (reportJobs.size) await Promise.all([...reportJobs]); },
    async status(who) { account(who); await allowed({}); return { available: true, source, name: `MangaDex · ${language === 'ar' ? 'Arabic' : 'English'}` }; },
    async series(who, { q = '', page = 1 } = {}) {
      account(who); await allowed({}); page = positive(page, 417);
      if (typeof q !== 'string' || q.length > 100 || /[\u0000-\u001f\u007f]/.test(q)) fail('reader_invalid_request');
      const params = [['limit', String(Math.min(24, 10000 - (page - 1) * 24))], ['offset', String((page - 1) * 24)], ['availableTranslatedLanguage[]', language], ['contentRating[]', 'safe'], ['contentRating[]', 'suggestive']];
      if (q.trim()) params.push(['title', q.trim()]);
      const payload = await request(api('/manga', params)), result = collection(payload, page), items = [];
      for (const item of payload.data) {
        entity(item, 'manga'); if (!['safe', 'suggestive'].includes(item.attributes.contentRating) || await blocked({ mangaId: item.id })) continue;
        items.push({ id: prefix + item.id, title: text(item.attributes.title?.[language] || item.attributes.title?.en || Object.values(item.attributes.title || {})[0]) || 'Untitled manga',
          description: text(item.attributes.description?.[language] || item.attributes.description?.en, 2000), source,
          sourceUrl: `https://mangadex.org/title/${item.id}`, attribution: 'MangaDex', policyUrl: POLICY });
      }
      return { ...result, items, incomplete: items.length !== payload.data.length };
    },
    async books(who, id, { page = 1 } = {}) {
      account(who); const mangaId = native(id); page = positive(page, 417); await manga(who, mangaId);
      const params = [['limit', String(Math.min(24, 10000 - (page - 1) * 24))], ['offset', String((page - 1) * 24)], ['translatedLanguage[]', language], ['includes[]', 'scanlation_group'], ['order[volume]', 'asc'], ['order[chapter]', 'asc'], ['includeExternalUrl', '0']];
      const payload = await request(api(`/manga/${mangaId}/feed`, params)), result = collection(payload, page), items = [];
      for (const value of payload.data) { const current = chapter(value, undefined, mangaId); if (!current || await blocked(current)) continue; items.push(dto(current)); }
      await allowed({ mangaId }); return { ...result, items, incomplete: items.length !== payload.data.length };
    },
    async book(who, id) { account(who); return dto(await currentChapter(who, native(id))); },
    async firstBook(who, id) { return (await raw.books(who, id)).items[0] || null; },
    async neighbors(who, id) {
      account(who); const current = await currentChapter(who, native(id));
      const params = [['translatedLanguage[]', language], ...current.groupIds.map(group => ['groups[]', group])];
      const payload = await request(api(`/manga/${current.mangaId}/aggregate`, params));
      if (!payload.volumes || typeof payload.volumes !== 'object' || Array.isArray(payload.volumes)) fail();
      const rows = [], seen = new Set();
      const orderNumber = value => { if (value === 'none') return 0; if (typeof value !== 'string' || !/^\d{1,6}(?:\.\d{1,6})?$/.test(value)) fail(); return Number(value); };
      for (const volume of Object.values(payload.volumes)) {
        if (!volume?.chapters || typeof volume.chapters !== 'object' || Array.isArray(volume.chapters)) fail();
        const volumeNumber = orderNumber(volume.volume);
        for (const entry of Object.values(volume.chapters)) {
          if (!entry || !UUID.test(entry.id) || !Array.isArray(entry.others) || entry.others.length > 100 || entry.others.some(other => !UUID.test(other))) fail();
          const ids = [entry.id, ...entry.others];
          if (ids.some(value => seen.has(value)) || new Set(ids).size !== ids.length) fail();
          ids.forEach(value => seen.add(value));
          rows.push({ ids, volume: volumeNumber, chapter: orderNumber(entry.chapter) });
          if (rows.length > 10000 || seen.size > 10000) fail();
        }
      }
      rows.sort((a, b) => a.volume - b.volume || a.chapter - b.chapter);
      const index = rows.findIndex(row => row.ids.includes(current.chapterId));
      if (index < 0) fail();
      const neighbor = async row => {
        if (!row) return null;
        try {
          const candidate = await currentChapter(who, row.ids[0], current.mangaId);
          if (current.groupIds.length && !candidate.groupIds.some(group => current.groupIds.includes(group))) fail();
          if (!current.groupIds.length && candidate.groupIds.length) fail();
          return dto(candidate);
        } catch (error) { if (error instanceof MangaReaderError && error.code === 'reader_not_found') return null; throw error; }
      };
      const previous = await neighbor(rows[index - 1]), next = await neighbor(rows[index + 1]);
      await allowed(current); return { previous, next };
    },
    async page(who, id, number) {
      account(who); const current = await currentChapter(who, native(id)); number = positive(number);
      if (number > current.value.attributes.pages) fail('reader_not_found');
      const key = current.chapterId, cachedHome = homeCache.get(key);
      let entry;
      if (cachedHome && cachedHome.until > now() && cachedHome.value.files.length === current.value.attributes.pages) entry = cachedHome.value;
      else {
        entry = delivery(await request(api('/at-home/server/' + key), { atHome: true }), current.value.attributes.pages);
        cachePut(homeCache, key, entry, now() + 60000);
      }
      await allowed(current);
      // Closing seals image admission even when an abandoned HTTP request is
      // still resolving metadata. Existing image/report reservations drain.
      if (closing) fail('reader_busy');
      const report = new URL(entry.base).hostname !== 'uploads.mangadex.org' ? reserveReport() : null;
      const url = `${entry.base}/data/${entry.hash}/${entry.files[number - 1]}`, started = Date.now();
      const transfer = { bytes: 0, cached: false };
      let result, failure;
      try { result = await request(url, { image: true, transfer }); } catch (error) { failure = error; homeCache.delete(key); }
      if (report) report({ url, success: !failure, cached: transfer.cached, bytes: transfer.bytes, duration: Date.now() - started });
      if (failure) throw failure;
      await allowed(current);
      return { bytes: result.bytes, contentType: result.contentType };
    },
  };
  return raw;
}
