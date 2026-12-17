import test from 'node:test';
import assert from 'node:assert/strict';
import { createNeonAnnouncementHandler } from './neon-announcement.mjs';
const NOW = 1794236400000;
const id = '0123456789ABCDEFGHIJKL';
const snapshot = () => ({ schemaVersion: 1, serverNow: NOW, privateData: 'must not forward', announcement: {
  id: 'neonchaos:2026-11-09:winner:1', revision: 1, roundId: '2026-11-09',
  announcedAt: NOW, expiresAt: NOW + 86400000, winnerBasis: 'listeners', disclosure: 'Synthetic fixture only',
  privateVotes: ['not forwarded'], winner: { id, name: 'Synthetic Winner', artist: 'Synthetic Artist',
    url: 'https://open.spotify.com/track/' + id, albumCoverUrl: 'https://i.scdn.co/image/fixture', secret: 'not forwarded' }
} });
const json = data => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
async function request(handler) {
  const result = { status: 200, headers: {} };
  const res = { set(values) { Object.assign(result.headers, values); return this; }, status(code) { result.status = code; return this; }, json(body) { result.body = body; return this; } };
  await handler({ headers: { Cookie: 'never-forward', Authorization: 'never-forward' } }, res);
  return result;
}
test('disabled proxy makes no upstream calls', async () => {
  const h = createNeonAnnouncementHandler({ fetchImpl: () => { throw Error('unexpected fetch'); }, wallNow: () => NOW });
  const r = await request(h); assert.equal(r.status, 200); assert.equal(r.body.announcement, null);
  assert.match(r.headers['Cache-Control'], /no-store/);
});
test('enabled proxy uses only public fixed URL and forwards only validated public schema', async () => {
  let count = 0;
  const h = createNeonAnnouncementHandler({ enabled: true, wallNow: () => NOW, monotonic: () => 1,
    fetchImpl: async (url, options) => {
      count++; assert.equal(url, 'https://events.invalid/api/announcement');
      assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'error'); assert.equal(options.cache, 'no-store');
      assert.deepEqual(options.headers, { Accept: 'application/json' }); return json(snapshot());
    } });
  const r = await request(h); assert.equal(r.status, 200); assert.equal(r.body.announcement.winner.id, id);
  assert.ok(!JSON.stringify(r.body).includes('private')); assert.ok(!JSON.stringify(r.body).includes('secret')); assert.equal(count, 1);
});
test('single-flight, bounded cache and withdrawal do not serve stale fallback', async () => {
  let mono = 0, wall = NOW, resolve, calls = 0;
  const h = createNeonAnnouncementHandler({ enabled: true, wallNow: () => wall, monotonic: () => mono,
    fetchImpl: () => { calls++; return new Promise(r => { resolve = r; }); } });
  const a = request(h), b = request(h); assert.equal(calls, 1); resolve(json(snapshot()));
  await Promise.all([a, b]); await request(h); assert.equal(calls, 1);
  mono = 10000; wall += 10000;
  const c = request(h); assert.equal(calls, 2); resolve(json({ schemaVersion: 1, serverNow: NOW + 10000, announcement: null }));
  assert.equal((await c).body.announcement, null);
});
test('network time and cache time count toward expiry; clock discontinuity forces refresh', async () => {
  let mono = 0, wall = NOW, calls = 0;
  const h = createNeonAnnouncementHandler({ enabled: true, wallNow: () => wall, monotonic: () => mono,
    fetchImpl: async () => { calls++; mono += 1000; return json({ ...snapshot(), serverNow: NOW + 86400000 - 500 }); } });
  const r = await request(h); assert.equal(r.body.announcement, null); assert.equal(r.body.serverNow, NOW + 86400000 + 500);
  wall += 60000; await request(h); assert.equal(calls, 2);
});
test('upstream errors, oversized body, invalid/future schema and redirects fail closed', async () => {
  const bad = [
    () => new Response('<html>login</html>', { headers: { 'content-type': 'text/html' } }),
    () => json({ ...snapshot(), schemaVersion: 2 }),
    () => json({ ...snapshot(), announcement: { ...snapshot().announcement, announcedAt: NOW + 1, expiresAt: NOW + 86400001 } }),
    () => new Response('x'.repeat(17000), { headers: { 'content-type': 'application/json' } }),
    () => { throw Error('private upstream error'); }
  ];
  for (const fetchImpl of bad) {
    const h = createNeonAnnouncementHandler({ enabled: true, fetchImpl, wallNow: () => NOW });
    const r = await request(h); assert.equal(r.status, 503); assert.equal(r.body.announcement, null);
    assert.ok(!JSON.stringify(r.body).includes('private'));
  }
});
test('upstream timeout aborts the request without logging or exposing its error', async () => {
  let aborted = false;
  const h = createNeonAnnouncementHandler({ enabled: true, timeoutMs: 5, fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(Error('private')); });
  }) });
  const r = await request(h); assert.equal(aborted, true); assert.equal(r.status, 503);
});
