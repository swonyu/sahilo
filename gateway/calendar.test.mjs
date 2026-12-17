import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { calendarOptions, tvEvent, movieEvent, selectEvents, createReleaseCalendar, mountCalendar } from './calendar.mjs';
const NOW = Date.parse('2026-11-10T10:00:00Z');
const item = (extra = {}, show = {}) => ({ id: 123, airdate: '2026-11-10', airtime: '', airstamp: '2026-11-10T00:00:00Z', season: 2, number: 3,
  _embedded: { show: { id: 7, name: 'Synthetic series', weight: 92, language: 'English', type: 'Scripted',
    webChannel: { name: 'Netflix', country: null }, externals: { imdb: 'tt1234567' }, ...show } }, ...extra });
const movie = extra => ({ id: 'tt7654321', name: 'Synthetic movie', type: 'movie', released: '2026-11-15T00:00:00Z', popularity: 95, ...extra });
const jsonResponse = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const options = { month: '2026-11', region: 'SA', start: '2026-11-10' };
const silent = () => {};
const config = { now: () => NOW, minIntervalMs: 0, logger: silent, cinemetaEnabled: true };

test('query defaults to Saudi Arabia; validates date, month horizon and types', () => {
  assert.deepEqual(calendarOptions({}, NOW), { month: '2026-11', region: 'SA', timeZone: 'UTC', from: '2026-11-10', to: '2026-11-16' });
  assert.equal(calendarOptions({ month: '2026-11', start: '2026-11-29' }, NOW).to, '2026-11-30');
  for (const query of [{ month: [] }, { region: ['SA'] }, { month: '2026-13' }, { month: '2027-03' }, { month: '2026-09' }, { start: '2026-11-31' }, { start: '2026-12-01' }, { region: 'localhost' }])
    assert.throws(() => calendarOptions(query, NOW));
});

test('viewer zones are canonicalized and invalid zones are rejected before provider requests', async () => {
  assert.equal(calendarOptions({ timeZone: 'Etc/UTC' }, NOW).timeZone, 'UTC');
  let calls = 0;
  const calendar = createReleaseCalendar({ ...config, fetchImpl: async () => { calls++; return jsonResponse([]); } });
  for (const timeZone of ['', [], {}, 'Not/AZone', 'a'.repeat(81), '../UTC', '+03:00', 'UTC\n'])
    await assert.rejects(calendar.releases({ ...options, timeZone }), /invalid_calendar_query/);
  assert.equal(calls, 0);
});

test('outside-window timed events cannot crowd valid events out of kind and total limits', () => {
  const timed = (id, day, kind, popularity) => ({ ...tvEvent(item({ id, airdate: day, airtime: '12:00', airstamp: `${day}T12:00:00Z` })), kind, popularity });
  const outside = Array.from({ length: 400 }, (_, i) => timed(i + 1000, i % 2 ? '2026-11-09' : '2026-11-17', i % 3 ? 'episode' : 'anime', 100));
  const inside = [
    ...Array.from({ length: 180 }, (_, i) => timed(i + 2000, '2026-11-12', 'episode', 1)),
    ...Array.from({ length: 50 }, (_, i) => timed(i + 3000, '2026-11-12', 'anime', 1)),
    ...Array.from({ length: 50 }, (_, i) => movieEvent(movie({ id: `tt${40000 + i}`, popularity: 1 }))),
  ];
  const selected = selectEvents([...outside, ...inside], { ...calendarOptions({ ...options, timeZone: 'Asia/Riyadh' }, NOW), from: '2026-11-09', to: '2026-11-17', visibleFrom: '2026-11-10', visibleTo: '2026-11-16' });
  assert.equal(selected.length, 280);
  assert.deepEqual(new Set(selected.map(event => event.id)), new Set(inside.map(event => event.id)));
});

