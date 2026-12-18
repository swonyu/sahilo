import express from 'express';
import { randomBytes } from 'node:crypto';
import { requestPdf } from './books.mjs';

const MiB = 1024 * 1024;
export const PUBLIC_READING_LIMITS = Object.freeze({ file: 64 * MiB, metadata: 2 * MiB, range: 4 * MiB, token: 80 * MiB, lifetime: 10 * 60000 });
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const itemId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}$/.test(value);
const text = value => typeof value === 'string' ? value : Array.isArray(value) ? value.filter(v => typeof v === 'string').join(', ') : '';
const truthy = value => value === true || value === 1 || value === 'true' || value === '1';
const fileName = value => typeof value === 'string' && value.length <= 255 && value.length > 0 &&
  !/[^\x20-\x7e\x80-\uffff]|[/\\:]/.test(value) && value !== '.' && value !== '..';
const readingFile = name => /\.(pdf|epub|cbz|cbr)$/i.test(name);

export function publicLicense(value) {
  const values = Array.isArray(value) ? value : [value];
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    try {
      const url = new URL(raw);
      if (!['http:', 'https:'].includes(url.protocol) || !['creativecommons.org', 'www.creativecommons.org'].includes(url.hostname) || url.port || url.username || url.password || url.search || url.hash) continue;
      const pd = /^\/publicdomain\/(zero|mark)\/1\.0\/?$/.exec(url.pathname);
      const cc = /^\/licenses\/(by(?:-nc)?(?:-sa|-nd)?|by-sa|by-nd)\/(1\.0|2\.0|2\.5|3\.0|4\.0)\/?$/.exec(url.pathname);
      if (pd || cc) return { url: 'https://creativecommons.org' + url.pathname, label: pd ? (pd[1] === 'zero' ? 'CC0 1.0' : 'Public Domain Mark 1.0') : 'CC ' + cc[1].toUpperCase() + ' ' + cc[2] };
    } catch { /* An unrecognized license never makes an item downloadable. */ }
  }
  return null;
}

export function allowedArchiveUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash &&
      (url.hostname === 'archive.org' || /^(?:ia|dn)\d+\.(?:us|eu|ca)\.archive\.org$/.test(url.hostname)) ? url : null;
  } catch { return null; }
}

export function archiveManifest(id, data) {
  const meta = data?.metadata;
  const license = publicLicense(meta?.licenseurl);
  const collection = text(meta?.collection).toLowerCase();
  if (!itemId(id) || meta?.identifier !== id || meta.mediatype !== 'texts' || !license ||
      truthy(data.is_dark) || truthy(data.is_restricted) || truthy(meta['access-restricted-item']) || truthy(meta.noindex) ||
      /(?:^|[,\s])(inlibrary|printdisabled|borrowable|restricted|dark)(?:$|[,\s])/.test(collection)) {
    throw fail('This item does not declare an unrestricted public-domain or Creative Commons reading edition.', 422);
  }
  if (!Array.isArray(data.files) || data.files.length > 1000) throw fail('This edition has too many files for browser transfer.', 422);
  if (typeof data.server !== 'string' || !/^(?:ia|dn)\d+\.(?:us|eu|ca)\.archive\.org$/.test(data.server) ||
      data.dir !== '/' + String(data.dir).split('/')[1] + '/items/' + id || !/^\/\d{1,3}\/items\//.test(data.dir)) {
    throw fail('The archive has not supplied a supported HTTPS file host.', 422);
  }
  const files = data.files.flatMap(file => {
    const size = Number(file?.size);
    if (!fileName(file?.name) || !Number.isSafeInteger(size) || size < 0 || size > 8 * 1024 * MiB ||
        !/^[a-f0-9]{40}$/i.test(file.sha1 || '') || truthy(file.private) || truthy(file.restricted)) return [];
    return [{ name: file.name, size, sha1: file.sha1.toLowerCase() }];
  });
  if (new Set(files.map(file => file.name)).size !== files.length) throw fail('The archive file list is ambiguous.', 422);
  const torrent = files.find(file => file.name === id + '_archive.torrent' && file.size > 0 && file.size <= PUBLIC_READING_LIMITS.metadata);
  if (!torrent) throw fail('No bounded public torrent metadata is available for this edition.', 422);
  const candidates = files.filter(file => readingFile(file.name) && file.size > 0);
  if (!candidates.length) throw fail('This edition has no PDF, EPUB, CBZ or CBR files.', 422);
  return { id, title: text(meta.title).slice(0, 300) || id, creator: text(meta.creator).slice(0, 300),
    sourceUrl: 'https://archive.org/details/' + id, license, files, torrent,
    base: 'https://' + data.server + data.dir + '/', candidates };
}

