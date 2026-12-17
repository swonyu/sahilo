import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, chmod, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGateway } from './server.mjs';
import { UserStore, passwordHash } from './store.mjs';
import { createFixtureClient } from './test-support/http-client.mjs';
import { createPrivateAddons } from './private-addons.mjs';
import http from 'node:http';

// Synthetic values only. No network provider is contacted by these tests.
const ORIGIN = 'https://streamio.example.com';
const CANARY = 'fixture-only-private-value-9ab37';
const PRIVATE = `https://provider.example.com/apikey=${CANARY}/manifest.json?apikey=${CANARY}`;
const addon = { transportUrl: PRIVATE, privateMetadata: { account: CANARY }, flags: { protected: false },
  manifest: { id: 'fixture.torbox', name: 'Fixture TorBox', version: '1.0.0', types: ['movie', 'series'],
    description: `Do not publish ${CANARY}`, logo: `https://provider.example.com/${CANARY}/logo.png`,
    behaviorHints: { configurable: true, configurationRequired: false },
    resources: ['catalog', 'meta', 'stream', 'subtitles'],
    catalogs: [{ id: 'top', type: 'movie', name: 'Top', extra: [{ name: 'search' }, { name: 'skip' }] }] } };

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'streamio-private-addons-'));
  const usersFile = join(dir, 'users.json'), addonsFile = join(dir, 'site-addons.json');
  await writeFile(addonsFile, JSON.stringify([options.fixtureAddon ?? addon]));
  const store = new UserStore(usersFile);
  for (const username of ['owner', 'viewer']) await store.update(username, async () => ({
    ...await passwordHash('Only-fixture-password-123'), profileMarker: username, revision: username,
  }));
  const calls = [];
  let reply = () => ({ streams: [{ name: 'Fixture 4K', url: 'https://media.example.com/movie.mp4' }] });
  const runtime = createGateway({ publicOrigin: ORIGIN, directWeb: true, sharedAddons: true, privateAddonTransport: true,
    usersFile, addonsFile, atlasUsers: ['owner'], recoveryMailer: { enabled: false }, logger: { warn() {} },
    addonTransport: async (url, init) => { calls.push({ url: String(url), init }); return new Response(JSON.stringify(reply(url)), {
      status: 200, headers: { 'content-type': 'application/json' },
    }); }, ...options });
  await new Promise(resolve => runtime.server.listen(0, '127.0.0.1', resolve));
  const localOrigin = `http://127.0.0.1:${runtime.server.address().port}`;
  const client = createFixtureClient(localOrigin, {
    server: runtime.server, headers: { Host: new URL(ORIGIN).host },
  });
  t.after(async () => { await runtime.settle(); runtime.server.closeAllConnections(); await new Promise(r => runtime.server.close(r)); await rm(dir, { recursive: true, force: true }); });
  const login = async username => {
    const r = await client.request('/login', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ username, password: 'Only-fixture-password-123' }).toString() });
    return r.headers.get('set-cookie').split(';')[0];
  };
  const owner = await login('owner'), viewer = await login('viewer');
  const request = (path, cookie = viewer, init = {}) => client.request(path, { ...init, headers: {
    Accept: 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...init.headers,
  } });
  const config = async () => (await request('/site-config.json')).json();
  const change = (operation, value, cookie = owner) => request('/site-addons', cookie, { method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ operation, addon: value }) });
  return { dir, localOrigin, request, config, change, owner, viewer, calls, setReply: value => { reply = value; } };
}

const sourcePath = async f => new URL((await f.config()).addonDescriptors[0].transportUrl).pathname;
const pathFor = async (f, tail) => (await sourcePath(f)).replace('manifest.json', tail);

test('shared config contains stable authenticated opaque descriptors and no private values', async t => {
  const f = await fixture(t);
  const first = await f.config(), second = await f.config();
  assert.ok(!JSON.stringify(first).includes(CANARY), 'configured private values must not reach site config');
  assert.equal(first.privateAddonTransport, true);
  assert.deepEqual(first.addonDescriptors, second.addonDescriptors);
  const safe = first.addonDescriptors[0];
  assert.match(safe.transportUrl, /^https:\/\/streamio\.example\.com\/site-addon-resource\/[a-f0-9]{64}\/manifest\.json$/);
  assert.match(safe.legacyTransportHash, /^[a-f0-9]{64}$/);
  assert.equal(safe.privateMetadata, undefined);
  assert.equal(safe.manifest.behaviorHints.configurable, false);
  assert.ok((await readFile(join(f.dir, 'site-addons.json'), 'utf8')).includes(CANARY), 'private storage is preserved');
});

