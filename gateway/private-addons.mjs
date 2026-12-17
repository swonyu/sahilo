// Optional server-side shared add-on transport. No client-selected upstream URL.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { open, mkdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname } from 'node:path';
import { isIP } from 'node:net';
import { publicIPv4 } from './books.mjs';
import { createPinnedReaderTransport, readReaderResponseBytes } from './integrations/manga-reader.mjs';

export const PRIVATE_ADDON_PREFIX = '/site-addon-resource/';
export const PRIVATE_ADDON_LIMITS = Object.freeze({ bytes: 2 * 1024 * 1024, timeoutMs: 8000, concurrent: 8, perAccount: 4, perMinute: 120 });
const resources = new Set(['catalog', 'meta', 'stream', 'subtitles']);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hash = value => createHash('sha256').update(value).digest('hex');
class AddonError extends Error {
  constructor(code = 'addon_unavailable', status = 502) { super(code); this.code = code; this.status = status; }
}
const fail = (code, status) => { throw new AddonError(code, status); };
const invalid = () => fail('addon_invalid_request', 400);

async function privateKey(filename) {
  await mkdir(dirname(filename), { recursive: true, mode: 0o700 });
  let handle;
  try {
    handle = await open(filename, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    await handle.writeFile(randomBytes(32));
    await handle.sync();
  } catch (error) { if (error.code !== 'EEXIST') throw new AddonError(); }
  finally { await handle?.close(); }
  try {
    handle = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== 32 || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) throw new AddonError();
    return await handle.readFile();
  } finally { await handle?.close(); }
}

// Fields not part of the supported public protocol never leave the gateway.
// Known configuration values are checked even in allowed textual fields/URLs.
function privateValues(addon, strict = false) {
  const url = new URL(addon.transportUrl), values = new Set([url.href, url.hostname]);
  const pairs = /^(?:[A-Za-z][A-Za-z0-9_]*=[^|&]*)(?:[|&][A-Za-z][A-Za-z0-9_]*=[^|&]*)*$/;
  function collect(value, depth = 0) {
    if (depth > 16) fail('addon_configuration_unsupported');
    if (typeof value === 'string') {
      if (!value.length) return;
      values.add(value);
      let decoded = value;
      for (let i = 0; i < 3; i++) {
        try { const next = decodeURIComponent(decoded); if (next === decoded) break; decoded = next; values.add(decoded); }
        catch { break; }
      }
      let parsed;
      try { parsed = JSON.parse(decoded); } catch { /* Try the explicit base64 JSON format. */ }
      if (!record(parsed) && !Array.isArray(parsed)) {
        try { parsed = JSON.parse(Buffer.from(decoded, 'base64url').toString('utf8')); }
        catch { /* Not structured configuration. */ }
      }
      if (record(parsed) || Array.isArray(parsed)) { collect(parsed, depth + 1); return true; }
      if (pairs.test(decoded)) {
        for (const [, part] of new URLSearchParams(decoded.replaceAll('|', '&'))) collect(part, depth + 1);
        return true;
      }
      return false;
    }
    if (typeof value === 'number') values.add(String(value));
    else if (Array.isArray(value)) value.forEach(v => collect(v, depth + 1));
    else if (record(value)) Object.values(value).forEach(v => collect(v, depth + 1));
  }
  for (const [name, value] of url.searchParams) {
    const structured = collect(value);
    if (strict && /^(config|configuration|settings|options)$/i.test(name) && !structured) fail('addon_configuration_unsupported');
  }
  for (const segment of url.pathname.split('/').filter(s => s && s !== 'manifest.json')) {
    const structured = collect(segment);
    let decoded = segment;
    try { decoded = decodeURIComponent(segment); } catch { /* The original remains checked. */ }
    if (!structured && !/^(?:[a-f0-9]{32,128}|stremio|addon|addons|api|v1|v2|torbox)$/i.test(decoded) && strict) {
      // Arbitrary opaque configuration encodings need an explicit reviewed adapter.
      fail('addon_configuration_unsupported');
    }
  }
  for (const [key, value] of Object.entries(addon)) if (!['manifest', 'flags', 'transportUrl'].includes(key)) collect(value);
  return [...values].filter(Boolean);
}