async function bytesFrom(url, { transport, signal, maximum, expected, range }) {
  if (!allowedArchiveUrl(url)) throw fail('Unsupported archive file host.', 422);
  // requestPdf resolves all IPv4 addresses, rejects non-public results, pins the vetted
  // address on this socket, and disables connection reuse. Redirects are never followed.
  const response = await transport(new URL(url), { signal, range });
  try {
    if (response.statusCode !== (range ? 206 : 200) || response.headers['content-encoding'] ||
        (range && response.headers['content-range'] !== `bytes ${range.start}-${range.end}/${range.total}`)) {
      throw fail('The archive file is unavailable or its range changed. Inspect the edition again.', 502);
    }
    const length = response.headers['content-length'];
    if (length !== undefined && (!/^\d+$/.test(String(length)) || Number(length) > maximum || (expected !== undefined && Number(length) !== expected))) {
      throw fail('The archive response exceeded the allowed size.', 502);
    }
    const chunks = []; let size = 0;
    for await (const chunk of response) {
      signal.throwIfAborted(); size += chunk.length;
      if (size > maximum || (expected !== undefined && size > expected)) throw fail('The archive response exceeded the allowed size.', 502);
      chunks.push(chunk);
    }
    if (expected !== undefined && size !== expected) throw fail('The archive transfer ended early.', 502);
    return Buffer.concat(chunks, size);
  } finally { response.destroy(); }
}

