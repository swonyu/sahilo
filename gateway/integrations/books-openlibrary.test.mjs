import test from 'node:test';
import assert from 'node:assert/strict';
import { createOpenLibrary, mapOpenLibrary } from './books-openlibrary.mjs';
import { mountBooksDiscovery, createBooksDiscovery } from './books-discovery.mjs';
const row = { key: '/works/OL123W', title: 'A book', author_name: ['An author'], cover_i: 1234, cover_edition_key: 'OL456M', ratings_average: 4.25, ratings_count: 12, language: ['eng'] };
const json = (data, options = {}) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' }, ...options });
test('normalizes exact work provenance, cover association and valid ratings without granting reading rights', () => {
  const [book] = mapOpenLibrary([row, row, { ...row, key: '/works/OL124W', ratings_average: 0, cover_i: 'evil', cover_edition_key: 'javascript:alert(1)' }, { ...row, key: 'https://evil.example/works/OL123W' }]);
  assert.equal(book.sourceUrl, 'https://openlibrary.org/works/OL123W');
  assert.deepEqual(book.rating, { average: 4.25, count: 12, outOf: 5, source: 'Open Library' });
  assert.equal(book.coverId, 1234);
  assert.equal(book.coverEditionId, 'OL456M');
  assert.equal(book.downloadUrl, null);
  assert.equal(book.accessType, 'metadata_only');
  const rows = mapOpenLibrary([row, row, { ...row, key: '/works/OL124W', ratings_average: 0, cover_i: 'evil' }]);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].rating, null);
  assert.equal(rows[1].coverId, null);
  for (const rating of [{ ratings_average: 6 }, { ratings_count: 0 }, { ratings_count: '12' }, { ratings_count: 1.5 }, { ratings_average: '4.2' }]) assert.equal(mapOpenLibrary([{ ...row, ...rating }])[0].rating, null);
});
test('one in-flight request serves concurrent readers, preserves trend order and caches the small response', async () => {
  let calls = 0, release;
  const wait = new Promise(resolve => { release = resolve; });
  const service = createOpenLibrary({ enabled: true, contact: 'test@example.invalid', fetchImpl: async (url, init) => {
    calls++; assert.equal(new URL(url).hostname, 'openlibrary.org');
    assert.equal(new URL(url).searchParams.get('limit'), '12');
    assert.match(new URL(url).searchParams.get('fields'), /ratings_average/);
    assert.equal(init.redirect, 'error');
    await wait;
    return json({ works: [row, { ...row, key: '/works/OL124W', ratings_average: 5 }] });
  } });
  const a = service.trending(), b = service.trending(); release();
  const results = await Promise.all([a, b]);
  assert.equal(calls, 1); assert.equal(results[0].results[0].id, 'ol-OL123W');
  assert.equal(results[0].stale, false);
  await service.trending(); assert.equal(calls, 1);
});
test('stale trends are labelled and expire, outages back off and respect Retry-After', async () => {
  let time = 0, calls = 0;
  const service = createOpenLibrary({ enabled: true, contact: 'test@example.invalid', now: () => time, trendingTtlMs: 2000, staleTtlMs: 100000,
    fetchImpl: async () => ++calls === 1 ? json({ works: [row] }) : new Response('', { status: 429, headers: { 'retry-after': '120' } }) });
  assert.equal((await service.trending()).status, 'ok');
  time = 2001;
  assert.equal((await service.trending()).stale, true);
  time = 5000; await service.trending(); assert.equal(calls, 2);
  time = 100001; assert.equal((await service.trending()).status, 'unavailable'); assert.equal(calls, 2);
  time = 123000; await service.trending(); assert.equal(calls, 3);
});
test('malformed, excessive, redirect and timeout responses fail honestly', async () => {
  for (const fetchImpl of [
    async () => json({ arbitrary: [] }),
    async () => new Response('x'.repeat(262145), { headers: { 'content-type': 'application/json' } }),
    async () => json({}, { headers: { 'content-type': 'application/json', 'content-length': '999999' } }),
    async () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }),
    async () => new Response('', { status: 302, headers: { location: 'http://127.0.0.1' } }),
    async (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
  ]) {
    const result = await createOpenLibrary({ enabled: true, contact: 'test@example.invalid', fetchImpl, timeoutMs: 5 }).trending();
    assert.equal(result.status, 'unavailable'); assert.deepEqual(result.results, []);
  }
});
test('search and trending share a global request interval; search caches and never returns downloads', async () => {
  let calls = 0, time = 0;
  const service = createOpenLibrary({ enabled: true, contact: 'test@example.invalid', now: () => time, fetchImpl: async url => {
    calls++;
    const u = new URL(url);
    if (u.pathname === '/search.json') {
      assert.equal(u.searchParams.get('author'), 'An author'); assert.equal(u.searchParams.get('limit'), '8');
      return json({ docs: [row] });
    }
    return json({ works: [row] });
  } });
  await service.trending();
  await assert.rejects(service.search('An author', 'author'), /provider_rate_limited/);
  time = 1000;
  assert.equal((await service.search('An author', 'author'))[0].downloadUrl, null);
  await service.search('An author', 'author'); assert.equal(calls, 2);
});
test('authenticated routes and unified search preserve status and content boundaries', async () => {
  const routes = [], auth = () => {};
  const discovery = createBooksDiscovery({ fetchImpl: async url => new URL(url).hostname === 'openlibrary.org' ? json({ docs: [row] }) : json({}), openLibrary: createOpenLibrary({ enabled: true, contact: 'test@example.invalid', fetchImpl: async () => json({ docs: [row] }) }) });
  mountBooksDiscovery({ get: (...args) => routes.push(args) }, { requireAuth: auth, discovery });
  assert.equal(routes.length, 2);
  for (const route of routes) assert.equal(route[1], auth);
  assert.equal(routes[1][0], '/books/api/trending');
  const result = await discovery.search({ query: 'A book', source: 'openlibrary' });
  assert.equal(result.sources.openlibrary, 'ok');
  assert.equal(result.results[0].accessType, 'metadata_only');
  assert.equal((await discovery.search({ query: 'A book', source: 'openlibrary', format: 'pdf' })).results.length, 0);
});