function containsPrivate(value, secrets) {
  if (typeof value !== 'string') return false;
  let decoded = value;
  for (let i = 0; i < 3; i++) { try { const next = decodeURIComponent(decoded); if (next === decoded) break; decoded = next; } catch { break; } }
  return secrets.some(secret => value.includes(secret) || decoded.includes(secret));
}
const text = (value, secrets, max = 4096) => typeof value === 'string' && value.length <= max &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) && !containsPrivate(value, secrets) ? value : undefined;
const strings = (value, secrets) => Array.isArray(value) ? value.slice(0, 200).map(v => text(v, secrets, 256)).filter(v => v !== undefined) : undefined;
function fields(source, keys, secrets) {
  const out = {};
  for (const key of keys) { const value = text(source?.[key], secrets); if (value !== undefined) out[key] = value; }
  return out;
}
function url(value, secrets) {
  if (text(value, secrets, 8192) === undefined) return undefined;
  try {
    const u = new URL(value), host = u.hostname;
    // stremio-video's /proxy path can encode headers and a nested destination.
    // Upstream-supplied proxy URLs need a reviewed playback adapter; checking
    // only their public outer hostname cannot contain either embedded value.
    if (u.pathname.split('/').some(segment => decodeURIComponent(segment).toLowerCase() === 'proxy')) return undefined;
    if (u.protocol === 'https:' && !u.username && !u.password && !u.hash && !host.startsWith('[') &&
      (isIP(host) ? publicIPv4(host) : host.includes('.') && !host.endsWith('.') &&
        !/(^|\.)(localhost|local|internal|intranet|lan|home|corp|arpa|test|invalid)$/.test(host))) return u.href;
  } catch { /* Omit unsupported links. */ }
}
function manifest(addon, opaque) {
  const m = addon.manifest;
  let secrets;
  try { secrets = privateValues(addon, true); } catch {
    return { id: `streamio.shared.${opaque}`, name: 'Shared source needs review', version: '1.0.0', types: [], resources: [], catalogs: [],
      description: 'This source requires a reviewed private transport configuration.', behaviorHints: { configurable: false, configurationRequired: false } };
  }
  const out = { ...fields(m, ['id', 'name', 'version', 'description'], secrets),
    types: strings(m.types, secrets) ?? [], resources: [], catalogs: [],
    behaviorHints: { configurable: false, configurationRequired: false } };
  out.id ??= `streamio.shared.${opaque}`; out.name ??= 'Shared source'; out.version ??= '1.0.0';
  if (m.idPrefixes) out.idPrefixes = strings(m.idPrefixes, secrets);
  for (const r of m.resources ?? []) {
    const name = typeof r === 'string' ? r : r.name;
    if (!resources.has(name)) continue;
    out.resources.push(typeof r === 'string' ? r : { name, ...(r.types ? { types: strings(r.types, secrets) } : {}), ...(r.idPrefixes ? { idPrefixes: strings(r.idPrefixes, secrets) } : {}) });
  }
  for (const c of m.catalogs ?? []) {
    const item = fields(c, ['id', 'type', 'name'], secrets);
    if (!item.id || !item.type) continue;
    if (Array.isArray(c.extra)) item.extra = c.extra.slice(0, 20).flatMap(e => {
      const name = text(e?.name, secrets, 80); if (!name || !/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) return [];
      return [{ name, ...(e.isRequired === true ? { isRequired: true } : {}), ...(e.options ? { options: strings(e.options, secrets) } : {}) }];
    });
    if (c.extraSupported) item.extraSupported = strings(c.extraSupported, secrets);
    if (c.extraRequired) item.extraRequired = strings(c.extraRequired, secrets);
    out.catalogs.push(item);
  }
  return out;
}