test('gateway cache isolates zones and keeps readable midnight boundary dates without shifting date-only releases', async () => {
  let calls = 0;
  const boundary = item({ id: 501, airdate: '2026-11-09', airtime: '23:30', airstamp: '2026-11-09T23:30:00Z' });
  const dateOnly = item({ id: 502, airdate: '2026-11-09' });
  const calendar = createReleaseCalendar({ ...config, cinemetaEnabled: false, fetchImpl: async () => { calls++; return jsonResponse([boundary, dateOnly]); } });
  const utc = await calendar.releases({ ...options, timeZone: 'UTC' });
  assert.equal(utc.events.length, 0);
  const riyadh = await calendar.releases({ ...options, timeZone: 'Asia/Riyadh' });
  assert.deepEqual(riyadh.events.map(event => event.id), ['tvmaze-501']);
  assert.equal(calls, 54, 'each distinct zone selects its own bounded cached result');
  await calendar.releases({ ...options, timeZone: 'Etc/UTC' });
  await calendar.releases({ ...options, timeZone: 'Asia/Riyadh' });
  assert.equal(calls, 54, 'same and canonical-equivalent zones reuse their own cache');
});

test('movie metadata provider is held by default pending permission', async () => {
  let movieCalls = 0, scheduleCalls = 0;
  const calendar = createReleaseCalendar({ ...config, cinemetaEnabled: false, fetchImpl: async url => {
    if (url.includes('cinemeta')) { movieCalls++; throw new Error('must remain disabled'); }
    scheduleCalls++; return jsonResponse([]);
  } });
  const value = await calendar.releases(options);
  // Seven requested dates padded by one source date on both sides = nine dates x (web + JP + SA).
  assert.equal(movieCalls, 0); assert.equal(scheduleCalls, 27);
  assert.equal(value.sources.find(source => source.id === 'cinemeta').pending, true);
  assert.equal(value.sources.find(source => source.id === 'cinemeta').status, 'unavailable');
  assert.equal(value.events.length, 0);
});

test('synthetic midnight stamps never become announced times or Saudi availability', () => {
  const event = tvEvent(item());
  assert.equal(event.precision, 'date'); assert.equal(event.startsAt, null);
  assert.equal(event.provider, 'Netflix'); assert.equal(event.region, null);
  assert.equal(event.releaseKind, 'streaming'); assert.equal(event.detailsHref, '#/detail/series/tt1234567');
  assert.equal('available' in event, false); assert.equal('streams' in event, false);
});

test('explicit time retains offset as UTC; anime uses original Japanese broadcast market', () => {
  const event = tvEvent(item({ airtime: '01:30', airstamp: '2026-11-10T01:30:00+09:00' }, {
    type: 'Animation', language: 'Japanese', webChannel: null, network: { name: 'Example broadcaster', country: { code: 'JP' } } }));
  assert.equal(event.kind, 'anime'); assert.equal(event.startsAt, '2026-11-09T16:30:00.000Z');
  assert.equal(event.precision, 'time'); assert.equal(event.region, 'JP'); assert.equal(event.releaseKind, 'broadcast');
  assert.equal(tvEvent(item({ airtime: '25:90' })).startsAt, null);
});

test('untrusted event URLs and identifiers cannot create arbitrary details links', () => {
  const event = tvEvent(item({ url: 'javascript:alert(1)' }, { name: '<Synthetic>\u202e', externals: { imdb: 'tt12345/../../admin' } }));
  assert.equal(event.source.url, 'https://www.tvmaze.com/episodes/123'); assert.equal(event.detailsHref, null);
  assert.equal(event.title, 'Synthetic');
  assert.equal(tvEvent(item({ airdate: '2026-02-30' })), null);
  assert.equal(tvEvent(item({ id: -1 })), null);
});

test('movie metadata is date-only, does not invent cinema, provider or territory', () => {
  const event = movieEvent(movie({ released: '2026-11-15T09:30:00Z', country: 'USA', provider: 'Netflix' }));
  assert.equal(event.date, '2026-11-15'); assert.equal(event.startsAt, null); assert.equal(event.precision, 'date');
  assert.equal(event.releaseKind, 'release'); assert.equal(event.provider, null); assert.equal(event.region, null);
  assert.equal(movieEvent(movie({ id: 'https://private.test' })), null);
});

test('selection deduplicates, bounds each kind and distinguishes episode week from movie month', () => {
  const events = [tvEvent(item()), tvEvent(item()), movieEvent(movie()), tvEvent(item({ id: 124, airdate: '2026-11-20' }))];
  const selection = selectEvents(events, calendarOptions(options, NOW));
  assert.deepEqual(selection.map(x => x.id), ['tvmaze-123', 'cinemeta-tt7654321']);
  const large = Array.from({ length: 1200 }, (_, i) => tvEvent(item({ id: i + 1 })));
  assert.equal(selectEvents(large, calendarOptions(options, NOW)).length, 180);
});

