import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtemp, readFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mountManga } from './manga.mjs';
import { createTaddyFeeds, parseTaddyFeed, taddyFeedId, taddyFeedUrl, TADDY_RIGHTS_URL } from './integrations/manga-public-feeds.mjs';
import { createMangaSourceRegistry } from './integrations/manga-source-registry.mjs';

const ids = n => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const SERIES = ids(1), ISSUE = ids(2), CREATOR = ids(3);
const URL = taddyFeedUrl(SERIES);
const seriesId = 'taddy-sss-' + SERIES;
const bookId = seriesId + '_' + ISSUE;
const storyUrl = `https://ay1.taddy.org/${SERIES}/${ISSUE}/${ids(4)}/story.webp`;
const ACCOUNT = 'a'.repeat(64), OWNER = 'b'.repeat(64), OTHER = 'c'.repeat(64);
const logger = { info() {}, warn() {} };
function feed(series = SERIES) {
  return {
    '@type': 'ComicSeries', identifier: series, url: taddyFeedUrl(series), name: 'قصة عامة · Example',
    inLanguage: 'ARABIC', seriesLayout: 'VERTICAL_SCROLL_TOP_TO_BOTTOM',
    copyrightNotice: 'Copyright notice available at ' + TADDY_RIGHTS_URL.replace('https:', 'http:'),
    feedOwnerEmail: 'private-email@example.test',
    creators: [{ identifier: CREATOR, name: 'Creator Name', url: `https://taddy.org/feeds/sss/creator/${CREATOR}` }],
    coverImage: { base_url: `https://ax1.taddy.org/${series}/${ids(7)}/`, cover_md: 'cover-md.webp' },
    issues: [{ '@type': 'ComicIssue', identifier: ISSUE, name: 'الفصل الأول', stories: [4, 5].map(n => ({
      '@type': 'ComicStory', identifier: ids(n + 30),
      storyImage: { base_url: `https://ay1.taddy.org/${series}/${ISSUE}/${ids(n)}/`, story: 'story.webp' },
    })) }],
  };
}
const json = (body, init = {}) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' }, ...init });