function stream(item, secrets) {
  if (!record(item)) return null;
  // Header-dependent playback is unsupported: do not hand provider credentials to a player.
  if (item.behaviorHints?.proxyHeaders || item.headers || item.requestHeaders) fail('addon_private_playback_unsupported');
  if (containsPrivate(JSON.stringify(item), secrets)) fail('addon_private_response');
  const out = fields(item, ['name', 'title', 'description', 'ytId'], secrets);
  for (const key of ['url', 'externalUrl']) if (item[key] !== undefined) {
    const value = url(item[key], secrets); if (!value) fail('addon_unsupported_playback'); out[key] = value;
  }
  if (/^[a-f0-9]{40}$/i.test(item.infoHash ?? '')) out.infoHash = item.infoHash;
  if (Number.isInteger(item.fileIdx) && item.fileIdx >= 0) out.fileIdx = item.fileIdx;
  if (Array.isArray(item.sources)) out.sources = strings(item.sources, secrets)?.filter(s =>
    /^dht:[a-f0-9]{40}$/i.test(s) || (s.startsWith('tracker:') && url(s.slice('tracker:'.length), secrets)));
  if (record(item.behaviorHints)) out.behaviorHints = {
    ...fields(item.behaviorHints, ['bingeGroup', 'filename', 'videoHash'], secrets),
    ...(typeof item.behaviorHints.notWebReady === 'boolean' ? { notWebReady: item.behaviorHints.notWebReady } : {}),
    ...(Number.isSafeInteger(item.behaviorHints.videoSize) ? { videoSize: item.behaviorHints.videoSize } : {}),
  };
  if (Array.isArray(item.subtitles)) out.subtitles = item.subtitles.map(s => subtitle(s, secrets));
  return out.url || out.externalUrl || out.infoHash || out.ytId ? out : null;
}
function subtitle(item, secrets) {
  const out = fields(item, ['id', 'lang'], secrets), link = url(item?.url, secrets);
  if (!out.id || !out.lang || !link) fail('addon_private_response');
  return { ...out, url: link };
}
function meta(item, secrets) {
  if (!record(item)) fail();
  const out = fields(item, ['id', 'type', 'name', 'description', 'releaseInfo', 'released', 'imdbRating', 'runtime', 'country', 'posterShape', 'slug', 'year'], secrets);
  if (!out.id || !out.type || !out.name) fail('addon_private_response');
  for (const key of ['poster', 'background', 'logo']) { const link = url(item[key], secrets); if (link) out[key] = link; }
  for (const key of ['genres', 'cast', 'director', 'writer']) if (Array.isArray(item[key])) out[key] = strings(item[key], secrets);
  if (Array.isArray(item.videos)) out.videos = item.videos.slice(0, 10000).map(v => ({
    ...fields(v, ['id', 'title', 'name', 'released', 'overview'], secrets),
    ...Object.fromEntries(['season', 'episode', 'number'].filter(k => Number.isInteger(v[k]) && v[k] >= 0).map(k => [k, v[k]])),
    ...(url(v.thumbnail, secrets) ? { thumbnail: url(v.thumbnail, secrets) } : {}),
    ...(Array.isArray(v.streams) ? { streams: v.streams.map(s => stream(s, secrets)).filter(Boolean) } : {}),
  }));
  if (Array.isArray(item.streams)) out.streams = item.streams.map(s => stream(s, secrets)).filter(Boolean);
  if (record(item.behaviorHints)) out.behaviorHints = fields(item.behaviorHints, ['defaultVideoId', 'featuredVideoId'], secrets);
  return out;
}
function responseBody(body, resource, secrets) {
  if (!record(body) || containsPrivate(JSON.stringify(body), secrets)) fail('addon_private_response');
  if (resource === 'meta') return { meta: body.meta === null ? null : meta(body.meta, secrets) };
  const key = { catalog: 'metas', stream: 'streams', subtitles: 'subtitles' }[resource];
  if (!Array.isArray(body[key]) || body[key].length > 10000) fail();
  return { [key]: body[key].map(item => resource === 'stream' ? stream(item, secrets) : resource === 'subtitles' ? subtitle(item, secrets) : meta(item, secrets)).filter(Boolean) };
}