test('actual gateway forwards declared stream paths with private config only server-side', async t => {
  const f = await fixture(t);
  const descriptor = (await f.config()).addonDescriptors[0];
  const path = new URL(descriptor.transportUrl).pathname.replace('manifest.json', 'stream/series/tt123:1:2.json');
  const r = await f.request(path);
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).streams, [{ name: 'Fixture 4K', url: 'https://media.example.com/movie.mp4' }]);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, PRIVATE.replace('manifest.json', 'stream/series/tt123:1:2.json'));
  assert.equal(new Headers(f.calls[0].init.headers).get('cookie'), null);
  assert.equal(f.calls[0].init.redirect, 'manual');
});

test('manifest, catalog search, metadata and Arabic/English subtitle resource paths work', async t => {
  const f = await fixture(t);
  const base = await sourcePath(f);
  const manifestResponse = await f.request(base);
  assert.equal(manifestResponse.status, 200);
  assert.ok(!(await manifestResponse.text()).includes(CANARY));
  assert.equal(f.calls.length, 0, 'stored manifest avoids a provider call');
  const movie = { id: 'tt123', type: 'movie', name: 'Fixture movie', released: '2020-01-01', videos: [{ id: 'tt123:1:2', season: 1, episode: 2 }] };
  f.setReply(() => ({ metas: [movie], privateMetadata: 'should-be-omitted' }));
  const catalog = await f.request(base.replace('manifest.json', 'catalog/movie/top/search=hello%20world&skip=0.json'));
  assert.deepEqual(await catalog.json(), { metas: [movie] });
  assert.ok(f.calls.at(-1).url.includes('/catalog/movie/top/search=hello%20world&skip=0.json?apikey='));
  f.setReply(() => ({ meta: movie }));
  assert.deepEqual(await (await f.request(base.replace('manifest.json', 'meta/movie/tt123.json'))).json(), { meta: movie });
  const subtitles = [{ id: 'ar', lang: 'ara', url: 'https://captions.example.com/ar.vtt' }, { id: 'en', lang: 'eng', url: 'https://captions.example.com/en.vtt' }];
  f.setReply(() => ({ subtitles }));
  assert.deepEqual(await (await f.request(base.replace('manifest.json', 'subtitles/movie/tt123/videoHash=abcd&videoSize=1234.json'))).json(), { subtitles });
});

test('auth, foreign origins, methods and undeclared/malformed paths fail before provider access', async t => {
  const f = await fixture(t), base = await sourcePath(f);
  assert.equal((await f.request(base, null)).status, 401);
  assert.equal((await f.request(base, f.viewer, { headers: { Origin: 'https://foreign.example.com' } })).status, 403);
  for (const site of ['cross-site', 'same-site']) assert.equal((await f.request(base, f.viewer, { headers: { 'Sec-Fetch-Site': site } })).status, 403);
  assert.equal((await f.request(base, f.viewer, { method: 'POST' })).status, 405);
  const invalid = ['stream/movie/tt123.json?url=https://evil.example.com', 'stream/movie/%2e%2e.json',
    'stream/movie/%252e%252e.json', 'stream/movie/a%2fb.json', 'stream/movie/a%5cb.json',
    'stream/movie/a%00b.json', 'meta/movie/tt123/extra=1.json', 'player/movie/tt123.json',
    'catalog/movie/unknown.json', 'catalog/movie/top/url=https%3A%2F%2Fevil.example.com.json',
    'stream/tv/tt123.json', 'configure', 'manifest.json?apikey=browser', 'https://evil.example.com/manifest.json'];
  for (const tail of invalid) {
    const r = await f.request(base.replace('manifest.json', tail));
    assert.equal(r.status, 400, tail); assert.ok(!(await r.text()).includes(CANARY));
  }
  assert.equal((await f.request(base.replace(/[a-f0-9]{64}/, '0'.repeat(64)))).status, 404);
  assert.equal(f.calls.length, 0);
});

