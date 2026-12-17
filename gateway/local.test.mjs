import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { mkdir, mkdtemp, readFile, writeFile, symlink, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { cinemaPolicy, localPort } from './local.mjs';
import { createGateway } from './server.mjs';
import { passwordHash } from './store.mjs';
import { createFixtureClient } from './test-support/http-client.mjs';
import cinemaDescriptors from '../frontend/src/common/cinema.json' with { type: 'json' };
import { localPolicy, providerFetch, remoteSourcesEnabled } from './provider-policy.mjs';
import { requestPdf } from './books.mjs';
import { verifiedAsset, assetReady } from './integrations/book-assets.mjs';

test('local ports have explicit numeric bounds and the CSP permits local readers', () => {
  assert.equal(localPort(undefined, 8080), 8080);
  assert.equal(localPort('8081'), 8081);
  for (const value of ['0', '-1', '1023', '65536', 'localhost:8080', '008080', '8080.0', ' 8080'])
    assert.throws(() => localPort(value));
  for (const directive of ["font-src 'self'", "worker-src 'self' blob:", "connect-src 'self'", "'wasm-unsafe-eval'"])
    assert.ok(localPolicy.includes(directive));
  assert.doesNotMatch(localPolicy, /https?:|\*/);
});

test('cinema limits core fetches to the reviewed catalogs while the player can fetch HTTPS media', () => {
  const policy = cinemaPolicy('/app/scripts/worker.0.js').split(' ');
  const sources = [...new Set(cinemaDescriptors.map(({ transportUrl }) => new URL(transportUrl).origin))];
  assert.deepEqual(policy, [
    'connect-src', "'self'", 'blob:', 'data:', ...sources, 'https://cinemeta-catalogs.strem.io',
  ]);
  assert.equal(policy.includes('https://api.strem.io'), false);
  for (const path of ['/', '/app/workers/hls.1.js']) {
    assert.equal(cinemaPolicy(path), "connect-src 'self' blob: data: https:");
  }
});

const cinema = {
  publicOrigin: 'http://127.0.0.1:8082', privateOrigin: '', localStandalone: true, directWeb: true,
  sharedAddons: false, allowStreaming: false, catalogPreset: 'cinema', secureCookie: false,
  privateMangaConfigFile: '', suwayomiMangaConfigFile: '', recoveryMailer: { enabled: false },
};

test('cinema requires an isolated direct-play gateway with an exact loopback origin', () => {
  for (const patch of [
    { catalogPreset: 'custom' }, { localStandalone: false }, { localOnly: true }, { directWeb: false },
    { sharedAddons: true }, { privateAddonTransport: true }, { privateOrigin: 'https://private.invalid' },
    { allowStreaming: true }, { publicOrigin: 'http://viewer.invalid:8082' }, { publicOrigin: 'http://127.1:8082' },
    { publicOrigin: 'http://127.0.0.1:8082/' }, { publicOrigin: 'http://127.0.0.1:1023' },
  ]) assert.throws(() => createGateway({ ...cinema, ...patch }), /standalone direct-play/);
});

test('authenticated cinema config bypasses all site, shared and account add-on files', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sahilo-cinema-'));
  const addonsFile = join(dir, 'site-addons.json');
  await mkdir(join(dir, 'user-addons'));
  const files = [addonsFile, join(dir, 'shared-addons.json'), join(dir, 'user-addons', 'viewer.json')];
  for (const file of files) await writeFile(file, 'invalid JSON');
  const { server, settle, store } = createGateway({ ...cinema, usersFile: join(dir, 'users.json'), addonsFile });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { request, close } = createFixtureClient('http://127.0.0.1:' + server.address().port,
    { server, headers: { Host: new URL(cinema.publicOrigin).host, Accept: 'application/json' } });
  t.after(async () => {
    close();
    await new Promise(resolve => server.close(resolve));
    await settle();
    await rm(dir, { recursive: true, force: true });
  });
  const password = 'synthetic-viewer-password';
  await store.update('viewer', async () => ({ ...await passwordHash(password), revision: 'test' }));
  assert.equal((await request('/site-config.json')).status, 401);
  const login = await request('/login', {
    method: 'POST', headers: { Origin: cinema.publicOrigin, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: 'viewer', password }),
  });
  assert.equal(login.status, 303);
  const headers = { Cookie: login.headers.get('set-cookie').split(';')[0] };
  const access = await (await request('/workspace-access.json', { headers })).json();
  assert.equal(access.catalogPreset, 'cinema');
  const response = await request('/site-config.json?catalogPreset=custom', { headers });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const { addonProfileKey, addonDefaultsRevision, ...config } = await response.json();
  assert.match(addonProfileKey, /^[a-f0-9]{64}$/);
  assert.match(addonDefaultsRevision, /^[a-f0-9]{64}$/);
  assert.deepEqual(config, { catalogPreset: 'cinema', localStandalone: true, remoteSourcesEnabled: true,
    directPlayback: true, streamingServerUrl: null, sharedAddons: false, addonDescriptors: cinemaDescriptors });
  assert.equal((await request('/server/', { headers })).status, 403);
  assert.equal((await request('/site-addons', { method: 'POST', headers: { ...headers, Origin: cinema.publicOrigin } })).status, 403);
  for (const file of files) assert.equal(await readFile(file, 'utf8'), 'invalid JSON');
});

test('remote transport requires explicit opt-in before fetch, DNS or HTTP', async t => {
  const before = process.env.SAHILO_ALLOW_REMOTE;
  t.after(() => {
    if (before === undefined) delete process.env.SAHILO_ALLOW_REMOTE;
    else process.env.SAHILO_ALLOW_REMOTE = before;
  });
  const fetch = t.mock.method(globalThis, 'fetch', async () => 'synthetic');
  const transport = t.mock.method(https, 'get', () => assert.fail('unexpected provider traffic'));
  for (const value of ['', '0', 'true', 'yes']) {
    process.env.SAHILO_ALLOW_REMOTE = value;
    assert.equal(remoteSourcesEnabled(), false);
    await assert.rejects(providerFetch('https://provider.invalid/'), /remote_sources_disabled/);
    await assert.rejects(requestPdf(new URL('https://provider.invalid/book.pdf'), {}), /remote_sources_disabled/);
  }
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(transport.mock.callCount(), 0);
  process.env.SAHILO_ALLOW_REMOTE = '1';
  assert.equal(await providerFetch('https://provider.invalid/'), 'synthetic');
  assert.equal(fetch.mock.callCount(), 1);
});

test('optional assets require a regular file matching the exact length and digest', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sahilo-asset-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'fixture'), linked = join(dir, 'symlink');
  const bytes = Buffer.from('synthetic document');
  const digest = createHash('sha256').update(bytes).digest('hex');
  assert.equal(assetReady(path, bytes.length, digest), false);
  await writeFile(path, bytes);
  assert.deepEqual(verifiedAsset(path, bytes.length, digest), bytes);
  await symlink(path, linked);
  for (const [file, size, hash] of [[linked, bytes.length, digest], [dir, bytes.length, digest],
    [path, bytes.length + 1, digest], [path, bytes.length, '0'.repeat(64)], [path, 0, digest]])
    assert.equal(assetReady(file, size, hash), false);
  await writeFile(path, Buffer.alloc(bytes.length));
  assert.equal(assetReady(path, bytes.length, digest), false);
});