export function createPrivateAddons({ readAddons, keyFile, transport = createPinnedReaderTransport(false), limits: overrides, now = Date.now, logger = console }) {
  const limits = { ...PRIVATE_ADDON_LIMITS, ...overrides };
  for (const [name, maximum] of Object.entries(PRIVATE_ADDON_LIMITS)) {
    if (!Number.isSafeInteger(limits[name]) || limits[name] < 1 || limits[name] > maximum) throw new TypeError('Invalid add-on transport bounds.');
  }
  let keyPromise, active = 0;
  const accounts = new Map(), rates = new Map();
  const key = () => keyPromise ??= privateKey(keyFile).catch(() => { keyPromise = null; throw new AddonError(); });
  const id = async addon => createHmac('sha256', await key()).update(new URL(addon.transportUrl).href).digest('hex');
  const descriptors = async origin => Promise.all((await readAddons()).map(async addon => {
    const opaque = await id(addon);
    return { transportUrl: `${origin}${PRIVATE_ADDON_PREFIX}${opaque}/manifest.json`,
      legacyTransportHash: hash(new URL(addon.transportUrl).href), manifest: manifest(addon, opaque),
      flags: { protected: addon.flags?.protected === true, official: addon.flags?.official === true } };
  }));
  async function find(opaque) {
    if (!/^[a-f0-9]{64}$/.test(opaque)) invalid();
    for (const addon of await readAddons()) if (await id(addon) === opaque) return addon;
    fail('addon_not_found', 404);
  }
  async function resolveManagement(value, origin) {
    let parsed;
    try { parsed = new URL(value); } catch { invalid(); }
    if (parsed.origin !== origin || !parsed.pathname.startsWith(PRIVATE_ADDON_PREFIX)) return null;
    const match = parsed.pathname.match(/^\/site-addon-resource\/([a-f0-9]{64})\/manifest\.json$/);
    if (!match || parsed.search || parsed.hash) invalid();
    return find(match[1]);
  }
  function route(addon, tail) {
    if (tail === 'manifest.json') return { manifest: true };
    privateValues(addon, true);
    if (tail.length > 4096 || /[\\?#\u0000-\u0020]/.test(tail)) invalid();
    const parts = tail.split('/');
    if (parts.length < 3 || parts.length > 4 || !parts.at(-1).endsWith('.json')) invalid();
    parts[parts.length - 1] = parts.at(-1).slice(0, -5);
    const decoded = parts.map(p => { let d; try { d = decodeURIComponent(p); } catch { invalid(); } if (!d || /[\\/\u0000-\u001f\u007f]/.test(d) || d === '.' || d === '..' || /%[0-9a-f]{2}/i.test(d)) invalid(); return d; });
    const [resource, type, itemId, extra] = decoded;
    if (!resources.has(resource) || !/^[a-zA-Z0-9_-]{1,40}$/.test(type) || itemId.length > 512) invalid();
    if (resource === 'catalog') {
      const c = addon.manifest.catalogs?.find(c => c.type === type && c.id === itemId); if (!c) invalid();
      if (extra) {
        const allowed = new Set([...(c.extra ?? []).map(e => e.name), ...(c.extraSupported ?? []), ...(c.extraRequired ?? [])]);
        for (const [name, value] of new URLSearchParams(parts[3])) if (!allowed.has(name) || value.length > 512) invalid();
      }
    } else {
      const topPrefixes = addon.manifest.idPrefixes;
      const allowed = (addon.manifest.resources ?? []).some(r => typeof r === 'string'
        ? r === resource && addon.manifest.types.includes(type) && (!topPrefixes || topPrefixes.some(p => itemId.startsWith(p)))
        : r.name === resource && (r.types ?? addon.manifest.types).includes(type) &&
          (!(r.idPrefixes ?? topPrefixes) || (r.idPrefixes ?? topPrefixes).some(p => itemId.startsWith(p))));
      if (!allowed) invalid();
      if (extra) {
        if (resource !== 'subtitles') invalid();
        for (const [name, value] of new URLSearchParams(parts[3])) if (!['videoHash', 'videoSize', 'filename'].includes(name) || value.length > 512) invalid();
      }
    }
    const upstream = new URL(addon.transportUrl);
    if (upstream.protocol !== 'https:' || upstream.username || upstream.password || upstream.hash || !upstream.pathname.endsWith('/manifest.json')) fail('addon_unsupported_transport');
    upstream.pathname = upstream.pathname.slice(0, -'manifest.json'.length) + parts.join('/') + '.json';
    return { upstream, resource };
  }
  async function handle(req, res) {
    const started = now();
    let account;
    try {
      res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
      if (!req.auth) fail('addon_sign_in_required', 401);
      if (!['GET', 'HEAD'].includes(req.method)) fail('addon_method_not_allowed', 405);
      if (req.headers.origin && req.headers.origin !== req.siteOrigin || ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) fail('addon_origin_rejected', 403);
      if (!req.isPrivateSite && !req.directAddonWeb) fail('addon_forbidden', 403);
      if (req.originalUrl.includes('?')) invalid();
      const match = req.path.match(/^\/site-addon-resource\/([a-f0-9]{64})\/(.+)$/); if (!match) invalid();
      const addon = await find(match[1]);
      const target = route(addon, match[2]);
      if (res.destroyed) return;
      if (target.manifest) return res.json(manifest(addon, match[1]));
      account = req.auth.accountId;
      for (const [k, v] of rates) if (v.until <= started) rates.delete(k);
      const rate = rates.get(account) ?? { count: 0, until: started + 60_000 };
      if (rate.count >= limits.perMinute || active >= limits.concurrent || (accounts.get(account) ?? 0) >= limits.perAccount || (!rates.has(account) && rates.size >= 1000)) fail('addon_busy', 429);
      rate.count++; rates.set(account, rate); active++; accounts.set(account, (accounts.get(account) ?? 0) + 1);
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), limits.timeoutMs);
      const disconnect = () => controller.abort();
      const responseClosed = () => { if (!res.writableEnded) controller.abort(); };
      req.on('aborted', disconnect); res.on('close', responseClosed);
      try {
        const upstream = await transport(target.upstream.href, { method: 'GET', headers: new Headers({ Accept: 'application/json', 'User-Agent': 'Streamio-SharedAddon/1.0' }), redirect: 'manual', signal: controller.signal });
        if (upstream.status !== 200 || !/^application\/(?:[a-z0-9.+-]+\+)?json(?:;|$)/i.test(upstream.headers.get('content-type') ?? '')) { void upstream.body?.cancel().catch(() => {}); fail(); }
        const bytes = await readReaderResponseBytes(upstream, limits.bytes, controller.signal);
        const output = responseBody(JSON.parse(bytes.toString('utf8')), target.resource, privateValues(addon));
        return res.json(output);
      } finally {
        clearTimeout(timer); req.off('aborted', disconnect); res.off('close', responseClosed); active--; accounts.set(account, accounts.get(account) - 1);
        if (!accounts.get(account)) accounts.delete(account);
      }
    } catch (error) {
      const code = error instanceof AddonError ? error.code : 'addon_unavailable';
      const status = error instanceof AddonError ? error.status : 502;
      // Never log URLs, identifiers, private config, provider bodies or exception messages.
      logger.warn?.(JSON.stringify({ event: 'shared_addon_request_failed', code, status, elapsedMs: Math.max(0, now() - started) }));
      if (!res.headersSent) res.status(status).json({ error: code, message: 'This source is unavailable. Retry or choose another source.' });
    }
  }
  return { descriptors, resolveManagement, handle };
}