test('owner CRUD uses opaque IDs without returning or persisting sanitized substitutes', async t => {
  const f = await fixture(t), safe = (await f.config()).addonDescriptors[0];
  assert.equal((await f.change('install', addon, f.viewer)).status, 403);
  const r = await f.change('install', { ...addon, manifest: { ...addon.manifest, name: 'Updated fixture' } });
  assert.equal(r.status, 200); const body = await r.json();
  assert.ok(!JSON.stringify(body).includes(CANARY));
  assert.equal(body.addonDescriptors[0].transportUrl, safe.transportUrl);
  const persisted = await readFile(join(f.dir, 'shared-addons.json'), 'utf8');
  assert.ok(persisted.includes(PRIVATE)); assert.ok(!persisted.includes('/site-addon-resource/'));
  // Add another provider so the core cannot be removed as the last remaining source.
  const second = { ...addon, transportUrl: 'https://other.example.com/manifest.json', manifest: { ...addon.manifest, id: 'second' } };
  assert.equal((await f.change('install', second)).status, 200);
  assert.equal((await f.change('uninstall', safe)).status, 200);
  assert.equal((await f.request(new URL(safe.transportUrl).pathname)).status, 404, 'removed handles stop working');
  assert.equal((await f.config()).addonDescriptors.length, 1);
  assert.equal(f.calls.length, 0);
});

test('upstream redirect, failure, non-JSON and secret-bearing payload never escape', async t => {
  const logs = [];
  let response;
  const f = await fixture(t, { logger: { warn: value => logs.push(value) }, addonTransport: async () => {
    if (response instanceof Error) throw response;
    return response;
  } });
  const path = await pathFor(f, 'stream/movie/tt123.json');
  for (const value of [
    new Response(CANARY, { status: 302, headers: { location: PRIVATE } }),
    new Response(CANARY, { status: 403, headers: { 'set-cookie': CANARY } }),
    new Response(CANARY, { headers: { 'content-type': 'text/html' } }),
    new Error(`upstream ${PRIVATE}`),
    new Response(JSON.stringify({ streams: [{ url: `https://media.example.com/${CANARY}.mp4` }] }), { headers: { 'content-type': 'application/json' } }),
    new Response(JSON.stringify({ streams: [{ url: 'https://media.example.com/movie.mp4', behaviorHints: { proxyHeaders: { request: { authorization: 'unexpected-secret' } } } }] }), { headers: { 'content-type': 'application/json' } }),
  ]) {
    response = value;
    const r = await f.request(path);
    assert.equal(r.status, 502); assert.equal(r.headers.get('location'), null); assert.equal(r.headers.get('set-cookie'), null);
    assert.equal(r.headers.get('cache-control'), 'no-store'); assert.ok(!(await r.text()).includes(CANARY));
  }
  assert.equal(logs.length, 6); assert.ok(!JSON.stringify(logs).includes(CANARY)); assert.ok(!JSON.stringify(logs).includes('provider.example.com'));
});

test('body bounds, deadlines and concurrency remain bounded and release slots after errors', async t => {
  let mode = 'large', active = 0, maximum = 0;
  const f = await fixture(t, { logger: { warn() {} }, addonLimits: { bytes: 100, timeoutMs: 40, concurrent: 2, perAccount: 1, perMinute: 20 },
    addonTransport: async (_url, { signal }) => {
      if (mode === 'large') return new Response('x'.repeat(101), { headers: { 'content-type': 'application/json' } });
      active++; maximum = Math.max(active, maximum);
      try { await new Promise((resolve, reject) => { if (signal.aborted) return reject(new Error('aborted')); signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }); }); }
      finally { active--; }
    } });
  const path = await pathFor(f, 'stream/movie/tt123.json');
  assert.equal((await f.request(path)).status, 502);
  mode = 'wait';
  const responses = await Promise.all([f.request(path), f.request(path)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [429, 502]);
  assert.equal(maximum, 1); assert.equal(active, 0);
  assert.equal((await f.request(path)).status, 502, 'next request is admitted, not stuck busy');
});

