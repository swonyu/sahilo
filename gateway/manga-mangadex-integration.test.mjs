// Disposable real gateway/account wiring with synthetic documented MangaDex responses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { createGateway } from './server.mjs';
import { UserStore, passwordHash } from './store.mjs';

const ORIGIN = 'https://mangadex-gateway.test';
const PASSWORD = 'Synthetic-local-test-only-123';
const POLICY = '/manga/api/sources/mangadex/removals';
const MANGA = '11111111-1111-4111-8111-111111111111';
const CHAPTER_EN = '22222222-2222-4222-8222-222222222222';
const CHAPTER_AR = '33333333-3333-4333-8333-333333333333';
const GROUP = '44444444-4444-4444-8444-444444444444';
const ONE_PIECE = 'a1c7c817-4e59-43b7-9365-09675a149a6f';
const OP_CHAPTER = '55555555-5555-4555-8555-555555555555';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==', 'base64');
const response = data => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
const json = result => JSON.parse(result.text);
const entry = (kind = 'manga', language = 'en', id = MANGA) => ({ kind, id, language });
const seriesPath = language => `/manga/api/reader/series?source=mangadex-${language}`;
const booksPath = language => `/manga/api/reader/series/md-${language}-${MANGA}/books`;
const bookPath = language => `/manga/api/reader/books/md-${language}-${language === 'en' ? CHAPTER_EN : CHAPTER_AR}`;

function upstreamFixture() {
  const calls = [];
  const manga = id => ({ id, type: 'manga', attributes: {
    title: { en: id === ONE_PIECE ? 'One Piece' : 'Original fixture' }, description: { en: 'Original synthetic fixture only.' }, contentRating: 'safe',
  }, relationships: [] });
  const chapter = (id, language, mangaId = MANGA) => ({ id, type: 'chapter', attributes: {
    chapter: '1', title: 'Original fixture chapter', translatedLanguage: language,
    externalUrl: null, pages: 1, isUnavailable: false,
  }, relationships: [{ id: mangaId, type: 'manga' },
    { id: GROUP, type: 'scanlation_group', attributes: { name: 'Original fixture creators' } }] });
  const collection = (data, url) => ({ result: 'ok', response: 'collection', data,
    limit: Number(url.searchParams.get('limit') || 24), offset: Number(url.searchParams.get('offset') || 0), total: data.length });
  return { calls, fetch: async (value, options = {}) => {
    const url = new URL(value);
    calls.push({ origin: url.origin, path: url.pathname, method: options.method || 'GET' });
    if (url.href === 'https://api.mangadex.network/report') {
      assert.equal(options.method, 'POST');
      assert.equal(JSON.parse(options.body).success, true);
      return response({});
    }
    if (url.origin === 'https://fixture.mangadex.network') {
      assert.equal(options.method || 'GET', 'GET');
      assert.equal(url.pathname, `/data/${'a'.repeat(32)}/1-${'b'.repeat(64)}.png`);
      return new Response(PNG, { headers: { 'content-type': 'image/png', 'content-length': String(PNG.length) } });
    }
    assert.equal(url.origin, 'https://api.mangadex.org', 'no media or unexpected service is requested');
    assert.equal(options.method || 'GET', 'GET', 'gateway never writes upstream progress');
    if (/^\/at-home\/server\/[a-f0-9-]+$/.test(url.pathname)) return response({ result: 'ok',
      baseUrl: 'https://fixture.mangadex.network', chapter: { hash: 'a'.repeat(32),
        data: [`1-${'b'.repeat(64)}.png`], dataSaver: [`1-${'b'.repeat(64)}.jpg`] } });
    if (url.pathname === '/manga') return response(collection([manga(MANGA), manga(ONE_PIECE)], url));
    const feed = /^\/manga\/([^/]+)\/feed$/.exec(url.pathname);
    if (feed) {
      const language = url.searchParams.get('translatedLanguage[]');
      assert.ok(['en', 'ar'].includes(language));
      return response(collection([chapter(feed[1] === ONE_PIECE ? OP_CHAPTER : language === 'en' ? CHAPTER_EN : CHAPTER_AR,
        language, feed[1])], url));
    }
    const title = /^\/manga\/([^/]+)$/.exec(url.pathname);
    if (title) return response({ result: 'ok', response: 'entity', data: manga(title[1]) });
    const item = /^\/chapter\/([^/]+)$/.exec(url.pathname);
    if (item) return response({ result: 'ok', response: 'entity', data: chapter(item[1], item[1] === CHAPTER_AR ? 'ar' : 'en',
      item[1] === OP_CHAPTER ? ONE_PIECE : MANGA) });
    throw new Error(`Unexpected synthetic upstream path: ${url.pathname}`);
  } };
}

