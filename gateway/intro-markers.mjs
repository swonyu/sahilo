import { providerFetch } from './provider-policy.mjs';
const ENDPOINT = 'https://api.introdb.app/segments';
const MAX_RESPONSE_BYTES = 8192;
const MAX_IN_FLIGHT = 4;
const MAX_CACHE_ENTRIES = 256;
const MAX_RATE_ACCOUNTS = 1024;
const PER_ACCOUNT_LIMIT = 30;
const WINDOW_MS = 60_000;
const FAILURE_COOLDOWN_MS = 5000;
const MAX_TIMESTAMP_MS = 6 * 60 * 60 * 1000;

function episodeIdentity(value) {
  const { imdbId, season, episode } = value ?? {};
  if (typeof imdbId !== 'string' || !/^tt[0-9]{7,8}$/.test(imdbId)
    || !Number.isSafeInteger(season) || season < 1 || season > 999
    || !Number.isSafeInteger(episode) || episode < 1 || episode > 9999) return null;
  return { imdbId, season, episode };
}

function normalizeIntro(data, identity) {
  if (data?.imdb_id !== identity.imdbId || data?.season !== identity.season
    || data?.episode !== identity.episode || data?.media_type !== 'tv' || data?.is_movie !== false) {
    throw Error('identity');
  }
  if (data.no_intro === true || data.intro === null) return null;
  const { start_ms: startMs, end_ms: endMs, confidence, submission_count: submissions } = data.intro ?? {};
  if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < 0
    || endMs <= startMs || endMs - startMs > 300_000 || endMs > MAX_TIMESTAMP_MS || !Number.isFinite(confidence)
    || confidence < 0 || confidence > 1 || !Number.isSafeInteger(submissions) || submissions < 1) {
    throw Error('marker');
  }
  return { ...identity, startMs, endMs, confidence, submissions };
}

async function readBoundedJson(response) {
  const reader = response.body?.getReader();
  if (!reader) throw Error('body');
  try {
    if (Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES
      || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) throw Error('content');
    const buffer = new Uint8Array(MAX_RESPONSE_BYTES);
    let offset = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset)));
      if (offset + value.length > buffer.length) throw Error('content');
      buffer.set(value, offset);
      offset += value.length;
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function createIntroMarkerHandler({ fetchImpl = providerFetch, now = Date.now, timeoutMs = 2500, logger = console } = {}) {
  const cache = new Map();
  const pending = new Map();
  const limits = new Map();
  let cooldownUntil = 0;

  function allowAccount(accountId, at) {
    let limit = limits.get(accountId);
    if (!limit || at >= limit.expires) {
      if (limits.size >= MAX_RATE_ACCOUNTS) {
        for (const [id, entry] of limits) if (at >= entry.expires) limits.delete(id);
        if (limits.size >= MAX_RATE_ACCOUNTS) return false;
      }
      limit = { count: 0, expires: at + WINDOW_MS };
      limits.set(accountId, limit);
    }
    if (limit.count >= PER_ACCOUNT_LIMIT) return false;
    limit.count++;
    return true;
  }

  async function lookup(identity, key) {
    const url = new URL(ENDPOINT);
    url.search = new URLSearchParams({ imdb_id: identity.imdbId, season: identity.season, episode: identity.episode });
    try {
      const response = await fetchImpl(url, { redirect: 'error', credentials: 'omit',
        headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        if (response.status === 429) cooldownUntil = now() + WINDOW_MS;
        throw Error('upstream');
      }
      const marker = normalizeIntro(await readBoundedJson(response), identity);
      if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
      cache.set(key, { marker, expires: now() + (marker ? 60 : 10) * WINDOW_MS });
      return { status: 200, marker };
    } catch {
      // This message deliberately excludes the episode query, account and provider payload.
      cooldownUntil = Math.max(cooldownUntil, now() + FAILURE_COOLDOWN_MS);
      logger.warn?.('Intro marker lookup unavailable');
      return { status: 503, marker: null };
    }
  }

  return async (req, res) => {
    const identity = episodeIdentity(req.body);
    if (!identity || Object.keys(req.body).length !== 3) return res.status(400).json({ marker: null });
    const at = now();
    if (!allowAccount(req.auth.accountId, at)) return res.status(429).set('Retry-After', '60').json({ marker: null });
    const key = JSON.stringify([identity.imdbId, identity.season, identity.episode]);
    const hit = cache.get(key);
    if (hit && at < hit.expires) return res.json({ marker: hit.marker });
    if (hit) cache.delete(key);

    let work = pending.get(key);
    if (!work) {
      if (at < cooldownUntil || pending.size >= MAX_IN_FLIGHT) return res.status(503).json({ marker: null });
      work = lookup(identity, key).finally(() => pending.delete(key));
      pending.set(key, work);
    }
    const { status, marker } = await work;
    return res.status(status).json({ marker });
  };
}