test('precomputed Stremio proxy headers never become browser playback or subtitle URLs', async t => {
  const f = await fixture(t), path = await pathFor(f, 'stream/movie/tt123.json');
  // Matches installed stremio-video buildProxyUrl: h/r values live in a path
  // segment, not the URL query. These credentials need not match provider config.
  for (const key of ['h', 'r', '%68']) {
    const link = `https://streaming.example.com/proxy/d=https%3A%2F%2Fmedia.example.com&${key}=Authorization%3ABearer+fixture-new-media-credential/film.mp4`;
    f.setReply(() => ({ streams: [{ url: link }] }));
    assert.equal((await f.request(path)).status, 502);
    f.setReply(() => ({ subtitles: [{ id: 'ar', lang: 'ara', url: link }] }));
    assert.equal((await f.request(await pathFor(f, 'subtitles/movie/tt123.json'))).status, 502);
  }
  for (const destination of ['https%3A%2F%2Fmedia.example.com', 'http%3A%2F%2F127.0.0.1']) {
    f.setReply(() => ({ streams: [{ url: `https://streaming.example.com/proxy/d=${destination}/film.mp4` }] }));
    assert.equal((await f.request(path)).status, 502, 'nested proxy destinations require their own reviewed adapter');
  }
  f.setReply(() => ({ streams: [{ url: 'https://media.example.com/film.mp4' }] }));
  assert.equal((await f.request(path)).status, 200, 'direct supported URLs remain usable');
});

test('new transport is disabled by default and does not activate merely from shared mode', async t => {
  const f = await fixture(t, { privateAddonTransport: false });
  assert.equal((await f.config()).privateAddonTransport, undefined);
  assert.equal((await f.request('/site-addon-resource/' + '0'.repeat(64) + '/manifest.json')).status, 404);
  assert.equal(f.calls.length, 0);
});

test('returned links cannot direct authenticated browsers to private network targets', async t => {
  const f = await fixture(t), path = await pathFor(f, 'stream/movie/tt123.json');
  for (const url of ['https://127.0.0.1/admin', 'https://10.0.0.1/movie', 'https://169.254.169.254/',
    'https://[::1]/', 'https://localhost/', 'https://router.local/', 'https://intranet/', 'https://192.168.0.1/']) {
    f.setReply(() => ({ streams: [{ url }] }));
    assert.equal((await f.request(path)).status, 502, url);
  }
});

test('partial limit overrides cannot disable response bounds', async t => {
  const f = await fixture(t, { addonLimits: { timeoutMs: 200 }, addonTransport: async () =>
    new Response(JSON.stringify({ streams: [], padding: 'x'.repeat(2 * 1024 * 1024) }), { headers: { 'content-type': 'application/json' } }) });
  assert.equal((await f.request(await pathFor(f, 'stream/movie/tt123.json'))).status, 502);
});

test('JSON path settings and short explicit query values are never echoed in resources', async t => {
  for (const transportUrl of [
    `https://provider.example.com/${encodeURIComponent(JSON.stringify({ apikey: CANARY }))}/manifest.json`,
    'https://provider.example.com/manifest.json?apikey=abc',
  ]) {
    const f = await fixture(t, { fixtureAddon: { ...addon, transportUrl, privateMetadata: undefined } });
    const secret = transportUrl.includes('apikey=abc') ? 'abc' : CANARY;
    f.setReply(() => ({ streams: [{ url: `https://media.example.com/video?apikey=${secret}` }] }));
    assert.equal((await f.request(await pathFor(f, 'stream/movie/tt123.json'))).status, 502);
  }
});

test('stable IDs survive transport recreation', async t => {
  const f = await fixture(t), before = (await f.config()).addonDescriptors;
  const recreated = createPrivateAddons({ readAddons: async () => [addon], keyFile: join(f.dir, 'shared-addon-transport.key') });
  assert.deepEqual(await recreated.descriptors(ORIGIN), before);
});

test('unsupported opaque configuration and undeclared ID prefixes fail before upstream', async t => {
  const prefixed = await fixture(t, { fixtureAddon: { ...addon, manifest: { ...addon.manifest, idPrefixes: ['tt'] } } });
  assert.equal((await prefixed.request(await pathFor(prefixed, 'stream/movie/not-imdb.json'))).status, 400);
  assert.equal(prefixed.calls.length, 0);
  const unknown = await fixture(t, { fixtureAddon: { ...addon, transportUrl: `https://provider.example.com/config-${CANARY}/manifest.json`, privateMetadata: undefined } });
  unknown.setReply(() => ({ streams: [{ url: `https://media.example.com/${CANARY}` }] }));
  assert.equal((await unknown.request(await pathFor(unknown, 'stream/movie/tt123.json'))).status, 502);
  assert.equal(unknown.calls.length, 0);
});