test('metadata fetch is shared, cached, bounded to two requests, and sends no account credentials', async () => {
  let calls = 0, active = 0, peak = 0; const seenUrls = [];
  const calendar = createReleaseCalendar({ ...config, fetchImpl: async (url, init) => {
    calls++; seenUrls.push(new URL(url)); peak = Math.max(peak, ++active);
    assert.equal(init.redirect, 'manual'); assert.equal(init.credentials, 'omit');
    assert.equal('Authorization' in init.headers, false); assert.equal('Cookie' in init.headers, false);
    assert.ok(!url.includes('/schedule/full')); assert.ok(/^https:\/\/(api.tvmaze.com|v3-cinemeta.strem.io)\//.test(url));
    await new Promise(resolve => setTimeout(resolve, 1)); active--;
    return jsonResponse(url.includes('cinemeta') ? { metas: [movie()] } : [item()]);
  } });
  const [a, b] = await Promise.all([calendar.releases(options), calendar.releases(options)]);
  assert.equal(a, b); assert.equal(calls, 30); assert.equal(peak, 2);
  const web = seenUrls.filter(u => u.pathname === '/schedule/web'); assert.equal(web.length, 9); assert.ok(web.every(u => u.searchParams.has('country') && u.searchParams.get('country') === ''));
  const local = seenUrls.filter(u => u.pathname === '/schedule'); assert.equal(local.length, 18); assert.deepEqual([...new Set(local.map(u => u.searchParams.get('country')))].sort(), ['JP', 'SA']);
  assert.equal(a.events.length, 2); assert.ok(a.sources.every(source => source.status === 'ok'));
  await calendar.releases(options); assert.equal(calls, 30);
  assert.deepEqual(a.coverage, { from: '2026-11-10', to: '2026-11-16', note: 'episode-week-and-movie-month' });
});

test('other concurrent windows receive busy instead of starting a request stampede', async () => {
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  const calendar = createReleaseCalendar({ ...config, fetchImpl: async url => { await blocked; return jsonResponse(url.includes('cinemeta') ? { metas: [] } : []); } });
  const first = calendar.releases(options);
  await assert.rejects(calendar.releases({ ...options, start: '2026-11-11' }), /calendar_busy/);
  release(); await first;
});

test('real country and web schedule shapes both contribute events with original-market times', async () => {
  const embedded = item({ id: 987, airtime: '22:30', airstamp: '2026-11-10T22:30:00+09:00' }, {
    type: 'Animation', language: 'Japanese', webChannel: null,
    network: { name: 'Synthetic Japan TV', country: { code: 'JP', timezone: 'Asia/Tokyo' } },
  });
  const { _embedded, ...episode } = embedded;
  const country = { ...episode, show: _embedded.show };
  const calendar = createReleaseCalendar({ ...config, fetchImpl: async url => {
    const parsed = new URL(url);
    if (parsed.hostname.includes('cinemeta')) return jsonResponse({ metas: [] });
    if (parsed.pathname === '/schedule/web') return jsonResponse([item()]);
    return jsonResponse(parsed.searchParams.get('country') === 'JP' ? [country] : []);
  } });
  const result = await calendar.releases(options);
  assert.deepEqual(result.events.map(event => event.id), ['tvmaze-123', 'tvmaze-987']);
  const anime = result.events.find(event => event.kind === 'anime');
  assert.equal(anime.region, 'JP'); assert.equal(anime.provider, 'Synthetic Japan TV');
  assert.equal(anime.startsAt, '2026-11-10T13:30:00.000Z'); assert.equal(anime.precision, 'time');
  for (const region of ['JP', 'WW']) {
    const countries = [];
    const scoped = createReleaseCalendar({ ...config, fetchImpl: async url => {
      const parsed = new URL(url);
      if (parsed.pathname === '/schedule') countries.push(parsed.searchParams.get('country'));
      return jsonResponse(parsed.hostname.includes('cinemeta') ? { metas: [] } : []);
    } });
    await scoped.releases({ ...options, region });
    assert.equal(countries.length, 9); assert.deepEqual([...new Set(countries)], ['JP']);
  }
});

test('month-edge schedule pads source dates so device-local timed releases are not dropped', async () => {
  const decemberFirst = item({ id: 456, airdate: '2026-12-01', airtime: '01:30', airstamp: '2026-11-30T16:30:00Z' }, {
    type: 'Animation', language: 'Japanese', webChannel: null,
    network: { name: 'Synthetic Japan TV', country: { code: 'JP', timezone: 'Asia/Tokyo' } },
  });
  const requestedDates = new Set();
  const calendar = createReleaseCalendar({ ...config, fetchImpl: async url => {
    const parsed = new URL(url);
    if (parsed.pathname === '/schedule') requestedDates.add(parsed.searchParams.get('date'));
    if (parsed.pathname === '/schedule' && parsed.searchParams.get('country') === 'JP' && parsed.searchParams.get('date') === '2026-12-01') {
      const { _embedded, ...episode } = decemberFirst;
      return jsonResponse([{ ...episode, show: _embedded.show }]);
    }
    return jsonResponse(parsed.hostname.includes('cinemeta') ? { metas: [] } : []);
  } });
  const value = await calendar.releases({ month: '2026-11', region: 'SA', start: '2026-11-29' });
  assert.ok(requestedDates.has('2026-12-01'));
  const event = value.events.find(item => item.id === 'tvmaze-456');
  assert.equal(event.date, '2026-12-01'); assert.equal(event.startsAt, '2026-11-30T16:30:00.000Z');
  assert.equal(event.precision, 'time');
  assert.deepEqual(value.coverage, { from: '2026-11-29', to: '2026-11-30', note: 'episode-week-and-movie-month' });
});

test('provider failure is explicit and does not fabricate release events', async () => {
  const calendar = createReleaseCalendar({ ...config, fetchImpl: async url => url.includes('cinemeta') ? jsonResponse({ metas: [movie()] }) : new Response('blocked', { status: 429 }) });
  const value = await calendar.releases(options);
  assert.equal(value.events.length, 1); assert.equal(value.sources[0].status, 'unavailable'); assert.equal(value.sources[1].status, 'ok');
});

test('partial provider outages retain that source’s recent events and obey Retry-After cooldown', async () => {
  let now = NOW, limited = false, tvCalls = 0;
  const calendar = createReleaseCalendar({ ...config, now: () => now, fetchImpl: async url => {
    if (url.includes('api.tvmaze.com')) {
      tvCalls++;
      return limited
        ? new Response('rate limited', { status: 429, headers: { 'Retry-After': '120' } })
        : jsonResponse([item()]);
    }
    return jsonResponse({ metas: limited ? [] : [movie()] });
  } });
  const first = await calendar.releases(options);
  assert.deepEqual(first.events.map(event => event.id).sort(), ['cinemeta-tt7654321', 'tvmaze-123']);
  limited = true; now += 60 * 60_000 + 1;
  const partial = await calendar.releases(options);
  assert.deepEqual(partial.events.map(event => event.id), ['tvmaze-123']);
  assert.equal(partial.sources.find(source => source.id === 'tvmaze').stale, true);
  assert.equal(partial.sources.find(source => source.id === 'tvmaze').status, 'unavailable');
  assert.equal(partial.events[0].title, 'Synthetic series');
  const originalSourceFetch = partial.sources.find(source => source.id === 'tvmaze').retainedFetchedAt;
  assert.equal(originalSourceFetch, first.sources.find(source => source.id === 'tvmaze').fetchedAt);

  now += 22 * 60 * 60_000;
  const laterPartial = await calendar.releases(options);
  assert.equal(laterPartial.events.some(event => event.id === 'tvmaze-123'), true);
  assert.equal(laterPartial.sources.find(source => source.id === 'tvmaze').retainedFetchedAt, originalSourceFetch,
    'partial refreshes must not reset the retained provider event age');
  now += 2 * 60 * 60_000;
  const expired = await calendar.releases(options);
  assert.equal(expired.events.some(event => event.id === 'tvmaze-123'), false,
    'retained source events expire one day after their original successful fetch');
  assert.equal(expired.sources.find(source => source.id === 'tvmaze').stale, false);

  const callsAfterLimit = tvCalls;
  await calendar.releases({ ...options, start: '2026-11-11' });
  assert.equal(tvCalls, callsAfterLimit, 'subsequent windows must not repeat provider requests during cooldown');
  now += 120_001;
  await calendar.releases({ ...options, start: '2026-11-12' });
  assert.ok(tvCalls > callsAfterLimit, 'provider may be retried after Retry-After expires');
});

test('a request already waiting for shared pacing rechecks a newly received provider cooldown', async () => {
  let calls = 0;
  const calendar = createReleaseCalendar({ ...config, cinemetaEnabled: false, minIntervalMs: 25, fetchImpl: async () => {
    calls++;
    return new Response('rate limited', { status: 429, headers: { 'Retry-After': '120' } });
  } });
  await calendar.releases(options);
  assert.equal(calls, 1, 'the queued second worker must not start after the first request receives 429');
});

test('oversized, invalid MIME and streaming overflow bodies are canceled and rejected', async () => {
  for (const mode of ['length', 'mime', 'stream']) {
    let canceled = 0;
    const calendar = createReleaseCalendar({ ...config, fetchImpl: async () => new Response(new ReadableStream({
      pull(controller) { controller.enqueue(new Uint8Array(mode === 'stream' ? 2 * 1024 * 1024 + 1 : 1)); },
      cancel() { canceled++; },
    }), { headers: mode === 'length' ? { 'Content-Type': 'application/json', 'Content-Length': '999999999' } : { 'Content-Type': mode === 'mime' ? 'text/html' : 'application/json' } }) });
    const value = await calendar.releases({ ...options, start: '2026-11-30' });
    assert.deepEqual(value.events, []); assert.ok(value.sources.every(s => s.status === 'unavailable')); assert.equal(canceled, 12);
    assert.equal(value.fetchedAt, null, 'a snapshot with no successful request must not claim a fetch time');
  }
});

test('failed refresh serves a labeled stale snapshot for at most a day', async () => {
  let now = NOW, fail = false;
  const calendar = createReleaseCalendar({ ...config, now: () => now, fetchImpl: async url => {
    if (fail) throw new Error('private upstream details must not escape');
    return jsonResponse(url.includes('cinemeta') ? { metas: [movie()] } : []);
  } });
  const first = await calendar.releases(options); fail = true; now += 3600001;
  const stale = await calendar.releases(options); assert.equal(stale.stale, true); assert.equal(stale.fetchedAt, first.fetchedAt); assert.equal(stale.events.length, 1);
  now = NOW + 86400001; const expired = await calendar.releases(options); assert.equal(expired.events.length, 0); assert.equal(expired.stale, false);
});

test('HTTP route requires auth, rejects extra URL input and hides internal exceptions', async () => {
  const app = express(); let calls = 0;
  mountCalendar(app, { requireAuth: (req, res, next) => req.get('X-Synthetic-Account') === 'yes' ? next() : res.sendStatus(401),
    calendar: { async releases(query) { calls++; calendarOptions(query, NOW); if (query.region === 'US') throw new Error('sensitive internal error'); return { events: [] }; } } });
  const server = http.createServer(app); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(base + '/api/calendar/releases')).status, 401); assert.equal(calls, 0);
    const headers = { 'X-Synthetic-Account': 'yes' };
    assert.equal((await fetch(base + '/api/calendar/releases?url=http://localhost', { headers })).status, 400);
    assert.equal((await fetch(base + '/api/calendar/releases?month=2026-99', { headers })).status, 400);
    const good = await fetch(base + '/api/calendar/releases?month=2026-11', { headers }); assert.equal(good.status, 200); assert.equal(good.headers.get('cache-control'), 'private, no-store');
    const failed = await fetch(base + '/api/calendar/releases?region=US', { headers }); assert.equal(failed.status, 503); assert.equal(failed.headers.get('retry-after'), '30'); assert.deepEqual(await failed.json(), { error: 'calendar_temporarily_unavailable' });
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('Cinemeta redirects only to its verified catalog service and rejects private redirects', async () => {
  for (const target of ['https://cinemeta-catalogs.strem.io/top/catalog/movie/top.json', 'http://127.0.0.1/admin']) {
    const seen = [];
    const calendar = createReleaseCalendar({ ...config, fetchImpl: async url => {
      seen.push(url);
      if (url.startsWith('https://v3-cinemeta')) return new Response(null, { status: 307, headers: { Location: target } });
      return jsonResponse(url.includes('cinemeta-catalogs') ? { metas: [movie()] } : []);
    } });
    const result = await calendar.releases({ ...options, start: '2026-11-30' });
    if (target.startsWith('http:')) { assert.equal(result.sources[1].status, 'unavailable'); assert.ok(seen.every(u => !u.startsWith('http:'))); }
    else { assert.equal(result.sources[1].status, 'ok'); assert.equal(result.events.length, 1); }
  }
});

const HOUR = 3600_000, DAY = 24 * HOUR;
const stamp = ms => new Date(ms).toISOString();
const japanShow = { webChannel: null, network: { name: 'Synthetic Japan TV', country: { code: 'JP', timezone: 'Asia/Tokyo' } } };

test('market scope is global only for a countryless channel returned by the worldwide web feed', () => {
  const web = tvEvent(item(), { channel: 'web' });
  assert.equal(web.scope, 'global'); assert.equal(web.region, null);
  assert.equal(tvEvent(item()).scope, 'unconfirmed', 'a missing country without web-feed context is never inferred as worldwide');
  const network = { webChannel: null, network: { name: 'Synthetic TV', country: null } };
  assert.equal(tvEvent(item({}, network)).scope, 'unconfirmed');
  assert.equal(tvEvent(item({}, network), { channel: 'web' }).scope, 'unconfirmed', 'the worldwide feed proves nothing without a web channel');
  const regional = tvEvent(item({}, { webChannel: { name: 'Regional', country: { code: 'GB', timezone: 'Europe/London' } } }), { channel: 'web' });
  assert.equal(regional.scope, 'market'); assert.equal(regional.region, 'GB');
  assert.equal(tvEvent(item({}, { webChannel: { name: 'Odd', country: { code: 'gb' } } }), { channel: 'web' }).scope, 'unconfirmed');
  assert.equal(movieEvent(movie()).scope, 'unconfirmed');
});

test('feed context reaches the public rows: web feed is global, a countryless TV network stays unconfirmed', async () => {
  const noCountry = item({ id: 321 }, { name: 'Countryless network series', webChannel: null, network: { name: 'Synthetic TV', country: null } });
  const calendar = createReleaseCalendar({ ...config, cinemetaEnabled: false, fetchImpl: async url => {
    const parsed = new URL(url);
    if (parsed.pathname === '/schedule/web') return jsonResponse([item()]);
    return jsonResponse(parsed.searchParams.get('country') === 'SA' ? [noCountry] : []);
  } });
  const value = await calendar.releases(options);
  assert.equal(value.events.find(event => event.id === 'tvmaze-123').scope, 'global');
  assert.equal(value.events.find(event => event.id === 'tvmaze-321').scope, 'unconfirmed');
  assert.ok(value.events.every(event => event.stale === false && event.fetchedAt === stamp(NOW)));
});

test('freshness fields are honest: fetch time, gateway check time and the earliest on-demand next refresh', async () => {
  let now = NOW, failing = false;
  const calendar = createReleaseCalendar({ ...config, cinemetaEnabled: false, now: () => now, fetchImpl: async () => failing ? new Response('down', { status: 500 }) : jsonResponse([item()]) });
  const first = await calendar.releases(options);
  assert.equal(first.fetchedAt, stamp(NOW)); assert.equal(first.checkedAt, stamp(NOW));
  assert.equal(Date.parse(first.nextRefreshAt) - NOW, HOUR, 'a clean refresh is reused for one hour');
  now += 30 * 60_000; assert.equal((await calendar.releases(options)).checkedAt, stamp(NOW), 'a cache hit does not claim a new check');
  failing = true; now = NOW + HOUR + 1;
  const failed = await calendar.releases(options);
  assert.equal(failed.fetchedAt, stamp(NOW), 'failed requests keep the original fetch time'); assert.equal(failed.checkedAt, stamp(now));
  assert.equal(Date.parse(failed.nextRefreshAt) - now, 5 * 60_000, 'failed refreshes retry after five minutes');
  assert.equal(failed.stale, true);
});

test('a successful empty slice replaces its rows; only failed slices fall back with their original timestamp', async () => {
  let now = NOW, phase = 'first';
  const cancelled = item({ id: 501, airdate: '2026-11-10' }, { name: 'Cancelled series' });
  const japan = item({ id: 502, airdate: '2026-11-11' }, { ...japanShow, name: 'Japan series' });
  const calendar = createReleaseCalendar({ ...config, cinemetaEnabled: false, now: () => now, fetchImpl: async url => {
    const parsed = new URL(url); const date = parsed.searchParams.get('date'); const country = parsed.searchParams.get('country');
    if (phase === 'first') {
      if (parsed.pathname === '/schedule/web' && date === '2026-11-10') return jsonResponse([cancelled]);
      if (country === 'JP' && date === '2026-11-11') return jsonResponse([japan]);
      return jsonResponse([]);
    }
    if (parsed.pathname === '/schedule/web') return jsonResponse([]);
    if (country === 'JP' && date === '2026-11-11') return new Response('down', { status: 500 });
    return jsonResponse([]);
  } });
  const first = await calendar.releases(options);
  assert.deepEqual(first.events.map(event => event.id), ['tvmaze-501', 'tvmaze-502']);
  phase = 'second'; now += HOUR + 1;
  const second = await calendar.releases(options);
  assert.deepEqual(second.events.map(event => event.id), ['tvmaze-502'], 'the cancelled event from a successfully refreshed empty slice must not return');
  assert.equal(second.events[0].stale, true); assert.equal(second.events[0].fetchedAt, stamp(NOW));
  assert.equal(second.sources[0].status, 'partial'); assert.equal(second.sources[0].stale, true); assert.equal(second.sources[0].retainedFetchedAt, stamp(NOW));
  assert.equal(second.fetchedAt, stamp(now), 'fresh slices set the snapshot fetch time'); assert.equal(second.stale, false);
  now += 5 * 60_000 + 1;
  const third = await calendar.releases(options);
  assert.deepEqual(third.events.map(event => event.id), ['tvmaze-502']);
  assert.equal(third.events[0].fetchedAt, stamp(NOW), 'repeated failures never rejuvenate the retained timestamp');
});

test('a fresh duplicate overrides a retained copy of the same event id', async () => {
  let now = NOW, phase = 'first';
  const moved = airdate => item({ id: 601, airdate }, { ...japanShow, name: 'Moved series' });
  const calendar = createReleaseCalendar({ ...config, cinemetaEnabled: false, now: () => now, fetchImpl: async url => {
    const parsed = new URL(url); const date = parsed.searchParams.get('date'); const country = parsed.searchParams.get('country');
    if (country === 'JP' && date === '2026-11-11' && phase === 'first') return jsonResponse([moved('2026-11-11')]);
    if (country === 'JP' && date === '2026-11-12') return phase === 'first' ? jsonResponse([]) : jsonResponse([moved('2026-11-12')]);
    if (country === 'JP' && date === '2026-11-11') return new Response('down', { status: 500 });
    return jsonResponse([]);
  } });
  await calendar.releases(options); phase = 'second'; now += HOUR + 1;
  const value = await calendar.releases(options);
  const rows = value.events.filter(event => event.id === 'tvmaze-601');
  assert.equal(rows.length, 1); assert.equal(rows[0].date, '2026-11-12'); assert.equal(rows[0].stale, false);
});

test('a slice refreshed after fallback carries its new timestamp, not the old fallback age', async () => {
  let now = NOW, down = false;
  const calendar = createReleaseCalendar({ ...config, cinemetaEnabled: false, now: () => now, fetchImpl: async () => down ? new Response('down', { status: 500 }) : jsonResponse([item()]) });
  await calendar.releases(options);
  down = true; now = NOW + 23 * HOUR;
  const fallback = await calendar.releases(options);
  assert.equal(fallback.events[0].stale, true); assert.equal(fallback.events[0].fetchedAt, stamp(NOW));
  down = false; now = NOW + 23 * HOUR + 10 * 60_000;
  const renewed = await calendar.releases(options);
  assert.equal(renewed.events[0].stale, false); assert.equal(renewed.events[0].fetchedAt, stamp(now));
  assert.equal(renewed.sources[0].retainedFetchedAt, null); assert.equal(renewed.sources[0].stale, false);
  down = true; now = NOW + 25 * HOUR; // 25 h after the original fetch, under two hours after the renewal
  const later = await calendar.releases(options);
  assert.equal(later.events[0]?.id, 'tvmaze-123'); assert.equal(later.events[0].stale, true);
  assert.equal(later.events[0].fetchedAt, stamp(NOW + 23 * HOUR + 10 * 60_000));
});

function retentionFixture() {
  const state = { now: NOW, tvDown: false, gate: null };
  const calendar = createReleaseCalendar({ ...config, now: () => state.now, fetchImpl: async url => {
    if (state.gate) await state.gate;
    if (url.includes('cinemeta')) return jsonResponse({ metas: [movie()] });
    return state.tvDown ? new Response('down', { status: 500 }) : jsonResponse([item()]);
  } });
  return { state, calendar };
}

test('retained rows are pruned at 24 hours even while the short failure cache is still serving', async () => {
  const { state, calendar } = retentionFixture();
  assert.ok((await calendar.releases(options)).events.some(event => event.id === 'tvmaze-123'));
  state.tvDown = true; state.now = NOW + DAY - 2 * 60_000;
  const partial = await calendar.releases(options);
  assert.equal(partial.events.find(event => event.id === 'tvmaze-123').stale, true);
  state.now = NOW + DAY + 60_000; // inside the five-minute failure TTL, one minute past the original fetch's day
  const hit = await calendar.releases(options);
  assert.equal(hit.events.some(event => event.id === 'tvmaze-123'), false);
  assert.equal(hit.sources.find(source => source.id === 'tvmaze').stale, false);
  assert.ok(hit.events.some(event => event.id === 'cinemeta-tt7654321'), 'fresh rows survive when older retained rows expire');
});

test('a busy response also prunes retained rows older than a day', async () => {
  const { state, calendar } = retentionFixture();
  await calendar.releases(options);
  state.tvDown = true; state.now = NOW + DAY - 2 * 60_000; await calendar.releases(options);
  state.now = NOW + DAY + 10 * 60_000; // failure TTL has expired, so this key needs a refresh
  let release; state.gate = new Promise(resolve => { release = resolve; });
  const other = calendar.releases({ ...options, start: '2026-11-11' });
  const busy = await calendar.releases(options);
  assert.equal(busy.stale, true); assert.equal(busy.events.some(event => event.id === 'tvmaze-123'), false);
  assert.ok(busy.events.some(event => event.id === 'cinemeta-tt7654321'));
  release(); await other;
});

test('every seven-day window is padded by one source date on both sides while coverage reports the requested days', async () => {
  const dates = new Set();
  const lateJapan = item({ id: 777, airdate: '2026-11-17', airtime: '01:00', airstamp: '2026-11-17T01:00:00+09:00' }, { ...japanShow, name: 'Padded date series' });
  const calendar = createReleaseCalendar({ ...config, cinemetaEnabled: false, fetchImpl: async url => {
    const parsed = new URL(url);
    if (parsed.pathname === '/schedule/web') dates.add(parsed.searchParams.get('date'));
    return jsonResponse(parsed.pathname === '/schedule' && parsed.searchParams.get('country') === 'JP' && parsed.searchParams.get('date') === '2026-11-17' ? [lateJapan] : []);
  } });
  const value = await calendar.releases(options);
  assert.deepEqual([...dates].sort(), ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15', '2026-11-16', '2026-11-17']);
  assert.deepEqual(value.coverage, { from: '2026-11-10', to: '2026-11-16', note: 'episode-week-and-movie-month' });
  const padded = value.events.find(event => event.id === 'tvmaze-777');
  assert.equal(padded.date, '2026-11-17'); assert.equal(padded.startsAt, '2026-11-16T16:00:00.000Z');
});

test('conflicting local time and ambiguous broadcast/web metadata do not invent precise labels', () => {
  assert.equal(tvEvent(item({ airtime: '12:30', airstamp: '2026-11-10T00:00:00Z' })).precision, 'date');
  const show = { webChannel: { name: 'Synthetic streaming', country: null }, network: { name: 'Synthetic TV', country: { code: 'US' } } };
  const ambiguous = tvEvent(item({}, show)); assert.equal(ambiguous.provider, null); assert.equal(ambiguous.releaseKind, 'release');
  const web = tvEvent(item({}, show), { channel: 'web' }); assert.equal(web.provider, 'Synthetic streaming'); assert.equal(web.releaseKind, 'streaming');
});