test('rejecting an upstream response aborts its body and releases the shared concurrency slot', async () => {
  let signal, acquired = 0, released = 0;
  const service = createOpenLibrary({ enabled: true, contact: 'test@example.invalid', acquire: () => { acquired++; return () => released++; },
    fetchImpl: async (_url, init) => { signal = init.signal; return new Response('not json', { headers: { 'content-type': 'text/html' } }); } });
  assert.equal((await service.trending()).status, 'unavailable');
  assert.equal(signal.aborted, true); assert.equal(acquired, 1); assert.equal(released, 1);
});

test('trending shares the discovery concurrency cap with other upstream providers', async t => {
  const previous = [process.env.BOOKS_OPENLIBRARY_ENABLED, process.env.BOOKS_OPENLIBRARY_CONTACT];
  process.env.BOOKS_OPENLIBRARY_ENABLED = 'true'; process.env.BOOKS_OPENLIBRARY_CONTACT = 'test@example.invalid';
  t.after(() => ['BOOKS_OPENLIBRARY_ENABLED', 'BOOKS_OPENLIBRARY_CONTACT'].forEach((key, index) => {
    if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index];
  }));
  let active = 0, maximum = 0, release;
  const wait = new Promise(resolve => { release = resolve; });
  const discovery = createBooksDiscovery({ fetchImpl: async url => {
    active++; maximum = Math.max(maximum, active); await wait; active--;
    return new URL(url).pathname.startsWith('/trending/') ? json({ works: [row] }) : json({});
  } });
  const trending = discovery.trending(), searching = discovery.search({ query: 'anything' });
  release(); const [trendResult] = await Promise.all([trending, searching]);
  assert.equal(trendResult.status, 'ok');
  assert.ok(maximum <= 2);
});

test('provider activation is explicit, requires a valid contact and never fetches while held', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return json({ works: [row] }); };
  for (const options of [
    { enabled: false, contact: 'test@example.invalid' }, { enabled: true, contact: '' },
    { enabled: true, contact: 'person@example.invalid\r\nAuthorization: invalid' }, { enabled: 'true', contact: 'test@example.invalid' },
  ]) {
    const service = createOpenLibrary({ ...options, fetchImpl });
    assert.equal(service.enabled, false);
    assert.deepEqual((await service.trending()).results, []);
    assert.equal((await service.trending()).status, 'disabled');
    await assert.rejects(service.search('A book'), /provider_not_enabled/);
  }
  assert.equal(calls, 0);
  const active = createOpenLibrary({ enabled: true, contact: 'test@example.invalid', fetchImpl: async (_url, init) => {
    assert.equal(init.headers.From, 'test@example.invalid');
    assert.match(init.headers['User-Agent'], /StreamioMXBooks\/1\.5 \(test@example.invalid\)/);
    return json({ works: [row] });
  } });
  assert.equal((await active.trending()).status, 'ok');
});
