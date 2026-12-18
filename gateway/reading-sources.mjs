import { providerFetch } from './provider-policy.mjs';
import express from 'express';
import { setTimeout as delay } from 'node:timers/promises';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { plainText } from './integrations/news-rss.mjs';

const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false, processEntities: false, trimValues: true });
const validId = value => typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value);
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const sizeBytes = text => {
  const match = /^(\d+(?:\.\d+)?)\s*(Bytes?|[KMGT]iB)$/i.exec(String(text));
  if (!match) return null;
  const power = /^bytes?$/i.test(match[2]) ? 0 : 'KMGT'.indexOf(match[2][0].toUpperCase()) + 1;
  const bytes = Math.round(Number(match[1]) * 1024 ** power);
  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null;
};
function records(xml) {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml) || XMLValidator.validate(xml) !== true) throw fail('The torrent index returned unreadable results. Please retry.', 502);
  const root = parser.parse(xml).rss;
  if (root?.['@_xmlns:nyaa'] !== 'https://nyaa.si/xmlns/nyaa') throw fail('The torrent index returned an unsupported feed.', 502);
  const rows = root?.channel?.item || [], items = [], ids = new Set();
  for (const row of Array.isArray(rows) ? rows : [rows]) {
    // Nyaa's link points to metainfo; guid is the canonical title record.
    const guid = typeof row.guid === 'object' ? row.guid?.['#text'] : row.guid;
    const link = typeof guid === 'string' ? guid : '';
    const id = /^https:\/\/nyaa\.si\/view\/([1-9]\d{0,15})$/.exec(link)?.[1];
    const hash = String(row['nyaa:infoHash'] || '').toLowerCase();
    const seeders = /^\d{1,10}$/.test(row['nyaa:seeders']) ? Number(row['nyaa:seeders']) : null;
    const size = sizeBytes(row['nyaa:size']), title = plainText(row.title, 1000);
    if (!id || row.link !== 'https://nyaa.si/download/' + id + '.torrent' || ids.has(id) || !title || !/^[a-f0-9]{40}$/.test(hash) || seeders === null || size === null) continue;
    ids.add(id); items.push({ id, title, sourceUrl: link, infoHash: hash, seeders, size });
    if (items.length === 75) break;
  }
  if ((Array.isArray(rows) ? rows.length : 1) && !items.length) throw fail('The torrent index returned unsupported records. Please retry.', 502);
  return items;
}

export function mountReadingSources(app, { requireAuth, originCheck, fetchImpl = providerFetch, now = Date.now } = {}) {
  const cache = new Map(), accounts = new Map();
  let active = 0, nextStart = 0;
  async function upstream(url, maximum, signal) {
    if (active >= 2) throw fail('The torrent source is busy. Please retry shortly.', 429);
    active++;
    try {
      const start = Math.max(now(), nextStart); nextStart = start + 1000;
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
      if (start > now()) await delay(start - now(), undefined, { signal: deadline });
      const response = await fetchImpl(url, { signal: deadline, redirect: 'error', headers: { Accept: 'application/rss+xml, application/x-bittorrent' } });
      const chunks = []; let length = 0;
      try {
        if (response.status !== 200 || !response.body) throw fail('The torrent source is unavailable. Please retry.', 502);
        if (new URL(url).pathname.endsWith('.torrent') && (response.headers.get('content-type') || '').split(';')[0] !== 'application/x-bittorrent') throw fail('The source returned invalid torrent metadata.', 502);
        const declared = response.headers.get('content-length');
        if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maximum)) throw fail('The source response exceeds the download limit.', 502);
        for await (const chunk of response.body) {
          deadline.throwIfAborted(); length += chunk.length;
          if (length > maximum) throw fail('The source response exceeds the download limit.', 502);
          chunks.push(chunk);
        }
      } finally { await response.body?.cancel().catch(() => {}); }
      deadline.throwIfAborted(); return Buffer.concat(chunks, length);
    } finally { active--; }
  }
  const json = express.json({ limit: '4kb', strict: true });
  const route = (path, action) => app.post('/reading-sources/' + path, requireAuth, originCheck, json, async (req, res) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    const owner = req.auth?.accountId;
    if (!owner || req.headers['x-streamio-account'] !== owner) return res.status(409).json({ message: 'Your account changed. Close downloads and reopen them.' });
    for (const [key, value] of accounts) if (value.until <= now() && !value.active) accounts.delete(key);
    if (!accounts.has(owner)) {
      if (accounts.size >= 512) return res.status(503).json({ message: 'The reading source is busy. Please retry shortly.' });
      accounts.set(owner, { until: now() + 600000, requests: 0, active: false });
    }
    const budget = accounts.get(owner);
    if (budget.active || ++budget.requests > 30) return res.set('Retry-After', '60').status(429).json({ message: 'Please wait before searching the torrent source again.' });
    budget.active = true;
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 12000);
    const abort = () => { if (!res.writableFinished) controller.abort(); };
    res.once('close', abort);
    try { await action(req, res, controller.signal); }
    catch (error) { if (!res.headersSent && !res.destroyed) res.status(error.status || 502).json({ message: error.status ? error.message : 'The torrent source did not respond in time. Please retry.' }); }
    finally { clearTimeout(timer); res.off('close', abort); budget.active = false; }
  });
  route('search', async (req, res, signal) => {
    const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    const page = req.body?.page;
    if (query.length < 2 || query.length > 100 || /[^\x20-\x7e\x80-\uffff]/.test(query) || !['books', 'manga'].includes(req.body?.kind) || !Number.isInteger(page) || page < 1 || page > 3) throw fail('Enter a title between 2 and 100 characters.');
    for (const [key, value] of cache) if (value.until <= now()) cache.delete(key);
    let result = cache.get(query);
    if (!result && page > 1) throw fail('These results expired. Search for the title again.', 410);
    if (!result) {
      const url = new URL('https://nyaa.si/');
      for (const [key, value] of Object.entries({ page: 'rss', c: '3_0', f: '0', q: query })) url.searchParams.set(key, value);
      const items = records((await upstream(url, 512 * 1024, signal)).toString('utf8'));
      result = { items, until: now() + 120000 };
      if (cache.size >= 32) cache.delete(cache.keys().next().value);
      cache.set(query, result);
    }
    signal.throwIfAborted();
    const start = (page - 1) * 25;
    res.json({ items: result.items.slice(start, start + 25), page, hasNextPage: result.items.length > start + 25 });
  });
  route('torrent', async (req, res, signal) => {
    if (!validId(req.body?.id)) throw fail('Invalid torrent source record.');
    const bytes = await upstream('https://nyaa.si/download/' + req.body.id + '.torrent', 2 * 1024 * 1024, signal);
    if (bytes[0] !== 100 || bytes.at(-1) !== 101) throw fail('The torrent metadata is unavailable. Search again.', 502);
    res.type('application/x-bittorrent').send(bytes);
  });
}
