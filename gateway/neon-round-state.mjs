import { providerFetch } from './provider-policy.mjs';
import { createRequire } from 'node:module';
const { projectRoundState } = createRequire(import.meta.url)('./neon-round-state-policy.cjs');
const UPSTREAM = 'https://events.invalid/api/round-state';
const MAX_BYTES = 16 * 1024;
async function readJSON(response) {
  if (!response.ok || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') || '') || Number(response.headers.get('content-length')) > MAX_BYTES) throw Error('unavailable');
  const reader = response.body?.getReader();
  if (!reader) throw Error('unavailable');
  let size = 0, body = '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) { await reader.cancel(); throw Error('unavailable'); }
      body += decoder.decode(value, { stream: true });
    }
    return JSON.parse(body + decoder.decode());
  } finally { reader.releaseLock(); }
}
// GET only, fixed public upstream, no client identity or credentials forwarded.
// Mount with requireAuth. Disabled by default and never finalizes or votes in a round.
export function createNeonRoundStateHandler({ enabled = false, fetchImpl = providerFetch,
  wallNow = Date.now, monotonic = () => performance.now(), timeoutMs = 3000 } = {}) {
  let cached = null, pending = null;
  function project(record) {
    const elapsed = Math.ceil(record.duration + Math.max(0, monotonic() - record.received));
    const data = projectRoundState(record.data, elapsed);
    if (!data) throw Error('unavailable');
    return data;
  }
  async function refresh() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1, Math.min(timeoutMs, 3000)));
    const started = monotonic();
    try {
      const response = await fetchImpl(UPSTREAM, { method: 'GET', redirect: 'error',
        credentials: 'omit', cache: 'no-store', headers: { Accept: 'application/json' }, signal: controller.signal });
      const data = await readJSON(response);
      if (controller.signal.aborted || !projectRoundState(data, 0)) throw Error('unavailable');
      const received = monotonic();
      cached = { data, received, wall: wallNow(), duration: Math.max(0, received - started) };
      return cached;
    } finally { clearTimeout(timer); }
  }
  return async (_req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Pragma: 'no-cache', 'Referrer-Policy': 'no-referrer' });
    if (!enabled) return res.json({ schemaVersion: 1, serverNow: wallNow(), round: null });
    try {
      const age = cached ? monotonic() - cached.received : Infinity;
      const wallAge = cached ? wallNow() - cached.wall : Infinity;
      if (age < 0 || age >= 10000 || wallAge < 0 || Math.abs(wallAge - age) > 2000) cached = null;
      if (!cached) {
        if (!pending) pending = refresh().catch(error => { cached = null; throw error; }).finally(() => { pending = null; });
        await pending;
      }
      return res.json(project(cached));
    } catch {
      cached = null;
      return res.status(503).json({ schemaVersion: 1, serverNow: wallNow(), round: null });
    }
  };
}