async function fixture(t, gatewayOptions = { mangadexDiagnostic: true }) {
  const dir = await mkdtemp(join(tmpdir(), 'manga-dex-gateway-'));
  const usersFile = join(dir, 'users.json'), addonsFile = join(dir, 'addons.json');
  const store = new UserStore(usersFile);
  for (const username of ['owner', 'viewer']) await store.update(username, async () => ({
    ...(await passwordHash(PASSWORD)), profileMarker: randomBytes(32).toString('base64url'),
    revision: randomBytes(16).toString('hex'),
  }));
  await writeFile(addonsFile, '[]');
  const upstream = upstreamFixture();
  let gateway;
  const start = async () => {
    gateway = createGateway({ publicOrigin: ORIGIN, privateOrigin: '', usersFile, addonsFile,
      privateMangaConfigFile: '', suwayomiMangaConfigFile: '', directWeb: true, secureCookie: true,
      trustedConnectorIP: '', atlasUsers: ['owner'], recoveryMailer: { enabled: false }, readHost: async () => ({}),
      webTarget: 'http://127.0.0.1:1', serverTarget: 'http://127.0.0.1:1',
      mangadexFetch: upstream.fetch, logger: { info() {}, warn() {} },
      ...gatewayOptions,
    });
    await new Promise(resolve => gateway.server.listen(0, '127.0.0.1', resolve));
  };
  const stop = async () => {
    if (!gateway) return;
    gateway.server.closeAllConnections();
    await new Promise(resolve => gateway.server.close(resolve));
    await gateway.settle(); gateway = null;
  };
  t.after(async () => { await stop(); await rm(dir, { recursive: true, force: true }); });
  await start();
  const request = (path, { method = 'GET', cookie, headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: gateway.server.address().port, path, method,
      headers: { Host: 'mangadex-gateway.test', Accept: 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject); req.end(body);
  });
  const login = async username => {
    const result = await request('/login', { method: 'POST', headers: { Origin: ORIGIN,
      'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ username, password: PASSWORD }).toString() });
    assert.equal(result.status, 303);
    return result.headers['set-cookie'].find(value => value.startsWith('__Host-stremio_session=')).split(';')[0];
  };
  const add = (cookie, value, options = {}) => request(POLICY, { method: 'POST', cookie,
    body: JSON.stringify(value), ...options, headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...options.headers } });
  const remove = (cookie, value, options = {}) => request(`${POLICY}/${value.kind}/${value.id}?language=${value.language}`, {
    method: 'DELETE', cookie, ...options, headers: { Origin: ORIGIN, ...options.headers } });
  return { request, login, add, remove, calls: upstream.calls, dir, restart: async (nextGatewayOptions = gatewayOptions) => {
    await stop(); gatewayOptions = nextGatewayOptions; await start();
  } };
}

test('MangaDex stays disabled by default despite environment flags while other readers and removal records remain available', async t => {
  const flags = ['MANGADEX_DIAGNOSTIC', 'STREAMIO_MANGADEX_DIAGNOSTIC'];
  const previous = flags.map(key => process.env[key]);
  flags.forEach(key => { process.env[key] = 'true'; });
  t.after(() => flags.forEach((key, index) => {
    if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index];
  }));
  const f = await fixture(t, { privateMangaReader: { progressScope: 'private-gateway-fixture',
    hasAccount: () => true, status: async () => ({ available: true, source: 'private' }) } });
  const owner = await f.login('owner');
  const session = json(await f.request('/manga/api/session', { cookie: owner }));
  assert.deepEqual(session.mangadexSources, []);
  assert.equal(session.publicReadingSources, true);
  assert.equal(session.privateReader, true);
  for (const source of ['', '?source=taddy-sss', '?source=private']) {
    const response = await f.request(`/manga/api/reader/status${source}`, { cookie: owner });
    assert.equal(response.status, 200); assert.equal(json(response).available, true);
  }
  assert.equal((await f.request('/manga/api/reader/series', { cookie: owner })).status, 200);
  for (const path of [seriesPath('en'), seriesPath('ar'), booksPath('en'), bookPath('ar'),
    '/manga/api/reader/status?source=mangadex-en', `${bookPath('en')}/pages/1`]) {
    assert.equal((await f.request(path, { cookie: owner })).status, 404, path);
  }
  assert.equal(f.calls.length, 0, 'disabled source must never call the injected public transport');
  assert.equal((await f.add(owner, entry())).status, 200);
  await f.restart();
  const policy = await f.request(POLICY, { cookie: await f.login('owner') });
  assert.equal(policy.status, 200);
  assert.ok(policy.text.includes(MANGA), 'restart must preserve operator removal records');
  assert.equal(f.calls.length, 0);
});

test('only literal diagnostic true enables native adapters; trusted reader injection remains independent', async t => {
  const disabled = await fixture(t, { mangadexDiagnostic: 'true' });
  const disabledOwner = await disabled.login('owner');
  assert.deepEqual(json(await disabled.request('/manga/api/session', { cookie: disabledOwner })).mangadexSources, []);
  assert.equal(disabled.calls.length, 0);
  const injected = await fixture(t, { mangadexReaders: [{ source: 'mangadex-en', progressScope: 'diagnostic-injected-reader',
    book: async () => { throw new Error('No injected content request expected'); },
    status: async () => ({ available: true, source: 'mangadex-en' }) }] });
  const owner = await injected.login('owner');
  assert.deepEqual(json(await injected.request('/manga/api/session', { cookie: owner })).mangadexSources, ['mangadex-en']);
  assert.equal((await injected.request('/manga/api/reader/status?source=mangadex-en', { cookie: owner })).status, 200);
  assert.equal(injected.calls.length, 0);
});

test('MangaDex removal API requires owner, same origin, strict bounded JSON and current account', async t => {
  const f = await fixture(t), owner = await f.login('owner'), viewer = await f.login('viewer');
  for (const cookie of [undefined, viewer]) {
    const expected = cookie ? 403 : 401;
    assert.equal((await f.request(POLICY, { cookie })).status, expected);
    assert.equal((await f.add(cookie, entry())).status, expected);
    assert.equal((await f.remove(cookie, entry())).status, expected);
  }
  const ownerId = json(await f.request('/manga/api/session', { cookie: owner })).accountId;
  assert.equal((await f.add(viewer, entry(), { headers: { 'X-Streamio-Account': ownerId } })).status, 409);
  for (const method of ['GET', 'POST', 'DELETE']) {
    const path = method === 'DELETE' ? `${POLICY}/manga/${MANGA}` : POLICY;
    const denied = await f.request(path, { method, cookie: owner, headers: { Origin: 'https://other.test',
      'Content-Type': 'application/json' }, ...(method === 'POST' ? { body: JSON.stringify(entry()) } : {}) });
    assert.equal(denied.status, 403);
  }
  assert.equal((await f.request(POLICY, { cookie: owner, headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  for (const value of [[], {}, null, { ...entry(), id: '../secret' }, { ...entry(), kind: 'language' },
    { ...entry(), language: 'fr' }, { ...entry(), extra: true }, { ...entry(), id: MANGA.toUpperCase().replace('1', 'A') }]) {
    assert.equal((await f.add(owner, value)).status, 400, JSON.stringify(value));
  }
  const malformed = await f.add(owner, entry(), { body: '{"secret":"fixture-only",' });
  assert.equal(malformed.status, 400); assert.doesNotMatch(malformed.text, /fixture-only/);
  assert.equal((await f.add(owner, entry(), { headers: { 'Content-Type': 'text/plain' } })).status, 400);
  assert.equal((await f.add(owner, entry(), { headers: { 'Content-Encoding': 'gzip' } })).status, 400);
  assert.equal((await f.add(owner, entry(), { body: ' '.repeat(513) + JSON.stringify(entry()) })).status, 413);
  assert.equal((await f.remove(owner, { ...entry(), id: 'not-a-uuid' })).status, 400);
  const state = await f.request(POLICY, { cookie: owner });
  assert.equal(state.status, 200); assert.deepEqual(json(state), { entries: [] });
  assert.equal(state.headers['cache-control'], 'private, no-store');
  assert.equal(f.calls.length, 0, 'policy validation makes no provider calls');
});

test('MangaDex removals deduplicate independent of JSON key order and persist across gateway recreation', async t => {
  const f = await fixture(t); let owner = await f.login('owner');
  assert.equal((await f.add(owner, entry())).status, 200);
  assert.equal((await f.add(owner, { language: 'en', id: MANGA, kind: 'manga' })).status, 200);
  assert.deepEqual(json(await f.request(POLICY, { cookie: owner })).entries, [entry()]);
  const saved = JSON.parse(await readFile(join(f.dir, 'manga', 'mangadex-removals.json'), 'utf8'));
  assert.deepEqual(saved.entries, [entry()]);
  await f.restart(); owner = await f.login('owner');
  const viewer = await f.login('viewer');
  assert.deepEqual(json(await f.request(POLICY, { cookie: owner })).entries, [entry()]);
  assert.equal((await f.request(bookPath('en'), { cookie: viewer })).status, 404);
  assert.equal((await f.remove(owner, entry())).status, 200);
  assert.equal((await f.request(bookPath('en'), { cookie: viewer })).status, 200);
  assert.deepEqual(json(await f.request(POLICY, { cookie: owner })).entries, []);
});

test('MangaDex series, chapter and group removals immediately affect all accounts but only the selected language', async t => {
  const f = await fixture(t), owner = await f.login('owner'), viewer = await f.login('viewer');
  for (const cookie of [owner, viewer]) for (const language of ['en', 'ar']) {
    assert.equal((await f.request(bookPath(language), { cookie })).status, 200);
    assert.equal((await f.request(booksPath(language), { cookie })).status, 200);
  }
  for (const value of [entry(), entry('chapter', 'en', CHAPTER_EN), entry('group', 'en', GROUP)]) {
    assert.equal((await f.add(owner, value)).status, 200);
    for (const cookie of [owner, viewer]) {
      assert.equal((await f.request(bookPath('en'), { cookie })).status, 404, value.kind);
      assert.equal((await f.request(bookPath('ar'), { cookie })).status, 200, value.kind);
      const listed = await f.request(booksPath('en'), { cookie });
      if (value.kind === 'manga') assert.equal(listed.status, 404);
      else { assert.equal(listed.status, 200); assert.deepEqual(json(listed).items, []); }
    }
    if (value.kind === 'manga') assert.ok(!json(await f.request(seriesPath('en'), { cookie: viewer })).items.some(item => item.id === `md-en-${MANGA}`));
    assert.equal((await f.remove(owner, value)).status, 200);
    assert.equal((await f.request(bookPath('en'), { cookie: viewer })).status, 200);
  }
  assert.equal((await f.add(owner, entry('group', 'all', GROUP))).status, 200);
  for (const language of ['en', 'ar']) assert.equal((await f.request(bookPath(language), { cookie: viewer })).status, 404);
  assert.ok(f.calls.every(call => call.method === 'GET'));
});

test('English One Piece restriction cannot be cleared through owner removal controls or direct reader IDs', async t => {
  const f = await fixture(t), owner = await f.login('owner'), viewer = await f.login('viewer');
  assert.equal((await f.add(owner, entry('manga', 'en', ONE_PIECE))).status, 200);
  assert.equal((await f.remove(owner, entry('manga', 'en', ONE_PIECE))).status, 200);
  assert.deepEqual(json(await f.request(POLICY, { cookie: owner })).entries, []);
  for (const cookie of [owner, viewer]) {
    const list = await f.request(seriesPath('en'), { cookie });
    assert.equal(list.status, 200);
    assert.ok(!json(list).items.some(item => item.id === `md-en-${ONE_PIECE}`));
    for (const path of [`/manga/api/reader/series/md-en-${ONE_PIECE}/books`,
      `/manga/api/reader/books/md-en-${OP_CHAPTER}`, `/manga/api/reader/books/md-en-${OP_CHAPTER}/pages/1`]) {
      assert.equal((await f.request(path, { cookie })).status, 404);
    }
  }
  assert.ok(!f.calls.some(call => call.path.startsWith('/at-home/')), 'restricted pages never reach media discovery');
});

test('MangaDex local progress stays account and language scoped without upstream writes', async t => {
  const f = await fixture(t), owner = await f.login('owner'), viewer = await f.login('viewer');
  const ownerId = json(await f.request('/manga/api/session', { cookie: owner })).accountId;
  const saved = await f.request(`${bookPath('en')}/progress`, { cookie: owner, method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'X-Streamio-Account': ownerId },
    body: JSON.stringify({ page: 1, completed: true, position: { offset: 0.4, mode: 'webtoon', direction: 'rtl', fit: 'width' } }) });
  assert.equal(saved.status, 200); assert.equal(json(saved).completed, true);
  const restored = json(await f.request(bookPath('en'), { cookie: owner }));
  assert.equal(restored.completed, true); assert.equal(restored.position.offset, 0.4);
  for (const [cookie, language] of [[viewer, 'en'], [owner, 'ar']]) {
    const untouched = await f.request(bookPath(language), { cookie });
    assert.equal(untouched.status, 200); assert.equal(json(untouched).completed, false);
    assert.equal(json(untouched).position, undefined);
  }
  const count = f.calls.length;
  const crossed = await f.request(`${bookPath('en')}/pages/1?account=${ownerId}`, { cookie: viewer });
  assert.equal(crossed.status, 409); assert.equal(json(crossed).code, 'account_changed');
  assert.equal(f.calls.length, count, 'account mismatch is rejected before provider access');
  assert.ok(f.calls.every(call => call.method === 'GET'));
});

test('default-off restart hides saved MangaDex Continue and resume without deleting progress or calling upstream', async t => {
  const f = await fixture(t);
  let owner = await f.login('owner');
  const ownerId = json(await f.request('/manga/api/session', { cookie: owner })).accountId;
  const saved = await f.request(`${bookPath('en')}/progress`, { cookie: owner, method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'X-Streamio-Account': ownerId },
    body: JSON.stringify({ page: 1, completed: true, position: { offset: 0.4, mode: 'webtoon', direction: 'rtl', fit: 'width' } }) });
  assert.equal(saved.status, 200);
  const enabled = await f.request('/manga/api/reader/continue', { cookie: owner });
  assert.equal(enabled.status, 200);
  const continued = json(enabled).items.find(book => book.id === `md-en-${CHAPTER_EN}`);
  assert.ok(continued, 'positive control: saved chapter is offered while its reader is enabled');
  assert.equal(continued.position.offset, 0.4);
  assert.equal(continued.completed, true);
  const progressFiles = async () => {
    const folder = join(f.dir, 'manga', 'reader-resume-v1');
    const names = (await readdir(folder, { recursive: true })).filter(name => name.endsWith('.json')).sort();
    return Promise.all(names.map(async name => ({ name, bytes: await readFile(join(folder, name)) })));
  };
  const before = await progressFiles();
  assert.ok(before.length, 'a persisted progress record must exist before restarting');
  const calls = f.calls.length;
  await f.restart({});
  owner = await f.login('owner');
  const session = json(await f.request('/manga/api/session', { cookie: owner }));
  assert.equal(session.accountId, ownerId);
  assert.deepEqual(session.mangadexSources, []);
  const disabled = await f.request('/manga/api/reader/continue', { cookie: owner });
  assert.equal(disabled.status, 200);
  assert.ok(json(disabled).items.every(book => !/^md-(?:en|ar)-/.test(book.id)), 'stored history cannot enable a reader');
  for (const path of [bookPath('en'), `/manga/api/reader/series/md-en-${MANGA}/resume`, `${bookPath('en')}/pages/1`]) {
    assert.equal((await f.request(path, { cookie: owner })).status, 404, path);
  }
  assert.equal(f.calls.length, calls, 'disabled discovery, Continue and direct routes make no upstream requests');
  assert.deepEqual(await progressFiles(), before, 'disabling a reader must preserve every saved progress file byte');
});

test('owner removals stop page delivery immediately after warming MangaDex AtHome caches', async t => {
  const f = await fixture(t), owner = await f.login('owner'), viewer = await f.login('viewer');
  const mediaCalls = () => f.calls.filter(call => call.origin === 'https://fixture.mangadex.network').length;
  const page = language => f.request(`${bookPath(language)}/pages/1`, { cookie: viewer });
  for (const value of [entry(), entry('chapter', 'en', CHAPTER_EN), entry('group', 'en', GROUP)]) {
    const warmed = await page('en');
    assert.equal(warmed.status, 200); assert.equal(warmed.headers['content-type'], 'image/png');
    assert.equal((await page('ar')).status, 200);
    assert.equal((await f.add(owner, value)).status, 200);
    const count = mediaCalls();
    assert.equal((await page('en')).status, 404, value.kind);
    assert.equal(mediaCalls(), count, 'blocked page does not reuse or fetch image bytes');
    assert.equal((await page('ar')).status, 200);
    assert.equal((await f.remove(owner, value)).status, 200);
  }
  assert.ok(f.calls.some(call => call.origin === 'https://api.mangadex.network'));
  assert.ok(f.calls.every(call => call.method === 'GET' || call.origin === 'https://api.mangadex.network'),
    'only the documented delivery-report endpoint receives a POST');
});
