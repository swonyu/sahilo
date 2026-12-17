import test from 'node:test';
import assert from 'node:assert/strict';
import { createReleaseCalendar } from './calendar.mjs';
const baseTime = Date.parse('2026-11-13T12:00:00Z');
const query = { month: '2026-11', region: 'SA', start: '2026-11-10' };
const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const episode = (id, date, weight = 10) => ({ id, airdate: date, airtime: '', airstamp: null, season: 1, number: 1,
  show: { name: `Fixture ${id}`, weight, type: 'Scripted', language: 'English', network: { name: 'Fixture', country: { code: 'JP' } } } });
const defaults = { minIntervalMs: 0, logger() {}, sleep: async () => {} };

test('requested-month movie survives higher-ranked off-month metadata', async () => {
  const metas = Array.from({ length: 60 }, (_, i) => ({ id: `tt${100000+i}`, type: 'movie', name: `Other month ${i}`, released: '2025-01-01', popularity: 100 }));
  metas.push({ id: 'tt999999', type: 'movie', name: 'Requested month', released: '2026-11-13', popularity: 1 });
  const calendar = createReleaseCalendar({ ...defaults, cinemetaEnabled: true, now: () => baseTime,
    fetchImpl: async url => json(url.includes('cinemeta') ? { metas } : []) });
  assert.deepEqual((await calendar.releases(query)).events.map(event => event.title), ['Requested month']);
});

test('fresh move outside the loaded window suppresses a failed-slice old date', async () => {
  let now = baseTime, phase = 1;
  const calendar = createReleaseCalendar({ ...defaults, now: () => now, fetchImpl: async value => {
    const url = new URL(value), date = url.searchParams.get('date');
    if (url.searchParams.get('country') !== 'JP') return json([]);
    if (date === '2026-11-10') return phase === 1 ? json([episode(901, date)]) : new Response('down', { status: 503 });
    if (date === '2026-11-11' && phase === 2) return json([episode(901, '2026-12-10')]);
    return json([]);
  } });
  assert.equal((await calendar.releases(query)).events.length, 1);
  phase = 2; now += 3600001;
  assert.deepEqual((await calendar.releases(query)).events, []);
});

test('fallback retains only previously selected rows, not every slice candidate', async () => {
  let now = baseTime, phase = 1;
  const calendar = createReleaseCalendar({ ...defaults, now: () => now, fetchImpl: async value => {
    const url = new URL(value), date = url.searchParams.get('date');
    if (url.searchParams.get('country') !== 'JP') return json([]);
    if (date === '2026-11-10') return json(phase === 1 ? Array.from({ length: 180 }, (_, i) => episode(1000+i, date, 100)) : []);
    if (date === '2026-11-11') return phase === 1 ? json(Array.from({ length: 180 }, (_, i) => episode(2000+i, date, 1))) : new Response('down', { status: 503 });
    return json([]);
  } });
  const first = await calendar.releases(query);
  assert.equal(first.events.length, 180); assert.ok(first.events.every(event => event.date === '2026-11-10'));
  phase = 2; now += 3600001;
  const next = await calendar.releases(query);
  assert.deepEqual(next.events, [], 'a failure cannot expose hundreds of unshown old candidates');
  assert.equal(next.sources[0].status, 'partial');
});


test('fallback stores the in-window winning copy, not the first out-of-window duplicate', async () => {
  let now = baseTime, down = false;
  const calendar = createReleaseCalendar({ ...defaults, now: () => now, fetchImpl: async value => {
    if (down) return new Response('down', { status: 503 });
    const url = new URL(value), date = url.searchParams.get('date');
    if (url.searchParams.get('country') !== 'JP') return json([]);
    if (date === '2026-11-09') return json([episode(888, '2026-12-10')]);
    return json(date === '2026-11-10' ? [episode(888, date)] : []);
  } });
  assert.deepEqual((await calendar.releases(query)).events.map(event => event.date), ['2026-11-10']);
  down = true; now += 3600001;
  const next = await calendar.releases(query);
  assert.deepEqual(next.events.map(event => event.date), ['2026-11-10']); assert.equal(next.events[0].stale, true);
});

test('date-only padding cannot crowd actual-window dates out of the event budget', async () => {
  const calendar = createReleaseCalendar({ ...defaults, now: () => baseTime, fetchImpl: async value => {
    const url = new URL(value), date = url.searchParams.get('date');
    if (url.searchParams.get('country') !== 'JP') return json([]);
    if (date === '2026-11-09') return json(Array.from({ length: 180 }, (_, i) => episode(4000+i, date, 100)));
    return json(date === '2026-11-10' ? [episode(999, date, 1)] : []);
  } });
  assert.deepEqual((await calendar.releases(query)).events.map(event => event.id), ['tvmaze-999']);
});
