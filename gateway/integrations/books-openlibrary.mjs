import { providerFetch } from '../provider-policy.mjs';
// Small, on-demand catalogue adapter. Reading-log trends and ratings never grant content access.
const API = 'https://openlibrary.org';
const FIELDS = 'key,title,author_name,cover_i,cover_edition_key,ratings_average,ratings_count,language';
const WORK = /^\/works\/(OL[1-9]\d{0,11}W)$/;
const EDITION = /^OL[1-9]\d{0,11}M$/;
const text = (value, max) => typeof value === 'string' ? value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
export function mapOpenLibrary(rows, limit = 12) {
  if (!Array.isArray(rows)) return [];
  const seen = new Set();
  return rows.slice(0, limit).flatMap(record => {
    const work = typeof record?.key === 'string' && record.key.match(WORK)?.[1];
    const title = text(record?.title, 300);
    if (!work || !title || seen.has(work)) return [];
    seen.add(work);
    const sourceUrl = `${API}/works/${work}`;
    const average = record.ratings_average, count = record.ratings_count;
    const rating = Number.isFinite(average) && average >= 1 && average <= 5 && Number.isSafeInteger(count) && count > 0 && count <= 1e9
      ? { average, count, outOf: 5, source: 'Open Library' } : null;
    const languages = Array.isArray(record.language) ? record.language : [];
    const languageCode = languages.length === 1 ? ({ eng: 'en', ara: 'ar' })[languages[0]] || '' : '';
    return [{
      id: `ol-${work}`, providerId: 'openlibrary', provider: 'Open Library', providerRecordId: work,
      title, authors: Array.isArray(record.author_name) ? record.author_name.slice(0, 6).map(x => text(x, 100)).filter(Boolean).join('; ').slice(0, 300) : '',
      description: '', language: languageCode === 'en' ? 'English' : languageCode === 'ar' ? 'Arabic' : languages.length > 1 ? 'Multiple languages' : 'Unknown', languageCode,
      format: 'Catalogue', accessType: 'metadata_only', availability: 'source_status_unknown', availabilityScore: 0.1,
      sourceUrl, readUrl: sourceUrl, downloadUrl: null, license: null,
      rightsNote: 'Catalogue record only. Check the source for editions, access requirements and rights. Ratings describe the work across editions.',
      coverId: Number.isSafeInteger(record.cover_i) && record.cover_i > 0 ? record.cover_i : null,
      coverEditionId: typeof record.cover_edition_key === 'string' && EDITION.test(record.cover_edition_key) ? record.cover_edition_key : null,
      rating,
    }];
  });
}

async function boundedJson(response) {
  if (!response.ok) throw new Error('openlibrary_unavailable');
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) throw new Error('openlibrary_non_json');
  const maximum = 256 * 1024;
  if (Number(response.headers.get('content-length')) > maximum) throw new Error('openlibrary_too_large');
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maximum) throw new Error('openlibrary_too_large');
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
}

export function createOpenLibrary({ enabled = process.env.BOOKS_OPENLIBRARY_ENABLED === 'true',
  contact = process.env.BOOKS_OPENLIBRARY_CONTACT || '', fetchImpl = providerFetch, now = Date.now, timeoutMs = 5000,
  minIntervalMs = 1000, acquire = () => () => {}, trendingTtlMs = 3600_000, staleTtlMs = 86400_000, searchTtlMs = 300_000 } = {}) {
  const contactEmail = typeof contact === 'string' ? contact.trim() : '';
  const activeProvider = enabled === true && contactEmail.length <= 254 && /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,63}$/.test(contactEmail);
  const cache = new Map(), inflight = new Map();
  let active = false, nextRequestAt = 0;
  async function request(path, kind, extract) {
    const cached = cache.get(path), current = now();
    if (cached && cached.expires > current) return { ...cached, stale: false };
    if (inflight.has(path)) return inflight.get(path);
    const fallback = () => {
      if (kind === 'trending' && cached && current - cached.fetched < staleTtlMs) return { ...cached, stale: true };
      throw new Error('provider_rate_limited');
    };
    if (active || current < nextRequestAt) return fallback();
    const releaseSlot = acquire();
    if (!releaseSlot) return fallback();
    active = true; nextRequestAt = current + Math.max(1000, minIntervalMs);
    const task = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(`${API}${path}`, { method: 'GET', redirect: 'error', signal: controller.signal,
          headers: { Accept: 'application/json', 'User-Agent': `StreamioMXBooks/1.5 (${contactEmail})`, From: contactEmail } });
        if (response.status === 429 || response.status === 503) {
          const retry = response.headers.get('retry-after');
          const delay = /^\d+$/.test(retry || '') ? Number(retry) * 1000 : Date.parse(retry || '') - now();
          nextRequestAt = now() + Math.min(86400_000, Math.max(60_000, Number.isFinite(delay) ? delay : 60_000));
        }
        const rows = extract(await boundedJson(response));
        if (!Array.isArray(rows)) throw new Error('openlibrary_invalid');
        const results = mapOpenLibrary(rows, kind === 'trending' ? 12 : 8);
        if (rows.length && !results.length) throw new Error('openlibrary_invalid');
        const value = { results, fetched: now(), expires: now() + (kind === 'trending' ? trendingTtlMs : searchTtlMs) };
        cache.delete(path); cache.set(path, value);
        if (cache.size > 40) {
          const oldestSearch = [...cache.keys()].find(key => !key.startsWith('/trending/'));
          cache.delete(oldestSearch || cache.keys().next().value);
        }
        return { ...value, stale: false };
      } catch (error) {
        nextRequestAt = Math.max(nextRequestAt, now() + 60_000);
        if (kind === 'trending' && cached && now() - cached.fetched < staleTtlMs) return { ...cached, stale: true };
        throw error;
      } finally { controller.abort(); clearTimeout(timer); active = false; releaseSlot(); inflight.delete(path); }
    })();
    inflight.set(path, task);
    return task;
  }
  async function trending() {
    const envelope = { source: 'Open Library', sourceUrl: `${API}/trending/daily`, period: 'daily' };
    if (!activeProvider) return { ...envelope, status: 'disabled', results: [], fetchedAt: null, stale: false };
    try {
      const result = await request(`/trending/daily.json?${new URLSearchParams({ limit: '12', fields: FIELDS })}`, 'trending', payload => payload?.works);
      return { ...envelope, status: 'ok', results: result.results, fetchedAt: new Date(result.fetched).toISOString(), stale: result.stale };
    } catch { return { ...envelope, status: 'unavailable', results: [], fetchedAt: null, stale: false }; }
  }
  async function search(query, field = 'title', language = 'all') {
    if (!activeProvider) throw new Error('provider_not_enabled');
    const params = new URLSearchParams({ [field === 'author' ? 'author' : 'title']: query.slice(0, 80), limit: '8', fields: FIELDS });
    if (language === 'en' || language === 'ar') params.set('language', language === 'ar' ? 'ara' : 'eng');
    const value = await request(`/search.json?${params}`, 'search', payload => payload?.docs);
    return value.results;
  }
  return Object.freeze({ enabled: activeProvider, trending, search });
}