test('disconnect after GET headers cancels provider work rather than occupying its slot', async t => {
  let started, stopped;
  const startedPromise = new Promise(resolve => { started = resolve; });
  const stoppedPromise = new Promise(resolve => { stopped = resolve; });
  const f = await fixture(t, { addonLimits: { timeoutMs: 1000 }, addonTransport: async (_url, { signal }) => {
    started(); return new Promise((_resolve, reject) => signal.addEventListener('abort', () => { stopped(); reject(new Error('fixture aborted')); }, { once: true }));
  } });
  const path = await pathFor(f, 'stream/movie/tt123.json');
  const request = http.get(f.localOrigin + path, { headers: { Host: new URL(ORIGIN).host, Cookie: f.viewer, Accept: 'application/json' } });
  request.on('error', () => {});
  await startedPromise; request.destroy();
  assert.equal(await Promise.race([stoppedPromise.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 100))]), true);
});


test('encoded configuration query wrappers and nested settings do not expose inner credentials', async t => {
  const config = JSON.stringify({ apikey: CANARY });
  for (const value of [config, Buffer.from(config).toString('base64url'), JSON.stringify({ settings: config })]) {
    const f = await fixture(t, { fixtureAddon: { ...addon, transportUrl: `https://provider.example.com/manifest.json?config=${encodeURIComponent(value)}`, privateMetadata: undefined } });
    f.setReply(() => ({ streams: [{ url: `https://media.example.com/video?apikey=${CANARY}` }] }));
    assert.equal((await f.request(await pathFor(f, 'stream/movie/tt123.json'))).status, 502);
  }
});

test('transport key rejects insecure modes and symlinks', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'streamio-private-key-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const keyFile = join(dir, 'key'), target = join(dir, 'target');
  await writeFile(keyFile, Buffer.alloc(32), { mode: 0o644 });
  await chmod(keyFile, 0o644);
  await assert.rejects(createPrivateAddons({ readAddons: async () => [addon], keyFile }).descriptors(ORIGIN));
  await chmod(keyFile, 0o600);
  await symlink(keyFile, target);
  await assert.rejects(createPrivateAddons({ readAddons: async () => [addon], keyFile: target }).descriptors(ORIGIN));
});

test('torrent discovery sources never expose private targets, credentials or arbitrary DHT payloads', async t => {
  const f = await fixture(t);
  const safeTracker = 'tracker:https://tracker.example.com/announce', safeDht = `dht:${'a'.repeat(40)}`;
  f.setReply(() => ({ streams: [{ infoHash: 'a'.repeat(40), sources: [safeTracker, safeDht,
    'tracker:http://127.0.0.1:8000/private', 'tracker:https://user:password@tracker.example.com/announce',
    'tracker:https://192.168.0.1/announce', 'dht:http://127.0.0.1/private'] }] }));
  const r = await f.request(await pathFor(f, 'stream/movie/tt123.json'));
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).streams[0].sources, [safeTracker, safeDht]);
});

test('encoded ampersands in core search and subtitle extras remain values rather than new keys', async t => {
  const f = await fixture(t);
  f.setReply(() => ({ metas: [] }));
  const catalogTail = 'catalog/movie/top/search=Love%20%26%20Death.json';
  assert.equal((await f.request(await pathFor(f, catalogTail))).status, 200);
  assert.ok(f.calls.at(-1).url.includes(catalogTail));
  f.setReply(() => ({ subtitles: [] }));
  const subtitleTail = 'subtitles/movie/tt123/filename=AT%26T.mp4.json';
  assert.equal((await f.request(await pathFor(f, subtitleTail))).status, 200);
  assert.ok(f.calls.at(-1).url.includes(subtitleTail));
});

test('default pinned transport rejects literal private upstreams without opening a provider socket', async t => {
  const f = await fixture(t, { fixtureAddon: { ...addon, transportUrl: 'https://127.0.0.1/manifest.json' }, addonTransport: undefined });
  assert.equal((await f.request(await pathFor(f, 'stream/movie/tt123.json'))).status, 502);
});

test('per-minute quota is isolated by account and rejects before provider access', async t => {
  const f = await fixture(t, { addonLimits: { perMinute: 1 } }), path = await pathFor(f, 'stream/movie/tt123.json');
  assert.equal((await f.request(path)).status, 200);
  assert.equal((await f.request(path)).status, 429);
  assert.equal((await f.request(path, f.owner)).status, 200);
  assert.equal(f.calls.length, 2);
});