test('canonical metadata destination rejects SSRF and URL normalization tricks before transport', async () => {
  const feeds = createTaddyFeeds({ transport: () => { assert.fail('Unexpected transport'); }, logger });
  for (const value of [URL + '/', URL + '?', URL + '#', URL + '\n', URL.replace('https:', 'http:'),
    URL.replace('taddy.org', 'taddy.org:443'), URL.replace('taddy.org', 'user:secret@taddy.org'),
    URL.replace('taddy.org', 'taddy.org.attacker.test'), URL.replace('taddy.org', '127.0.0.1'),
    URL.replace('/sss/', '/%73ss/'), URL.replace('/sss/', '/path/../sss/'), URL.toUpperCase()]) {
    assert.throws(() => taddyFeedId(value), { code: 'invalid_source' }, value);
    await assert.rejects(feeds.get(value), { code: 'invalid_source' });
  }
  assert.equal(taddyFeedId(URL), SERIES);
});
test('normalization preserves exact public identity, Arabic direction and creator attribution', () => {
  const result = parseTaddyFeed(feed(), SERIES);
  assert.equal(result.issues[0].pages[0], storyUrl);
  assert.equal(result.direction, 'rtl');
  assert.equal(result.layout, 'webtoon');
  assert.equal(result.attribution, 'By Creator Name');
  assert.equal(result.licenseUrl, TADDY_RIGHTS_URL);
  assert.doesNotMatch(JSON.stringify(result), /private-email/);
  assert.throws(() => parseTaddyFeed(feed(), ids(77)), { code: 'unsupported_feed' });
});
test('copyright, premium, blocked and malformed page fields fail closed', () => {
  for (const changes of [{ copyrightNotice: TADDY_RIGHTS_URL + '.other' }, { isBlocked: true },
    { status: 'DELETED' }, { contentRating: 'COMICSERIES_ADULTS' }, { scopesForExclusiveContent: [] }, { dateExclusiveContentIsAvailable: '2000-01-01' }])
    assert.throws(() => parseTaddyFeed({ ...feed(), ...changes }, SERIES), { code: 'source_not_public' });
  const mixed = feed();
  mixed.issues.unshift({ identifier: ids(90), scopesForExclusiveContent: ['premium'], stories: ['never parsed'] });
  assert.deepEqual(parseTaddyFeed(mixed, SERIES).issues.map(issue => issue.id), [ISSUE]);
  for (const base_url of [`https://127.0.0.1/`, `https://ay1.taddy.org:443/${SERIES}/${ISSUE}/${ids(4)}/`,
    `https://ay1.taddy.org/${SERIES}/${ids(9)}/${ids(4)}/`, `https://ay1.taddy.org/${SERIES}/${ISSUE}/%2e%2e/`]) {
    const payload = feed(); payload.issues[0].stories[0].storyImage.base_url = base_url;
    assert.throws(() => parseTaddyFeed(payload, SERIES), { code: 'unsupported_feed' });
  }
  const payload = feed();
  payload.issues[0].stories[0].storyImage.story += '?token=private';
  assert.throws(() => parseTaddyFeed(payload, SERIES), { code: 'unsupported_feed' });
});
test('metadata transport forbids redirects, bounds body and deadline, and sends no private headers', async () => {
  const variants = [
    [new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/' } }), 'source_unavailable'],
    [json(feed(), { headers: { 'content-type': 'application/json', 'content-length': '99999999' } }), 'unsupported_feed'],
    [new Response('x'.repeat(800_000), { headers: { 'content-type': 'application/json' } }), 'unsupported_feed'],
    [new Response('<html/>', { headers: { 'content-type': 'text/html' } }), 'unsupported_feed'],
    [new Response(null, { status: 410 }), 'source_missing'],
  ];
  for (const [response, code] of variants) {
    const adapter = createTaddyFeeds({ transport: (url, options) => {
      assert.equal(url, URL);
      assert.equal(options.redirect, 'manual');
      assert.equal(options.credentials, 'omit');
      assert.deepEqual(Object.keys(options.headers), ['Accept']);
      return response;
    }, logger });
    await assert.rejects(adapter.get(SERIES), { code });
  }
  const hung = createTaddyFeeds({ timeoutMs: 15, logger, transport: () => new Promise(() => {}) });
  await assert.rejects(hung.get(SERIES), { code: 'source_unavailable' });
});
test('concurrent reads coalesce and expired metadata is never served after revocation or provider failure', async () => {
  let now = 0, calls = 0, response = () => json(feed());
  const feeds = createTaddyFeeds({ now: () => now, ttlMs: 1000, logger, transport: () => { calls++; return response(); } });
  await Promise.all(Array.from({ length: 6 }, () => feeds.get(SERIES)));
  assert.equal(calls, 1);
  now = 900;
  await feeds.get(SERIES);
  assert.equal(calls, 1);
  now = 1000; response = () => json({ ...feed(), copyrightNotice: 'revoked' });
  await assert.rejects(feeds.get(SERIES), { code: 'source_not_public' });
  await assert.rejects(feeds.get(SERIES), { code: 'source_not_public' });
  assert.equal(calls, 2);
  now = 2000; response = () => { throw new Error('private upstream detail'); };
  await assert.rejects(feeds.get(SERIES), { code: 'source_unavailable' });
  assert.equal(calls, 3);
});
test('provider concurrency and Retry-After constrain uncached metadata traffic', async () => {
  let now = 0, calls = 0;
  const release = [];
  const feeds = createTaddyFeeds({ now: () => now, logger, transport: () => {
    calls++;
    return new Promise(resolve => release.push(resolve));
  } });
  const work = Array.from({ length: 4 }, (_, i) => feeds.get(ids(60 + i)));
  await assert.rejects(feeds.get(ids(64)), { code: 'source_busy' });
  for (const resolve of release) resolve(new Response(null, { status: 429, headers: { 'retry-after': '30' } }));
  assert((await Promise.allSettled(work)).every(result => result.reason?.code === 'source_busy'));
  now = 29_999;
  await assert.rejects(feeds.get(ids(64)), { code: 'source_busy' });
  assert.equal(calls, 4);
  now = 30_000;
  const lookup = feeds.get(ids(64));
  release.at(-1)(json(feed(ids(64))));
  assert.equal((await lookup).id, ids(64));
  assert.equal(calls, 5);
});
test('registry bounds per-account and total additions, persists only public IDs, and tombstones owner removals', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'manga-source-registry-'));
  let now = 0, calls = 0;
  const feeds = createTaddyFeeds({ now: () => now, logger, transport(url) { calls++; return json(feed(taddyFeedId(url))); } });
  const make = () => createMangaSourceRegistry({ dataDirectory: dir, now: () => now, feeds });
  const registry = make();
  try {
    const concurrent = await Promise.all([registry.add(ACCOUNT, URL), registry.add(OTHER, URL)]);
    assert.deepEqual(concurrent.map(result => result.duplicate).sort(), [false, true]);
    assert.equal(calls, 1);
    // Either account may acquire the filesystem lock first. Exercise the actual
    // creator's quota rather than assuming Promise.all completion order.
    const creator = concurrent[0].duplicate ? OTHER : ACCOUNT;
    for (let n = 10; n < 15; n++) await registry.add(creator, taddyFeedUrl(ids(n)));
    await assert.rejects(registry.add(creator, taddyFeedUrl(ids(15))), { status: 429, code: 'source_rate_limited' });
    now = 600_000;
    await assert.rejects(registry.add(creator, taddyFeedUrl(ids(15))), { status: 409, code: 'source_account_limit' });
    for (let n = 30; n < 48; n++) await registry.add(String(Math.floor(n / 6)).repeat(64), taddyFeedUrl(ids(n)));
    await assert.rejects(registry.add(OWNER, taddyFeedUrl(ids(90))), { status: 409, code: 'source_limit' });
    const registryFile = join(dir, 'manga', 'public-feeds.json');
    assert.equal((await stat(registryFile)).mode & 0o777, 0o600);
    const data = await readFile(registryFile, 'utf8');
    assert.doesNotMatch(data, /taddy\.org|Creator Name|private-email|story\.webp/);
    assert(!data.includes(ACCOUNT));
    assert.match(data, new RegExp(SERIES));
    await registry.remove(SERIES);
    await assert.rejects(make().resolve(SERIES), { code: 'source_missing' });
    await assert.rejects(make().add(OTHER, URL), { status: 410, code: 'source_removed' });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'manga-source-http-'));
  let now = 0, payload = feed(), calls = 0;
  const feeds = createTaddyFeeds({ now: () => now, ttlMs: 1000, logger,
    transport(url) { calls++; assert.equal(url, URL); return json(payload); } });
  const app = express();
  mountManga(app, {
    dataDirectory: dir, now: () => now, owners: new Set(['owner']), publicFeeds: feeds,
    requireAuth(req, res, next) {
      const id = req.get('x-test-identity');
      if (!id) return res.sendStatus(401);
      req.auth = { accountId: id, username: id === OWNER ? 'owner' : 'viewer' };
      next();
    },
    originCheck(req, res, next) { return req.get('origin') === 'https://streamio.test' ? next() : res.sendStatus(403); },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  return {
    get calls() { return calls; },
    advance(next) { now += 1001; payload = next; },
    async req(path, { method = 'GET', who = ACCOUNT, body, origin = 'https://streamio.test', ...headers } = {}) {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/manga/api${path}`, {
        method, headers: { ...(who ? { 'x-test-identity': who } : {}), origin,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, headers: res.headers,
        body: res.headers.get('content-type')?.includes('json') ? await res.json() : await res.arrayBuffer() };
    },
  };
}

test('authenticated add, shared reading, isolated exact progress, removal and no remote bytes or archive', async t => {
  const f = await fixture(t);
  const add = options => f.req('/sources/public', { method: 'POST', body: { url: URL }, ...options });
  assert.equal((await f.req('/sources/public', { who: null })).status, 401);
  assert.equal((await add({ who: null })).status, 401);
  assert.equal((await add({ origin: 'https://evil.test' })).status, 403);
  assert.equal((await f.req('/sources/public', { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await f.req('/sources/public', { origin: 'https://evil.test' })).status, 403);
  assert.equal((await add({ body: { url: URL, authorization: 'private' } })).status, 400);
  assert.equal((await add({ body: { url: URL + 'x'.repeat(600) } })).status, 413);
  assert.equal((await f.req(`/reader/books/${bookId}/page-source/1`)).status, 404);
  assert.equal(f.calls, 0);
  assert.equal((await add()).status, 201);
  assert.equal((await add({ who: OTHER })).body.duplicate, true);
  const listing = await f.req('/sources/public', { who: OTHER });
  assert.equal(listing.body.canRemove, false);
  assert.equal(listing.body.entries[0].seriesId, seriesId);
  assert.doesNotMatch(JSON.stringify(listing.body), new RegExp(ACCOUNT + '|private-email'));
  assert.equal((await f.req('/reader/series')).body.items[0].id, 'color-study');
  const publicSeries = (await f.req('/reader/series?source=taddy-sss&q=%D9%82%D8%B5%D8%A9')).body;
  assert.equal(publicSeries.items[0].id, seriesId);
  assert.equal(publicSeries.incomplete, false);
  assert.equal((await f.req('/reader/series?source=anything')).status, 400);
  const chapters = await f.req(`/reader/series/${seriesId}/books`);
  assert.equal(chapters.body.items[0].id, bookId);
  assert.equal(chapters.body.items[0].downloadable, false);
  assert.equal(chapters.body.items[0].pageDelivery, 'original-url');
  const source = await f.req(`/reader/books/${bookId}/page-source/1`, { who: OTHER });
  assert.deepEqual(source.body, { url: storyUrl });
  assert.equal(source.headers.get('cache-control'), 'private, no-store');
  assert.equal((await f.req(`/reader/books/${bookId}/page-source/3`)).status, 404);
  assert.equal((await f.req(`/reader/books/${bookId}/pages/1`)).status, 404);
  assert.equal((await f.req(`/reader/books/${bookId}/download`)).status, 404);
  assert.equal((await f.req(`/reader/books/${seriesId}_${ids(77)}/page-source/1`)).status, 404);
  assert.equal((await f.req('/reader/books/color-study-e1/pages/1')).status, 200);
  const progress = { page: 2, completed: false, position: { offset: 0.46, mode: 'webtoon', direction: 'rtl', fit: 'width' } };
  const saved = await f.req(`/reader/books/${bookId}/progress`, { method: 'POST', body: progress });
  assert.deepEqual(saved.body.position, progress.position);
  assert.equal((await f.req(`/reader/series/${seriesId}/resume`)).body.book.page, 2);
  assert.deepEqual((await f.req('/reader/continue', { who: OTHER })).body.items, []);
  assert.equal((await f.req(`/reader/series/${seriesId}/resume`, { who: OTHER })).body.book.page, 1);
  assert.equal((await f.req(`/reader/books/${bookId}/progress`, { method: 'POST', body: progress, origin: 'https://evil.test' })).status, 403);
  assert.equal((await f.req(`/sources/public/${SERIES}`, { method: 'DELETE' })).status, 403);
  assert.equal((await f.req(`/sources/public/${SERIES}`, { method: 'DELETE', who: OWNER, origin: 'https://evil.test' })).status, 403);
  assert.equal((await f.req(`/sources/public/${SERIES}`, { method: 'DELETE', who: OWNER })).status, 200);
  assert.equal((await f.req(`/reader/books/${bookId}/page-source/1`)).status, 404);
  assert.deepEqual((await f.req('/reader/continue')).body.items, []);
  assert.equal((await add()).status, 410);
  assert.equal(f.calls, 1);
});

test('rights changes after expiry remove page access and discovery without retaining stale creator data', async t => {
  const f = await fixture(t);
  assert.equal((await f.req('/sources/public', { method: 'POST', body: { url: URL } })).status, 201);
  f.advance({ ...feed(), copyrightNotice: 'rights revoked' });
  assert.equal((await f.req(`/reader/books/${bookId}/page-source/1`)).status, 404);
  const publicSeries = (await f.req('/reader/series?source=taddy-sss')).body;
  assert.deepEqual(publicSeries.items, []);
  assert.equal(publicSeries.incomplete, true);
  const [entry] = (await f.req('/sources/public')).body.entries;
  assert.equal(entry.available, false);
  assert.equal(entry.title, undefined);
  assert.equal(entry.code, 'source_not_public');
});
