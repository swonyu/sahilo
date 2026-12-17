import { providerFetch } from '../provider-policy.mjs';
// Open Library explicitly supports direct cover display with attribution:
// https://openlibrary.org/dev/docs/api/covers (reviewed 2026-11-09).
// This identifies editions, not rights to read a book. Never downloads artwork,
// crawls covers, accepts arbitrary URLs, or substitutes anime art for a manga.
import { normalizeTitle } from './manga-aliases.mjs';
const ENDPOINT = 'https://openlibrary.org/search.json';
const MAX_BODY = 1_500_000;
const MAX_BATCH = 8;
const names = item => [...new Set([item.title, ...(item.titles?.alternatives || [])].filter(value => typeof value === 'string' && value.length <= 200))].slice(0, 12);
const editionTitle = value => normalizeTitle(String(value || '').replace(/(?:[,.:\s]+(?:vol(?:ume)?\.?\s*|book\s*|#)\d+(?:\s*[-–]\s*\d+)?)(?:\s*[:\-].*)?$/iu, '').replace(/[,.:\s]+\d+$/u, ''));
const authors = values => new Set((values || []).map(value => normalizeTitle(value).split(' ').filter(Boolean).sort().join(' ')).filter(Boolean));

export function matchCover(item, docs) {
  const wanted = new Set(names(item).map(normalizeTitle));
  const expectedAuthors = authors(item.authors);
  const matches = docs.filter(doc => {
    if (!doc || !Number.isSafeInteger(doc.cover_i) || doc.cover_i < 1 || !/^\/works\/OL\d+W$/.test(doc.key || '')) return false;
    if (!wanted.has(editionTitle(doc.title))) return false;
    const subjects = Array.isArray(doc.subject) ? doc.subject : [];
    if (!subjects.some(subject => /\b(manga|manhwa|manhua)\b/i.test(subject))) return false;
    if (subjects.some(subject => /\b(light novels?|artbooks?|novelization)\b/i.test(subject))) return false;
    const foundAuthors = authors(doc.author_name);
    if (!foundAuthors.size) return false;
    if (expectedAuthors.size && ![...foundAuthors].some(value => expectedAuthors.has(value))) return false;
    return true;
  });
  if (!matches.length) return null;
  // Distinct authors for the same name can indicate an unrelated work. Do not guess.
  if (!expectedAuthors.size) {
    const groups = new Set(matches.map(doc => [...authors(doc.author_name)].sort().join('|')));
    if (groups.size !== 1) return null;
  }
  const doc = matches.find(doc => /(?:vol(?:ume)?\.?\s*|book\s*|#)0?1(?:\D|$)/i.test(doc.title)) || matches[0];
  return { url: `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg?default=false`,
    sourceUrl: `https://openlibrary.org${doc.key}`, attribution: 'Edition cover from Open Library', edition: doc.title };
}

export function createMangaCovers({ fetchImpl = providerFetch, now = () => Date.now(), sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), minIntervalMs = 1200, timeoutMs = 8000 } = {}) {
  const cache = new Map(), inflight = new Map();
  let lastAt = -Infinity, blockedUntil = 0, pending = 0, queue = Promise.resolve();
  const keyFor = item => JSON.stringify([item.id, names(item), item.authors || []]);
  function store(key, value) {
    cache.delete(key); cache.set(key, { value, expires: now() + (value ? 7 * 86400000 : 86400000) });
    while (cache.size > 2000) cache.delete(cache.keys().next().value);
  }
  async function request(items) {
    if (pending >= 4 || now() < blockedUntil) return new Map();
    pending++;
    const job = queue.then(async () => {
      if (now() < blockedUntil) return new Map();
      await sleep(Math.max(0, minIntervalMs - (now() - lastAt)));
      lastAt = now();
      // A single batched search for visible cards, not one request per book.
      const titles = [...new Set(items.flatMap(item => names(item).slice(0, 2)))];
      const quoted = value => '"' + value.replace(/[\\"]/g, '\\$&') + '"';
      const url = new URL(ENDPOINT);
      url.search = new URLSearchParams({ q: `(${titles.map(value => `title:${quoted(value)}`).join(' OR ')}) AND (subject:manga OR subject:manhwa OR subject:manhua)`,
        fields: 'key,title,author_name,cover_i,subject', limit: '100' }).toString();
      const response = await fetchImpl(url.href, { headers: { Accept: 'application/json', 'User-Agent': 'Streamio-MangaCoverLookup/1.0' }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) { if (response.status === 429 || response.status === 403) blockedUntil = now() + 60000; throw Error('Cover source unavailable'); }
      if (Number(response.headers.get('content-length')) > MAX_BODY) { await response.body?.cancel(); throw Error('Cover response too large'); }
      const reader = response.body?.getReader(); if (!reader) throw Error('Missing cover response');
      let bytes = 0; const parts = [];
      for (;;) { const { done, value } = await reader.read(); if (done) break; bytes += value.byteLength;
        if (bytes > MAX_BODY) { await reader.cancel(); throw Error('Cover response too large'); } parts.push(Buffer.from(value)); }
      const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
      if (!Array.isArray(body.docs) || body.docs.length > 100) throw Error('Invalid cover response');
      const result = new Map();
      for (const item of items) { const value = matchCover(item, body.docs); result.set(item.id, value); store(keyFor(item), value); }
      return result;
    });
    queue = job.catch(() => {});
    try { return await job; } catch { return new Map(); } finally { pending--; }
  }
  return {
    async lookup(items) {
      if (!Array.isArray(items) || items.length > MAX_BATCH) throw new TypeError('At most eight catalogue titles are supported');
      const result = {}, fresh = [], waiting = [];
      for (const item of items) {
        const key = keyFor(item), saved = cache.get(key);
        if (saved && saved.expires > now()) result[item.id] = saved.value;
        else if (inflight.has(key)) waiting.push(inflight.get(key).then(value => { result[item.id] = value; }));
        else fresh.push(item);
      }
      if (fresh.length) {
        const job = request(fresh);
        for (const item of fresh) {
          const key = keyFor(item);
          const promise = job.then(values => values.get(item.id) || null).finally(() => inflight.delete(key));
          inflight.set(key, promise); waiting.push(promise.then(value => { result[item.id] = value; }));
        }
      }
      await Promise.all(waiting); return result;
    },
  };
}