export function mountPublicReading(app, { requireAuth, originCheck, transport = requestPdf, now = Date.now } = {}) {
  const tokens = new Map(), accounts = new Map();
  let active = 0, globalWindow = now(), globalBytes = 0;
  const json = express.json({ limit: '4kb', strict: true });
  const metadata = async (id, signal) => {
    const raw = await bytesFrom('https://archive.org/metadata/' + id, { transport, signal, maximum: PUBLIC_READING_LIMITS.metadata });
    let data; try { data = JSON.parse(raw.toString('utf8')); } catch { throw fail('The archive returned unreadable metadata.', 502); }
    return archiveManifest(id, data);
  };
  function prune() {
    for (const [key, entry] of tokens) if (entry.expires <= now()) tokens.delete(key);
    for (const [key, entry] of accounts) if (entry.until <= now() && !entry.active) accounts.delete(key);
    if (now() - globalWindow >= PUBLIC_READING_LIMITS.lifetime) { globalWindow = now(); globalBytes = 0; }
  }
  function session(req) {
    const entry = tokens.get(req.body?.token);
    if (!entry || entry.owner !== req.auth.accountId || entry.expires <= now()) throw fail('Inspect the edition again; this download session expired.', 410);
    return entry;
  }
  async function refresh(entry, signal) {
    const fresh = await metadata(entry.manifest.id, signal);
    if (fresh.license.url !== entry.manifest.license.url || JSON.stringify(fresh.files) !== JSON.stringify(entry.manifest.files)) {
      tokens.delete(entry.token); throw fail('The edition changed. Inspect its files again before downloading.', 409);
    }
    entry.manifest = fresh; entry.checkedAt = now();
  }
  const route = (path, action) => app.post('/reading-public/' + path, requireAuth, originCheck, json, async (req, res) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    const owner = req.auth?.accountId;
    if (!owner || req.headers['x-streamio-account'] !== owner) return res.status(409).json({ message: 'Your account changed. Close downloads and reopen them.' });
    prune();
    if (!accounts.has(owner)) {
      if (accounts.size >= 1000) return res.status(503).json({ message: 'Public downloads are busy. Try again shortly.' });
      accounts.set(owner, { until: now() + PUBLIC_READING_LIMITS.lifetime, active: false, requests: 0, searches: 0, bytes: 0 });
    }
    const budget = accounts.get(owner);
    if (budget.active || active >= 8 || ++budget.requests > 800 || (path !== 'range' && ++budget.searches > 30)) {
      return res.status(429).set('Retry-After', '60').json({ message: 'Please wait before starting another public archive request.' });
    }
    budget.active = true; active++;
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 30000);
    const abort = () => { if (!res.writableFinished) controller.abort(); };
    res.once('close', abort);
    try { await action(req, res, controller.signal, budget); }
    catch (error) {
      if (!res.headersSent && !res.destroyed) res.status(error.status || 502).json({ message: error.status ? error.message : 'The public archive did not respond in time. Please retry.' });
    } finally { clearTimeout(timer); res.off('close', abort); budget.active = false; active--; }
  });
  route('search', async (req, res, signal) => {
    const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    if (query.length < 2 || query.length > 100 || !['books', 'manga'].includes(req.body.kind)) throw fail('Enter a title between 2 and 100 characters.');
    const words = query.match(/[\p{L}\p{N}]+/gu)?.slice(0, 12);
    if (!words?.length) throw fail('Enter words from a title.');
    const q = 'mediatype:texts AND title:(' + words.map(word => '"' + word + '"').join(' AND ') + ')' +
      ' AND licenseurl:(*publicdomain* OR *licenses*) AND -collection:inlibrary AND -collection:printdisabled' +
      (req.body.kind === 'manga' ? ' AND (subject:manga OR subject:comics OR title:manga OR collection:comics)' : '');
    const url = new URL('https://archive.org/advancedsearch.php');
    for (const [key, value] of Object.entries({ q, output: 'json', rows: '20', page: '1' })) url.searchParams.set(key, value);
    for (const field of ['identifier', 'title', 'creator', 'licenseurl']) url.searchParams.append('fl[]', field);
    const raw = await bytesFrom(url, { transport, signal, maximum: 256 * 1024 });
    const result = JSON.parse(raw.toString('utf8'));
    if (!Array.isArray(result?.response?.docs)) throw fail('The archive search is unavailable. Please try again.', 502);
    const items = result.response.docs.slice(0, 20).flatMap(doc => {
      const license = publicLicense(doc.licenseurl);
      return itemId(doc.identifier) && license ? [{ id: doc.identifier, title: text(doc.title).slice(0, 300) || doc.identifier,
        creator: text(doc.creator).slice(0, 300), license, sourceUrl: 'https://archive.org/details/' + doc.identifier }] : [];
    });
    res.json({ items });
  });
  route('inspect', async (req, res, signal) => {
    if (!itemId(req.body?.id)) throw fail('Invalid archive item.');
    if (tokens.size >= 96) throw fail('Public downloads are busy. Try again shortly.', 503);
    for (const [key, value] of tokens) if (value.owner === req.auth.accountId) tokens.delete(key);
    const manifest = await metadata(req.body.id, signal), token = randomBytes(24).toString('hex');
    tokens.set(token, { owner: req.auth.accountId, manifest, token, expires: now() + PUBLIC_READING_LIMITS.lifetime, checkedAt: now(), bytes: 0 });
    const visible = { ...manifest };
    delete visible.base;
    delete visible.candidates;
    res.json({ ...visible, token, expiresAt: now() + PUBLIC_READING_LIMITS.lifetime, maximumFile: PUBLIC_READING_LIMITS.file });
  });
  route('refresh', async (req, res, signal) => {
    const entry = session(req); await refresh(entry, signal); res.json({ ready: true });
  });
  route('range', async (req, res, signal, budget) => {
    const entry = session(req), { name, start, length } = req.body;
    const file = entry.manifest.files.find(row => row.name === name);
    if (!file || !Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || length < 1 || length > PUBLIC_READING_LIMITS.range || start + length > file.size) throw fail('Invalid archive file range.');
    if (entry.bytes + length > PUBLIC_READING_LIMITS.token || budget.bytes + length > 160 * MiB || globalBytes + length > 512 * MiB) throw fail('The public transfer allowance is used. Please retry later.', 429);
    if (now() - entry.checkedAt > 60000) await refresh(entry, signal);
    // Charge before requesting bytes, including failed/aborted requests.
    entry.bytes += length; budget.bytes += length; globalBytes += length;
    const range = { start, end: start + length - 1, total: file.size, header: `bytes=${start}-${start + length - 1}` };
    const bytes = await bytesFrom(entry.manifest.base + encodeURIComponent(name), { transport, signal, range, maximum: length, expected: length });
    res.type('application/octet-stream').send(bytes);
  });
  return { close() { tokens.clear(); accounts.clear(); } };
}
