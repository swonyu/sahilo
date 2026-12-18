import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createGateway } from './server.mjs';
import { UserStore, passwordHash, passwordMatches } from './store.mjs';
import { securityIdentity } from './owner-security.mjs';
import { createFixtureClient } from './test-support/http-client.mjs';

const ORIGIN = 'https://sahilo.example';
const PRIVATE_ORIGIN = 'https://player.example-tail.ts.net';
const PRIVATE_HOST = 'player.example-tail.ts.net';
const PASSWORD = 'Only-a-test-password-123';

test('assistant signing is owner-only, same-origin, single-use and fails closed', async () => {
  let status = 200;
  let payload = 'valid';
  let calls = 0;
  const signed =
    'wss://api.elevenlabs.io/v1/convai/conversation?agent_id=agent_test&conversation_signature=test-signature&conversation_id=test-conversation';
  const f = await fixture({
    atlasUsers: ['owner'],
    assistantFetch: async (url, options) => {
      calls++;
      assert.equal(url.origin, 'https://api.elevenlabs.io');
      assert.equal(url.searchParams.get('include_conversation_id'), 'true');
      assert.equal(options.redirect, 'manual');
      assert.equal(options.headers['xi-api-key'], 'server-only-test-key');
      return new Response(
        JSON.stringify({ signed_url: payload === 'valid' ? signed : 'wss://evil.test/secret' }),
        { status },
      );
    },
  });
  try {
    await writeFile(
      path.join(path.dirname(f.store.filename), 'assistant.json'),
      JSON.stringify({
        apiKey: 'server-only-test-key',
        agentId: 'agent_test',
        branchId: 'agtbrch_test',
      }),
    );
    const owner = await f.login('owner'),
      viewer = await f.login('viewer');
    const post = (cookie, origin = PRIVATE_ORIGIN, body = '{}') =>
      f.request('/assistant/session', {
        method: 'POST',
        headers: {
          Cookie: cookie || '',
          Origin: origin,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body,
      });
    assert.equal((await post()).status, 401);
    assert.equal((await post(viewer.cookie)).status, 403);
    assert.equal((await post(owner.cookie, 'https://evil.test')).status, 403);
    assert.equal((await post(owner.cookie, PRIVATE_ORIGIN, '{"agent_id":"other"}')).status, 400);
    assert.equal(calls, 0);
    const good = await post(owner.cookie);
    assert.equal(good.status, 200);
    assert.equal(good.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await good.json(), { signedUrl: signed, agentId: 'agent_test' });
    status = 302;
    const redirect = await post(owner.cookie);
    assert.equal(redirect.status, 502);
    assert.ok(!(await redirect.text()).includes('signature'));
    status = 200;
    payload = 'invalid';
    assert.equal((await post(owner.cookie)).status, 502);
    await post(owner.cookie);
    await post(owner.cookie);
    assert.equal((await post(owner.cookie)).status, 429);
    assert.equal(calls, 5);
  } finally {
    await f.cleanup();
  }
});

test('username accounts keep private libraries across sessions and reject stale account writes', async () => {
  const f = await fixture({ directWeb: true, atlasUsers: ['owner'] });
  try {
    const owner = await f.login('owner');
    const viewer = await f.login('viewer');
    const get = async (cookie) =>
      (await f.request('/account/library', { headers: { Cookie: cookie } })).json();
    const ownerId = (await get(owner.cookie)).accountId;
    const viewerId = (await get(viewer.cookie)).accountId;
    assert.notEqual(ownerId, viewerId);
    const write = (cookie, accountId, items, origin = PRIVATE_ORIGIN) =>
      f.request('/account/library', {
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: origin,
          'Content-Type': 'application/json',
          'X-Streamio-Account': accountId,
        },
        body: JSON.stringify({ items }),
      });
    const item = (id, time, extra = {}) => ({
      _id: id,
      name: 'Sample',
      type: 'movie',
      _mtime: time,
      _ctime: time,
      state: { timeOffset: 12000, timeWatched: 12000 },
      ...extra,
    });
    const first = item('tt001', '2026-11-02T10:00:00Z', {
      auth: 'secret',
      url: 'https://example.test/secret',
      poster: 'https://example.test/poster?key=secret',
      behaviorHints: { token: 'secret' },
    });
    const results = await Promise.all([
      write(owner.cookie, ownerId, [first]),
      write(owner.cookie, ownerId, [item('tt002', '2026-11-02T10:00:00Z')]),
    ]);
    assert.deepEqual(
      results.map((r) => r.status),
      [204, 204],
    );
    assert.equal((await write(viewer.cookie, ownerId, [first])).status, 409);
    assert.equal((await write(owner.cookie, ownerId, [first], 'https://evil.test')).status, 403);
    assert.equal(
      (await write(owner.cookie, ownerId, [item('__proto__', first._mtime)])).status,
      400,
    );
    const saved = await get(owner.cookie);
    assert.deepEqual(Object.keys(saved.items).sort(), ['tt001', 'tt002']);
    assert.ok(!JSON.stringify(saved).includes('secret'));
    assert.deepEqual((await get(viewer.cookie)).items, {});
    await write(owner.cookie, ownerId, [item('tt001', '2026-11-02T10:01:00Z', { removed: true })]);
    await write(owner.cookie, ownerId, [first]);
    assert.equal((await get(owner.cookie)).items.tt001.removed, true);
    const second = await f.login('owner');
    assert.deepEqual((await get(second.cookie)).items, (await get(owner.cookie)).items);
    await f.store.update('owner', (current) => ({
      ...current,
      profileMarker: randomBytes(32).toString('hex'),
      revision: 'new-account',
    }));
    const replacement = await f.login('owner');
    assert.deepEqual((await get(replacement.cookie)).items, {});
  } finally {
    await f.cleanup();
  }
});

test('shared add-ons follow owner changes for every account and preserve protected defaults', async () => {
  const f = await fixture({ directWeb: true, sharedAddons: true, atlasUsers: ['owner'] });
  try {
    const owner = await f.login('owner');
    const viewer = await f.login('viewer');
    const config = async (cookie) =>
      (await f.request('/site-config.json', { headers: { Cookie: cookie } })).json();
    const change = (cookie, operation, addon, origin = PRIVATE_ORIGIN) =>
      f.request('/site-addons', {
        method: 'POST',
        headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation, addon }),
      });
    const addon = {
      transportUrl: 'https://example.test/manifest.json',
      manifest: { id: 'test.addon', name: 'Test Add-on', version: '1.0.0', types: ['movie'] },
    };
    assert.equal((await change(viewer.cookie, 'install', addon)).status, 403);
    assert.equal((await change(owner.cookie, 'install', addon, 'https://evil.test')).status, 403);
    assert.equal(
      (
        await change(owner.cookie, 'install', {
          ...addon,
          transportUrl: 'http://example.test/manifest.json',
        })
      ).status,
      400,
    );
    assert.equal((await change(owner.cookie, 'install', addon)).status, 200);
    assert.deepEqual(
      (await config(owner.cookie)).addonDescriptors,
      (await config(viewer.cookie)).addonDescriptors,
    );
    assert.equal((await config(viewer.cookie)).sharedAddons, true);
    const user = await f.store.get('viewer');
    await f.store.update('newviewer', () => ({ ...user, profileMarker: 'fresh-viewer' }));
    const fresh = await f.login('newviewer');
    assert.deepEqual(
      (await config(fresh.cookie)).addonDescriptors,
      (await config(owner.cookie)).addonDescriptors,
    );
    assert.equal((await change(owner.cookie, 'uninstall', addon)).status, 200);
    assert.equal((await config(viewer.cookie)).addonDescriptors.length, 1);
    await change(owner.cookie, 'install', { ...addon, flags: { protected: true } });
    await change(owner.cookie, 'install', addon);
    assert.equal((await change(owner.cookie, 'uninstall', addon)).status, 400);
  } finally {
    await f.cleanup();
  }
});

test('new and existing accounts receive saved shared add-ons even when unused legacy files are invalid', async () => {
  const f = await fixture({ directWeb: true, sharedAddons: true, atlasUsers: ['owner'] });
  try {
    const owner = await f.login('owner');
    const addon = {
      transportUrl: 'https://provider.example.test/manifest.json',
      manifest: {
        id: 'test.shared-streams',
        name: 'Shared Streams',
        version: '1.0.0',
        resources: ['stream'],
        types: ['movie'],
      },
    };
    const installed = await f.request('/site-addons', {
      method: 'POST',
      headers: { Cookie: owner.cookie, Origin: PRIVATE_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'install', addon }),
    });
    assert.equal(installed.status, 200);
    const expected = await (
      await f.request('/site-config.json', { headers: { Cookie: owner.cookie } })
    ).json();
    const existing = await f.login('viewer');
    await f.store.update('newviewer', async () => ({
      ...(await f.store.get('viewer')),
      profileMarker: 'fresh-shared-profile',
    }));
    const fresh = await f.login('newviewer');
    // These legacy inputs do not participate once the owner has saved a shared bundle.
    await writeFile(f.addonsFile, '{invalid-unused-base');
    await writeFile(path.join(f.userAddonsDirectory, 'newviewer.json'), '{invalid-unused-account');
    for (const { cookie } of [owner, existing, fresh]) {
      const response = await f.request('/site-config.json', { headers: { Cookie: cookie } });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const config = await response.json();
      assert.equal(config.sharedAddons, true);
      assert.deepEqual(config.addonDescriptors, expected.addonDescriptors);
      assert.equal(config.addonDefaultsRevision, expected.addonDefaultsRevision);
    }
  } finally {
    await f.cleanup();
  }
});

test('account presentation saves only a valid avatar without changing credentials', async () => {
  const f = await fixture();
  try {
    const owner = await f.login('owner');
    const before = await f.store.get('owner');
    const save = (avatar) =>
      f.request('/account/avatar', {
        method: 'POST',
        headers: {
          Cookie: owner.cookie,
          Origin: PRIVATE_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ avatar }),
      });
    assert.equal((await save('https://evil.test/picture')).status, 400);
    assert.equal((await save('anime-15')).status, 200);
    assert.deepEqual(await f.store.get('owner'), { ...before, avatar: 'anime-15' });
    const page = await (await f.request('/account', { headers: { Cookie: owner.cookie } })).text();
    assert.match(page, /aria-label="Close account"/);
    assert.ok(!page.includes('Open Stremio'));
  } finally {
    await f.cleanup();
  }
});

test('feedback stays private without forwarding private route data', async () => {
  const f = await fixture();
  try {
    assert.equal(
      (await f.request('/feedback', { headers: { Accept: 'application/json' } })).status,
      401,
    );
    const { cookie } = await f.login('viewer');
    const response = await f.request(
      '/feedback?url=https://example.test/private-key&return_to=https://evil.test',
      {
        headers: { Cookie: cookie },
      },
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('location'), null);
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.ok(!(await response.text()).includes('private-key'));
  } finally {
    await f.cleanup();
  }
});

test('monitor is owner-only; four players keep server identity and share one website session', async () => {
  const f = await fixture({
    directWeb: true,
    atlasUsers: ['owner'],
    readHost: async () => ({ fixture: true }),
  });
  try {
    const template = await f.store.get('viewer');
    for (const username of ['khalid', 'fisal'])
      await f.store.update(username, () => ({ ...template }));
    const logins = [];
    for (const username of ['owner', 'viewer', 'khalid', 'fisal'])
      logins.push({ username, ...(await f.login(username)) });
    const heartbeat = (cookie, body, origin = PRIVATE_ORIGIN) =>
      f.request('/playback/heartbeat', {
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: origin,
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.77',
        },
        body: JSON.stringify(body),
      });
    assert.equal(
      (await f.request('/atlas/api/monitor', { headers: { Accept: 'application/json' } })).status,
      401,
    );
    assert.equal(
      (await f.request('/monitor', { headers: { Cookie: logins[1].cookie } })).status,
      403,
    );
    for (const login of logins.slice(1))
      assert.equal(
        (await f.request('/atlas/api/monitor', { headers: { Cookie: login.cookie } })).status,
        403,
      );
    const statuses = await Promise.all(
      logins.map(({ cookie }, i) =>
        heartbeat(cookie, {
          tabId: i.toString(16).repeat(32),
          state: 'playing',
          title: `Fixture ${i}`,
          username: 'forged-owner',
          password: 'secret',
          stream: { url: 'https://example.test/secret' },
        }),
      ),
    );
    assert.deepEqual(
      statuses.map((response) => response.status),
      [204, 204, 204, 204],
    );
    const endpoint = () =>
      f.request('/atlas/api/monitor', { headers: { Cookie: logins[0].cookie } });
    const response = await endpoint();
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const snapshot = await response.json();
    assert.deepEqual(snapshot.viewers.map((row) => row.username).sort(), [
      'fisal',
      'khalid',
      'owner',
      'viewer',
    ]);
    assert.ok(snapshot.viewers.every((row) => row.clientIp === '127.0.0.1'));
    assert.equal(snapshot.accounts.length, 4);
    assert.ok(!JSON.stringify(snapshot).includes('secret'));
    assert.ok(!JSON.stringify(snapshot).includes('forged-owner'));
    assert.equal(
      (
        await heartbeat(
          logins[1].cookie,
          { tabId: 'e'.repeat(32), state: 'playing' },
          'https://evil.test',
        )
      ).status,
      403,
    );
    assert.equal((await heartbeat('', { tabId: 'e'.repeat(32), state: 'playing' })).status, 401);
    assert.equal(
      (await heartbeat(logins[1].cookie, { tabId: 'e'.repeat(32), state: 'bogus' })).status,
      400,
    );
    assert.equal(
      (
        await heartbeat(logins[1].cookie, {
          tabId: 'e'.repeat(32),
          state: 'playing',
          title: 'x'.repeat(7000),
        })
      ).status,
      413,
    );
    await f.form('/logout', {}, logins[1].cookie);
    assert.equal((await (await endpoint()).json()).viewers.length, 3);
    assert.equal(
      (await f.request('/monitor', { headers: { Cookie: logins[0].cookie } })).headers.get(
        'location',
      ),
      '/atlas/#monitor',
    );
  } finally {
    await f.cleanup();
  }
});

test('new accounts inherit shared add-ons and account overrides do not duplicate URLs', async () => {
  const f = await fixture({ directWeb: true });
  try {
    const { cookie } = await f.login('viewer');
    const initial = await (
      await f.request('/site-config.json', { headers: { Cookie: cookie } })
    ).json();
    assert.equal(initial.addonDescriptors.length, 1);
    const customized = {
      ...initial.addonDescriptors[0],
      manifest: { id: 'test.open-movies', name: 'Customized' },
    };
    await writeFile(path.join(f.userAddonsDirectory, 'viewer.json'), JSON.stringify([customized]));
    const updated = await (
      await f.request('/site-config.json', { headers: { Cookie: cookie } })
    ).json();
    assert.deepEqual(updated.addonDescriptors, [customized]);
    assert.notEqual(updated.addonDefaultsRevision, initial.addonDefaultsRevision);
    const anonymous = await f.request('/site-config.json');
    assert.notEqual(anonymous.status, 200);
    assert.ok(!(await anonymous.text()).includes('addonDescriptors'));
  } finally {
    await f.cleanup();
  }
});
const listen = async (server) => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
};
const close = (server) =>
  new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  });
async function fixture(options = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'stremio-gateway-'));
  const usersFile = path.join(dir, 'users.json');
  const addonsFile = path.join(dir, 'site-addons.json');
  const userAddonsDirectory = options.userAddonsDirectory ?? path.join(dir, 'user-addons');
  await mkdir(userAddonsDirectory, { recursive: true });
  await writeFile(
    addonsFile,
    JSON.stringify([
      {
        transportUrl: `${PRIVATE_ORIGIN}/open-movies/manifest.json`,
        manifest: { id: 'test.open-movies', name: 'Open Movies', version: '1.0.0', types: ['movie'] },
      },
    ]),
  );
  const store = new UserStore(usersFile);
  for (const username of ['owner', 'viewer'])
    await store.update(username, async () => ({
      ...(await passwordHash(PASSWORD)),
      profileMarker: randomBytes(32).toString('base64url'),
      revision: randomBytes(16).toString('hex'),
    }));
  const upstreamHandler = (name) => async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.setHeader('set-cookie', 'leaked=upstream');
    if (req.headers.range) {
      res.statusCode = 206;
      res.setHeader('content-range', 'bytes 0-3/10');
    }
    res.setHeader('content-type', options.upstreamContentType?.(req) || 'application/json');
    res.end(JSON.stringify({ upstream: name, url: req.url, headers: req.headers, body }));
  };
  const upstream = http.createServer(upstreamHandler('web'));
  const streamingUpstream = http.createServer(upstreamHandler('server'));
  const upstreamUrl = await listen(upstream);
  const streamingUrl = await listen(streamingUpstream);
  const { server, settle } = createGateway({
    publicOrigin: ORIGIN,
    privateOrigin: PRIVATE_ORIGIN,
    usersFile,
    addonsFile,
    userAddonsDirectory,
    webTarget: upstreamUrl,
    serverTarget: streamingUrl,
    // Tests never load real mail configuration from the host environment.
    recoveryMailer: { enabled: false },
    ...options,
  });
  const url = await listen(server);
  const client = createFixtureClient(url, { server, headers: { Host: PRIVATE_HOST } });
  const { request } = client;
  const form = (route, values, cookie, origin = PRIVATE_ORIGIN) =>
    request(route, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: origin,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: new URLSearchParams(values),
    });
  const login = async (username = 'owner', password = PASSWORD) => {
    const response = await form('/login', { username, password });
    assert.equal(response.status, 303);
    return { response, cookie: response.headers.get('set-cookie').split(';')[0] };
  };
  return {
    request,
    form,
    login,
    store,
    addonsFile,
    userAddonsDirectory,
    async cleanup() {
      client.close();
      await close(server);
      await close(upstream);
      await close(streamingUpstream);
      await settle();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test('only authenticated fingerprinted app assets can be cached privately; revocation still denies access', async () => {
  const f = await fixture({ directWeb: true });
  const asset = `/${'a'.repeat(40)}/scripts/main.123456abcdef.js`;
  try {
    const anonymous = await f.request(asset, { headers: { Accept: 'application/javascript' } });
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.headers.get('cache-control'), 'no-store');
    const { cookie } = await f.login();
    const headers = { Cookie: cookie };
    for (const method of ['GET', 'HEAD']) {
      const response = await f.request(asset, { method, headers });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, max-age=31536000, immutable');
      assert.equal(response.headers.get('set-cookie'), null);
    }
    for (const route of [
      '/',
      '/account',
      '/site-config.json',
      '/account/profile.json',
      '/scripts/main.js',
      asset + '.map',
    ])
      assert.equal((await f.request(route, { headers })).headers.get('cache-control'), 'no-store');
    assert.equal(
      (await f.request(asset, { headers: { ...headers, Range: 'bytes=0-3' } })).headers.get(
        'cache-control',
      ),
      'no-store',
    );
    await f.form('/logout', {}, cookie);
    const revoked = await f.request(asset, {
      headers: { ...headers, Accept: 'application/javascript' },
    });
    assert.equal(revoked.status, 401);
    assert.equal(revoked.headers.get('cache-control'), 'no-store');
  } finally {
    await f.cleanup();
  }
});

test('only versioned static PDF resources cache privately; auth, document and fallback responses do not', async () => {
  const f = await fixture({ directWeb: true, upstreamContentType: req => req.url.endsWith('/missing.mjs') ? 'text/html' : 'application/octet-stream' });
  const root = `/books-assets/pdfjs-${'b'.repeat(64)}/`;
  try {
    const anonymous = await f.request(root + 'pdf.mjs', { headers: { Accept: 'application/javascript' } });
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.headers.get('cache-control'), 'no-store');
    const { cookie } = await f.login();
    const headers = { Cookie: cookie };
    for (const name of ['pdf.mjs', 'pdf.worker.mjs', 'cmaps/Adobe-Korea1-0.bcmap', 'standard_fonts/FoxitSerif.pfb', 'wasm/openjpeg.wasm', 'wasm/openjpeg_nowasm_fallback.js', 'LICENSE']) {
      for (const method of ['GET', 'HEAD']) {
        const result = await f.request(root + name, { method, headers });
        assert.equal(result.status, 200);
        assert.equal(result.headers.get('cache-control'), 'private, max-age=31536000, immutable');
        assert.equal(result.headers.get('set-cookie'), null);
      }
    }
    for (const route of ['/books-assets/pdfjs/pdf.mjs', root + 'private.pdf', root + 'account.json', root + 'wasm/missing.mjs', root + 'nested/pdf.mjs', '/workspace-access.json', '/books/api/pdf/not-real']) {
      assert.match((await f.request(route, { headers })).headers.get('cache-control'), /(?:^|, )no-store(?:,|$)/, route);
    }
    assert.equal((await f.request(root + 'pdf.mjs', { headers: { ...headers, Range: 'bytes=0-3' } })).headers.get('cache-control'), 'no-store');
    await f.form('/logout', {}, cookie);
    const revoked = await f.request(root + 'pdf.mjs', { headers: { ...headers, Accept: 'application/javascript' } });
    assert.equal(revoked.status, 401);
    assert.equal(revoked.headers.get('cache-control'), 'no-store');
  } finally { await f.cleanup(); }
});

test('four concurrent sessions retain account isolation and independent logout', async () => {
  const f = await fixture({ directWeb: true, atlasUsers: ['owner'] });
  try {
    await writeFile(
      path.join(f.userAddonsDirectory, 'owner.json'),
      JSON.stringify([
        {
          transportUrl: 'https://provider.example/owner-only/manifest.json',
          manifest: { id: 'owner.provider' },
        },
      ]),
    );
    const sessions = await Promise.all(
      ['owner', 'owner', 'viewer', 'viewer'].map(async (username) => {
        const response = await f.request('/login', {
          method: 'POST',
          headers: {
            Host: 'sahilo.example',
            Origin: ORIGIN,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({ username, password: PASSWORD }),
        });
        assert.equal(response.status, 303);
        return { cookie: response.headers.get('set-cookie').split(';')[0] };
      }),
    );
    assert.equal(new Set(sessions.map((s) => s.cookie)).size, 4);
    await Promise.all(
      sessions.map(async ({ cookie }, index) => {
        const results = await Promise.all(
          Array.from({ length: 16 }, async () => {
            const [page, config, access] = await Promise.all([
              f.request('/', { headers: { Host: 'sahilo.example', Cookie: cookie } }),
              f.request('/site-config.json', { headers: { Host: 'sahilo.example', Cookie: cookie } }),
              f.request('/workspace-access.json', {
                headers: { Host: 'sahilo.example', Cookie: cookie },
              }),
            ]);
            assert.equal(page.status, 200);
            assert.equal(config.status, 200);
            assert.equal(access.status, 200);
            const data = await config.json();
            assert.equal(data.directPlayback, true);
            assert.equal(data.streamingServerUrl, null);
            assert.equal(
              data.addonDescriptors.some((a) => a.manifest.id === 'owner.provider'),
              index < 2,
            );
            assert.equal((await access.json()).atlas, index < 2);
            return data.addonDefaultsRevision;
          }),
        );
        assert.equal(new Set(results).size, 1);
      }),
    );
    const logout = await f.request('/logout', {
      method: 'POST',
      headers: {
        Host: 'sahilo.example',
        Origin: ORIGIN,
        Cookie: sessions[0].cookie,
      },
    });
    assert.equal(logout.status, 303);
    assert.equal(
      (
        await f.request('/site-config.json', {
          headers: { Cookie: sessions[0].cookie, Accept: 'application/json' },
        })
      ).status,
      401,
    );
    for (const { cookie } of sessions.slice(1))
      assert.equal(
        (await f.request('/site-config.json', { headers: { Cookie: cookie } })).status,
        200,
      );
  } finally {
    await f.cleanup();
  }
});

test('RSS uses real gateway sessions, keeps TorBox owner-only and exposes the account link outside password details', async () => {
  const calls = [];
  const f = await fixture({
    directWeb: true,
    atlasUsers: ['owner'],
    newsReader: { read: async () => ({ feeds: [], items: [], errors: [] }) },
    torboxRssManager: Object.fromEntries(
      ['list', 'items', 'add', 'modify', 'control'].map((method) => [
        method,
        async (...args) => {
          calls.push([method, ...args]);
          return { ok: true };
        },
      ]),
    ),
  });
  const request = (route, args = {}) =>
    f.request(route, {
      ...args,
      headers: { Host: 'sahilo.example', Accept: 'application/json', ...args.headers },
    });
  const login = async (username) => {
    const response = await request('/login', {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ username, password: PASSWORD }),
    });
    assert.equal(response.status, 303);
    return response.headers.get('set-cookie').split(';')[0];
  };
  const post = (cookie, origin = ORIGIN) => ({
    method: 'POST',
    headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation: 'pause' }),
  });
  try {
    for (const route of ['/feeds/', '/feeds/app.js', '/feeds/api/news', '/feeds/api/torbox'])
      assert.equal((await request(route)).status, 401);
    const owner = await login('owner');
    const viewer = await login('viewer');
    for (const cookie of [owner, viewer]) {
      const page = await request('/feeds/', { headers: { Cookie: cookie } });
      assert.equal(page.status, 200);
      assert.equal(page.headers.get('cache-control'), 'no-store');
      assert.match(page.headers.get('content-security-policy'), /connect-src 'self'/);
      assert.equal((await request('/feeds/api/news', { headers: { Cookie: cookie } })).status, 200);
      assert.equal(
        (await request('/rss', { headers: { Cookie: cookie } })).headers.get('location'),
        '/feeds/',
      );
      const account = await (await request('/account', { headers: { Cookie: cookie } })).text();
      const linkIndex = account.indexOf('href="/feeds/"');
      const detailsIndex = account.indexOf('<details>');
      assert(
        linkIndex >= 0 && detailsIndex > linkIndex,
        'RSS link must stay visible outside collapsed password details',
      );
    }
    assert.deepEqual(
      await (await request('/feeds/api/session', { headers: { Cookie: owner } })).json(),
      { owner: true },
    );
    assert.deepEqual(
      await (await request('/feeds/api/session', { headers: { Cookie: viewer } })).json(),
      { owner: false },
    );
    for (const route of ['/feeds/api/torbox?username=owner', '/feeds/api/torbox/7/items'])
      assert.equal(
        (await request(route, { headers: { Cookie: viewer, 'X-User': 'owner' } })).status,
        403,
      );
    for (const route of [
      '/feeds/api/torbox',
      '/feeds/api/torbox/7/settings',
      '/feeds/api/torbox/7/control',
    ])
      assert.equal((await request(route, post(viewer))).status, 403);
    assert.equal(
      (await request('/feeds/api/torbox/7/control', post(owner, 'https://evil.test'))).status,
      403,
    );
    assert.equal(calls.length, 0);
    assert.equal(
      (await request('/feeds/api/torbox?username=viewer', { headers: { Cookie: owner } })).status,
      200,
    );
    assert.equal(
      (await request('/feeds/api/torbox/7/items', { headers: { Cookie: owner } })).status,
      200,
    );
    assert.equal((await request('/feeds/api/torbox/7/control', post(owner))).status, 200);
    assert.deepEqual(calls, [
      ['list', 'owner'],
      ['items', 'owner', '7'],
      ['control', 'owner', '7', 'pause'],
    ]);
    assert.equal((await request('/logout', post(owner))).status, 303);
    assert.equal((await request('/feeds/api/news', { headers: { Cookie: owner } })).status, 401);
    assert.equal((await request('/feeds/api/news', { headers: { Cookie: viewer } })).status, 200);
  } finally {
    await f.cleanup();
  }
});

test('Atlas preserves owner privacy and shares the gateway session with the player', async () => {
  const f = await fixture({
    directWeb: true,
    atlasUsers: ['owner'],
    readTorbox: async (username) => ({ connected: true, plan: 'Pro', username }),
  });
  try {
    for (const route of [
      '/atlas/',
      '/atlas/data.json',
      '/atlas/stream-checks.csv',
      '/atlas/api/torbox',
    ]) {
      assert.equal(
        (await f.request(route, { headers: { Accept: 'application/json' } })).status,
        401,
      );
    }
    const owner = await f.login();
    const viewer = await f.login('viewer');
    assert.equal((await f.request('/atlas/', { headers: { Cookie: owner.cookie } })).status, 200);
    assert.equal(
      (await f.request('/atlas', { headers: { Cookie: owner.cookie } })).headers.get('location'),
      '/atlas/',
    );
    assert.equal(
      (await f.request('/atlas/api/torbox?username=viewer', { headers: { Cookie: owner.cookie } }))
        .status,
      200,
    );
    for (const route of [
      '/atlas/',
      '/atlas/data.json',
      '/atlas/stream-checks.csv',
      '/atlas/api/torbox?username=owner',
    ]) {
      assert.equal(
        (await f.request(route, { headers: { Cookie: viewer.cookie, 'X-User': 'owner' } })).status,
        403,
      );
    }
    const info = await f.request('/atlas/api/torbox', { headers: { Cookie: owner.cookie } });
    assert.equal((await info.json()).username, 'owner');
    assert.equal(info.headers.get('cache-control'), 'no-store');
    const asset = await f.request('/atlas/app.js', { headers: { Cookie: owner.cookie } });
    assert.match(asset.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal(
      (await f.request('/atlas/missing', { headers: { Cookie: owner.cookie } })).status,
      404,
    );
    assert.equal(
      (await f.request('/atlas/.env', { headers: { Cookie: owner.cookie } })).status,
      404,
    );
    assert.equal((await f.request('/', { headers: { Cookie: owner.cookie } })).status, 200);
    await f.form('/logout', {}, owner.cookie);
    assert.equal(
      (
        await f.request('/atlas/data.json', {
          headers: { Cookie: owner.cookie, Accept: 'application/json' },
        })
      ).status,
      401,
    );
  } finally {
    await f.cleanup();
  }
});

test('Atlas is denied by default and provider failures reveal no upstream detail', async () => {
  const f = await fixture({
    atlasUsers: ['owner'],
    readTorbox: async () => {
      throw new Error('private-key-in-provider-error');
    },
  });
  try {
    const { cookie } = await f.login();
    const result = await f.request('/atlas/api/torbox', { headers: { Cookie: cookie } });
    assert.equal(result.status, 503);
    assert.ok(!(await result.text()).includes('private-key'));
    const { cookie: viewer } = await f.login('viewer');
    assert.deepEqual(
      (({ username, atlas }) => ({ username, atlas }))(
        await (await f.request('/workspace-access.json', { headers: { Cookie: viewer } })).json(),
      ),
      { username: 'viewer', atlas: false },
    );
  } finally {
    await f.cleanup();
  }
  const closed = await fixture();
  try {
    const { cookie } = await closed.login();
    assert.equal(
      (await closed.request('/atlas/data.json', { headers: { Cookie: cookie } })).status,
      403,
    );
  } finally {
    await closed.cleanup();
  }
});

test('all application routes require authentication; health is nonsensitive', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.request('/healthz')).status, 200);
    const front = await f.request('/', { headers: { Accept: 'text/html' } });
    assert.equal(front.status, 303);
    assert.equal(front.headers.get('location'), '/login');
    assert.equal(
      (await f.request('/scripts/app.js', { headers: { Accept: 'application/javascript' } }))
        .status,
      401,
    );
    assert.equal((await f.request('/server/settings')).status, 401);
    assert.equal((await f.request('/account', { headers: { Accept: 'text/html' } })).status, 303);
  } finally {
    await f.cleanup();
  }
});

test('login checks origin and password; cookie is secure and never forwarded', async () => {
  const f = await fixture();
  try {
    assert.equal(
      (
        await f.form(
          '/login',
          { username: 'owner', password: PASSWORD },
          null,
          'https://attacker.example',
        )
      ).status,
      403,
    );
    assert.equal((await f.form('/login', { username: 'owner', password: 'wrong' })).status, 401);
    const { response, cookie } = await f.login();
    const setCookie = response.headers.get('set-cookie');
    assert.match(setCookie, /__Host-stremio_session=/);
    assert.match(setCookie, /Secure/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    assert.equal(response.headers.get('clear-site-data'), '"cache", "storage"');
    const page = await f.request('/asset.js', {
      headers: {
        Cookie: cookie,
        Authorization: 'Basic never-forward',
        'X-Auth-User': 'fake',
        'X-Forwarded-For': 'fake',
        'Cf-Access-Jwt-Assertion': 'fake',
      },
    });
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('set-cookie'), null);
    const info = await page.json();
    for (const name of [
      'cookie',
      'authorization',
      'x-auth-user',
      'x-forwarded-for',
      'cf-access-jwt-assertion',
    ])
      assert.equal(info.headers[name], undefined);
    assert.equal(
      (await f.request('/server/settings', { headers: { Cookie: cookie } })).status,
      403,
    );
  } finally {
    await f.cleanup();
  }
});

test('private streaming proxy strips prefix, preserves range and body, checks mutation origin', async () => {
  const f = await fixture({ allowStreaming: true });
  try {
    const { cookie } = await f.login();
    const stream = await f.request('/server/video/file?x=1', {
      headers: { Cookie: cookie, Range: 'bytes=0-3' },
    });
    assert.equal(stream.status, 206);
    assert.equal(stream.headers.get('content-range'), 'bytes 0-3/10');
    const content = await stream.json();
    assert.equal(content.url, '/video/file?x=1');
    assert.equal(content.headers.range, 'bytes=0-3');
    assert.equal(
      (
        await f.request('/server/settings', {
          method: 'POST',
          headers: { Cookie: cookie },
          body: '{}',
        })
      ).status,
      403,
    );
    const posted = await f.request('/server/settings', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: PRIVATE_ORIGIN, 'Content-Type': 'application/json' },
      body: '{"cacheSize":123}',
    });
    assert.equal(posted.status, 200);
    assert.equal((await posted.json()).body, '{"cacheSize":123}');
  } finally {
    await f.cleanup();
  }
});

test('public host serves only portal; private host alone enables media; forwarded headers cannot switch roles', async () => {
  const f = await fixture({ allowStreaming: true });
  try {
    assert.equal((await f.request('/', { headers: { Host: 'unrelated.example' } })).status, 421);
    assert.equal((await f.request('/healthz', { headers: { Host: '127.0.0.1' } })).status, 200);
    assert.equal(
      (await f.form('/login', { username: 'owner', password: PASSWORD }, null, ORIGIN)).status,
      403,
    );
    const { cookie } = await f.login();
    const publicHeaders = {
      Host: 'sahilo.example',
      Cookie: cookie,
      'X-Forwarded-Host': PRIVATE_HOST,
      Forwarded: `host=${PRIVATE_HOST}`,
      'X-Auth-User': 'owner',
    };
    const portal = await f.request('/', { headers: publicHeaders });
    assert.equal(portal.status, 200);
    assert.match(await portal.text(), /Connect your device to the configured private network/);
    const hash = 'a'.repeat(40);
    const aliases = [
      '/create',
      '/get-https',
      '/hlsv2',
      '/hlsv2/session/master.m3u8?mode=auto',
      '/proxy',
      '/proxy/path/media',
      '/opensubHash',
      '/subtitles.vtt',
      '/subtitleSignature',
      '/embedded-ass',
      '/embedded-ass/fonts/font.woff2',
      `/${hash}/create`,
      `/${hash}/stats.json`,
      `/${hash}/0`,
      `/${hash}/12/stats.json`,
      `/${hash}/-1`,
      `/${hash}/-1/stats.json`,
    ];
    for (const route of ['/server/settings', ...aliases]) {
      assert.equal((await f.request(route, { headers: publicHeaders })).status, 403);
      assert.equal(
        (
          await f.request(route, {
            headers: { Host: 'sahilo.example', 'X-Forwarded-Host': PRIVATE_HOST },
          })
        ).status,
        403,
      );
      assert.equal((await f.request(route)).status, 401);
    }
    assert.equal((await f.request('/asset.js', { headers: publicHeaders })).status, 404);
    assert.deepEqual(
      await (await f.request('/site-config.json', { headers: publicHeaders })).json(),
      {
        streamingServerUrl: null,
        addonDescriptors: [],
        addonDefaultsRevision: null,
        addonProfileKey: null,
        sharedAddons: false,
      },
    );
    const privateConfig = await (
      await f.request('/site-config.json', { headers: { Cookie: cookie } })
    ).json();
    assert.equal(privateConfig.streamingServerUrl, `${PRIVATE_ORIGIN}/server/`);
    assert.deepEqual(privateConfig.addonDescriptors, [
      {
        transportUrl: `${PRIVATE_ORIGIN}/open-movies/manifest.json`,
        manifest: { id: 'test.open-movies', name: 'Open Movies', version: '1.0.0', types: ['movie'] },
      },
    ]);
    assert.match(privateConfig.addonDefaultsRevision, /^[a-f0-9]{64}$/);
    assert.match(privateConfig.addonProfileKey, /^[a-f0-9]{64}$/);
    for (const route of aliases) {
      const response = await f.request(route, { headers: { Cookie: cookie } });
      assert.equal(response.status, 200);
      const proxied = await response.json();
      assert.equal(proxied.url, route);
      assert.equal(proxied.upstream, 'server');
    }
    assert.equal(
      (
        await f.request('/hlsv2/session', {
          method: 'POST',
          headers: { Cookie: cookie, Origin: ORIGIN },
          body: '{}',
        })
      ).status,
      403,
    );
    const aliasPost = await f.request('/hlsv2/session', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: PRIVATE_ORIGIN },
      body: '{}',
    });
    assert.equal(aliasPost.status, 200);
    assert.equal((await aliasPost.json()).upstream, 'server');
    const unrelated = await f.request('/proxy-assets.js', { headers: { Cookie: cookie } });
    assert.equal((await unrelated.json()).upstream, 'web');
    for (const asset of ['scripts/main.js', 'styles/main.css', 'binaries/core.wasm']) {
      const response = await f.request(`/${hash}/${asset}`, { headers: { Cookie: cookie } });
      assert.equal((await response.json()).upstream, 'web');
    }
  } finally {
    await f.cleanup();
  }
});

test('same-user re-login retains guest data; switching users clears the browser profile', async () => {
  const f = await fixture();
  try {
    const first = await f.login();
    const cookies = first.response.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    const again = await f.form('/login', { username: 'owner', password: PASSWORD }, cookies);
    assert.equal(again.status, 303);
    assert.equal(again.headers.get('clear-site-data'), null);
    const switched = await f.form('/login', { username: 'viewer', password: PASSWORD }, cookies);
    assert.equal(switched.status, 303);
    assert.match(switched.headers.get('clear-site-data'), /storage/);
  } finally {
    await f.cleanup();
  }
});

test('logout rejects CSRF, clears browser storage, and revokes only its session', async () => {
  const f = await fixture();
  try {
    const a = await f.login();
    const b = await f.login('viewer');
    const confirmation = await f.request('/logout', { headers: { Cookie: a.cookie } });
    assert.equal(confirmation.status, 200);
    assert.match(await confirmation.text(), /browser-only reading and listening positions\. Your website account library is kept\./);
    assert.equal((await f.form('/logout', {}, a.cookie, 'https://attacker.example')).status, 403);
    assert.equal((await f.request('/account', { headers: { Cookie: a.cookie } })).status, 200);
    const response = await f.form('/logout', {}, a.cookie);
    assert.equal(response.status, 303);
    assert.match(response.headers.get('set-cookie'), /Expires=Thu, 01 Jan 1970/);
    assert.match(response.headers.get('clear-site-data'), /storage/);
    assert.equal(
      (await f.request('/account', { headers: { Cookie: a.cookie, Accept: 'application/json' } }))
        .status,
      401,
    );
    assert.equal((await f.request('/account', { headers: { Cookie: b.cookie } })).status, 200);
  } finally {
    await f.cleanup();
  }
});

test('password change validates current password, revokes prior same-user sessions, preserves other users', async () => {
  const f = await fixture();
  try {
    const a = await f.login();
    const accountId = (await (await f.request('/account/profile.json', { headers: { Cookie: a.cookie } })).json()).accountId;
    const other = await f.login();
    const viewer = await f.login('viewer');
    assert.equal(
      (
        await f.form(
          '/account/password',
          { accountId, currentPassword: PASSWORD, newPassword: 'Another-secure-password-456' },
          a.cookie,
          'https://attacker.example',
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await f.form(
          '/account/password',
          { accountId, currentPassword: 'wrong', newPassword: 'Another-secure-password-456' },
          a.cookie,
        )
      ).status,
      401,
    );
    const response = await f.form(
      '/account/password',
      { accountId, currentPassword: PASSWORD, newPassword: 'Another-secure-password-456' },
      a.cookie,
    );
    assert.equal(response.status, 200);
    const renewed = response.headers.get('set-cookie').split(';')[0];
    assert.notEqual(renewed, a.cookie);
    for (const oldCookie of [a.cookie, other.cookie])
      assert.equal(
        (
          await f.request('/account', {
            headers: { Cookie: oldCookie, Accept: 'application/json' },
          })
        ).status,
        401,
      );
    assert.equal((await f.request('/account', { headers: { Cookie: viewer.cookie } })).status, 200);
    assert.equal((await f.request('/account', { headers: { Cookie: renewed } })).status, 200);
    assert.equal((await f.form('/login', { username: 'owner', password: PASSWORD })).status, 401);
    await f.login('owner', 'Another-secure-password-456');
  } finally {
    await f.cleanup();
  }
});

test('account removal invalidates existing sessions without a restart', async () => {
  const f = await fixture();
  try {
    const { cookie } = await f.login();
    await f.store.update('owner', () => null);
    assert.equal(
      (await f.request('/account', { headers: { Cookie: cookie, Accept: 'application/json' } }))
        .status,
      401,
    );
  } finally {
    await f.cleanup();
  }
});

test('fixed session expiry prevents replay and per-user attempts are bounded', async () => {
  const f = await fixture({ sessionMs: 10 });
  try {
    const { cookie } = await f.login();
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(
      (await f.request('/account', { headers: { Cookie: cookie, Accept: 'application/json' } }))
        .status,
      401,
    );
    for (let i = 0; i < 19; i++)
      assert.equal(
        (await f.form('/login', { username: ' OWNER ', password: 'wrong' })).status,
        401,
      );
    assert.equal((await f.form('/login', { username: 'owner', password: PASSWORD })).status, 429);
  } finally {
    await f.cleanup();
  }
});

test('account add-ons are private and isolated; revisions are stable and content-sensitive', async () => {
  const f = await fixture({ allowStreaming: true });
  try {
    await f.store.update('demouser2', async () => ({
      ...(await passwordHash(PASSWORD)),
      profileMarker: randomBytes(32).toString('base64url'),
      revision: randomBytes(16).toString('hex'),
    }));
    const ownerAddonFile = path.join(f.userAddonsDirectory, 'demouser2.json');
    const provider = {
      transportUrl: 'https://provider.example/private-test-token/manifest.json',
      manifest: { id: 'private.provider', name: 'Private provider', version: '1.0.0' },
    };
    await writeFile(ownerAddonFile, JSON.stringify([provider]));
    const demouser2 = await f.login('demouser2');
    const viewer = await f.login('viewer');
    const owner = await f.login('owner');
    const getConfig = async (cookie, headers = {}, query = '') => {
      const response = await f.request(`/site-config.json${query}`, {
        headers: { Cookie: cookie, ...headers },
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    };
    const initial = await getConfig(demouser2.cookie);
    assert.equal(initial.addonDescriptors.length, 2);
    assert.deepEqual(initial.addonDescriptors[1], provider);
    assert.match(initial.addonDefaultsRevision, /^[a-f0-9]{64}$/);
    assert.match(initial.addonProfileKey, /^[a-f0-9]{64}$/);
    assert.ok(!initial.addonProfileKey.includes('demouser2'));
    const unchanged = await getConfig(demouser2.cookie);
    assert.equal(unchanged.addonDefaultsRevision, initial.addonDefaultsRevision);
    assert.equal(unchanged.addonProfileKey, initial.addonProfileKey);

    // Formatting and object-key order are not changes to the effective defaults.
    await writeFile(
      ownerAddonFile,
      JSON.stringify(
        [
          {
            manifest: { version: '1.0.0', name: 'Private provider', id: 'private.provider' },
            transportUrl: provider.transportUrl,
          },
        ],
        null,
        4,
      ),
    );
    assert.equal(
      (await getConfig(demouser2.cookie)).addonDefaultsRevision,
      initial.addonDefaultsRevision,
    );

    const viewerConfig = await getConfig(
      viewer.cookie,
      { 'X-Auth-User': 'demouser2', 'X-Forwarded-User': 'demouser2' },
      '?username=demouser2&user=../../demouser2',
    );
    assert.equal(viewerConfig.addonDescriptors.length, 1);
    assert.ok(!JSON.stringify(viewerConfig).includes('private-test-token'));
    const ownerConfig = await getConfig(owner.cookie);
    assert.equal(ownerConfig.addonDescriptors.length, 1);
    assert.notEqual(viewerConfig.addonProfileKey, initial.addonProfileKey);
    assert.notEqual(ownerConfig.addonProfileKey, viewerConfig.addonProfileKey);
    assert.equal(viewerConfig.addonDefaultsRevision, ownerConfig.addonDefaultsRevision);
    const publicConfig = await getConfig(demouser2.cookie, {
      Host: 'sahilo.example',
      'X-Forwarded-Host': PRIVATE_HOST,
    });
    assert.deepEqual(publicConfig, {
      streamingServerUrl: null,
      addonDescriptors: [],
      addonDefaultsRevision: null,
      addonProfileKey: null,
      sharedAddons: false,
    });
    assert.equal(
      (
        await f.request('/site-config.json?username=demouser2', {
          headers: { Accept: 'application/json' },
        })
      ).status,
      401,
    );

    await writeFile(
      ownerAddonFile,
      JSON.stringify([
        { ...provider, transportUrl: 'https://provider.example/replaced-test-token/manifest.json' },
      ]),
    );
    const changed = await getConfig(demouser2.cookie);
    assert.notEqual(changed.addonDefaultsRevision, initial.addonDefaultsRevision);
    assert.equal(changed.addonProfileKey, initial.addonProfileKey);
    assert.equal(
      (await getConfig(viewer.cookie)).addonDefaultsRevision,
      viewerConfig.addonDefaultsRevision,
    );
    await rm(ownerAddonFile);
    const removed = await getConfig(demouser2.cookie);
    assert.equal(removed.addonDescriptors.length, 1);
    assert.equal(removed.addonDefaultsRevision, viewerConfig.addonDefaultsRevision);
    assert.equal(removed.addonProfileKey, initial.addonProfileKey);
  } finally {
    await f.cleanup();
  }
});

test('direct public web serves authenticated Stremio and account defaults but never server or bundled media', async () => {
  const f = await fixture({ directWeb: true, privateOrigin: '', allowStreaming: true });
  try {
    await f.store.update('demouser2', async () => ({
      ...(await passwordHash(PASSWORD)),
      profileMarker: randomBytes(32).toString('base64url'),
      revision: randomBytes(16).toString('hex'),
    }));
    const provider = {
      transportUrl: 'https://provider.example/account-only-test-token/manifest.json',
      manifest: { id: 'private.provider', name: 'Private provider' },
    };
    await writeFile(path.join(f.userAddonsDirectory, 'demouser2.json'), JSON.stringify([provider]));
    const directRequest = (route, options = {}) =>
      f.request(route, { ...options, headers: { Host: 'sahilo.example', ...options.headers } });
    const directLogin = async (username) => {
      const response = await directRequest('/login', {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username, password: PASSWORD }),
      });
      assert.equal(response.status, 303);
      assert.equal(response.headers.get('location'), '/');
      return response.headers.getSetCookie()[0].split(';')[0];
    };
    const salmanCookie = await directLogin('demouser2');
    const viewerCookie = await directLogin('viewer');
    const response = await directRequest('/site-config.json', {
      headers: { Cookie: salmanCookie },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const config = await response.json();
    assert.equal(config.directPlayback, true);
    assert.equal(config.streamingServerUrl, null);
    assert.equal(config.addonDescriptors.length, 2);
    assert.deepEqual(config.addonDescriptors[1], provider);
    assert.match(config.addonDefaultsRevision, /^[a-f0-9]{64}$/);
    assert.match(config.addonProfileKey, /^[a-f0-9]{64}$/);
    const viewerConfig = await (
      await directRequest('/site-config.json?username=demouser2', {
        headers: { Cookie: viewerCookie, 'X-Auth-User': 'demouser2' },
      })
    ).json();
    assert.equal(viewerConfig.addonDescriptors.length, 1);
    assert.ok(!JSON.stringify(viewerConfig).includes('account-only-test-token'));
    assert.notEqual(config.addonProfileKey, viewerConfig.addonProfileKey);
    assert.equal(
      (await directRequest('/site-config.json', { headers: { Accept: 'application/json' } }))
        .status,
      401,
    );
    assert.equal((await directRequest('/', { headers: { Accept: 'text/html' } })).status, 303);

    for (const route of [
      '/',
      '/open-movies/manifest.json',
      '/open-movies/catalog/movie/open.json',
      '/source/stremio-web.tar.gz',
      `/${'b'.repeat(40)}/scripts/main.js`,
    ]) {
      const asset = await directRequest(route, { headers: { Cookie: salmanCookie } });
      assert.equal(asset.status, 200);
      const body = await asset.text();
      assert.ok(!body.includes('Tailscale'));
      assert.equal(JSON.parse(body).upstream, 'web');
    }
    for (const route of [
      '/server/settings',
      '/create',
      '/get-https',
      '/hlsv2/session/file.m3u8',
      '/proxy/file',
      '/opensubHash',
      '/subtitles.vtt',
      '/subtitleSignature',
      '/embedded-ass/font',
      `/${'c'.repeat(40)}/-1`,
    ]) {
      for (const cookie of [undefined, salmanCookie]) {
        const rejected = await directRequest(route, {
          headers: { ...(cookie ? { Cookie: cookie } : {}), 'X-Forwarded-Host': PRIVATE_HOST },
        });
        assert.equal(rejected.status, 403);
        assert.equal(await rejected.text(), 'This player uses direct HTTPS streams.');
      }
    }
    for (const route of [
      '/open-movies/media',
      '/open-movies/media/bbb.mp4',
      '/open-movies/%6dedia/bbb.mp4',
      '/open-movies/assets%2f..%2fmedia/bbb.mp4',
      '/open-movies%2fmedia%2fbbb.mp4',
    ]) {
      assert.equal((await directRequest(route, { headers: { Cookie: salmanCookie } })).status, 404);
      assert.equal((await directRequest(route)).status, 404);
    }
    assert.equal((await f.request('/')).status, 421);
  } finally {
    await f.cleanup();
  }
});

test('trusted connector isolates visitors and targeted usernames; socket and mapped IPs share an identity', async () => {
  const f = await fixture({ trustedConnectorIP: '::ffff:127.0.0.1' });
  const loginFrom = (ip, username = 'owner', password) =>
    f.request('/login', {
      method: 'POST',
      headers: {
        Origin: PRIVATE_ORIGIN,
        'Content-Type': 'application/x-www-form-urlencoded',
        'CF-Connecting-IP': ip,
      },
      body: new URLSearchParams({ username, ...(password ? { password } : {}) }),
    });
  try {
    for (let i = 0; i < 20; i++) assert.equal((await loginFrom('192.0.2.1')).status, 401);
    assert.equal((await loginFrom('192.0.2.1', 'owner', PASSWORD)).status, 429);
    assert.equal((await loginFrom('192.0.2.2', 'owner', PASSWORD)).status, 303);
    assert.equal((await loginFrom('::ffff:c000:201', 'owner', PASSWORD)).status, 429);
    // Exhaust one visitor's IP bucket with distinct valid usernames.
    for (let i = 0; i < 100; i++)
      assert.equal((await loginFrom('2001:db8::1', `user${i}`)).status, 401);
    assert.equal((await loginFrom('2001:0db8:0:0:0:0:0:1', 'viewer', PASSWORD)).status, 429);
    assert.equal((await loginFrom('2001:db8::2', 'viewer', PASSWORD)).status, 303);
  } finally {
    await f.cleanup();
  }
});

test('untrusted spoofed visitor headers and malformed trusted headers cannot rotate limiter identities', async () => {
  for (const trustedConnectorIP of ['', '127.0.0.1']) {
    const f = await fixture({ trustedConnectorIP });
    try {
      for (let i = 0; i < 20; i++) {
        const value = trustedConnectorIP
          ? ['garbage', '192.0.2.1, 192.0.2.2', 'fe80::1%eth0'][i % 3]
          : `192.0.2.${i + 1}`;
        const response = await f.request('/login', {
          method: 'POST',
          headers: {
            Origin: PRIVATE_ORIGIN,
            'Content-Type': 'application/x-www-form-urlencoded',
            'CF-Connecting-IP': value,
          },
          body: 'username=owner',
        });
        assert.equal(response.status, 401);
      }
      assert.equal((await f.form('/login', { username: 'owner', password: PASSWORD })).status, 429);
    } finally {
      await f.cleanup();
    }
  }
});

test('password-change limiter always uses the authenticated identity', async () => {
  const f = await fixture({ trustedConnectorIP: '' });
  try {
    const { cookie } = await f.login();
    const accountId = (await (await f.request('/account/profile.json', { headers: { Cookie: cookie } })).json()).accountId;
    for (let i = 0; i < 9; i++) {
      const route = i % 2 ? '/ACCOUNT/PASSWORD/' : '/account/password';
      assert.equal(
        (
          await f.form(
            route,
            {
              accountId,
              username: `other${i}`,
              currentPassword: 'wrong',
              newPassword: 'Another-secure-password-456',
            },
            cookie,
          )
        ).status,
        401,
      );
    }
    assert.equal(
      (
        await f.form(
          '/account/password',
          {
            accountId,
            username: 'unrelated',
            currentPassword: PASSWORD,
            newPassword: 'Another-secure-password-456',
          },
          cookie,
        )
      ).status,
      429,
    );
    await f.login('viewer');
  } finally {
    await f.cleanup();
  }
});

test('rate-limit storage stays bounded and expired buckets can be reused', async () => {
  const f = await fixture({
    trustedConnectorIP: '127.0.0.1',
    rateLimit: { maxEntries: 2, windowMs: 100 },
  });
  const submit = (ip) =>
    f.request('/login', {
      method: 'POST',
      headers: {
        Origin: PRIVATE_ORIGIN,
        'Content-Type': 'application/x-www-form-urlencoded',
        'CF-Connecting-IP': ip,
      },
      body: 'username=owner',
    });
  try {
    assert.equal((await submit('192.0.2.1')).status, 401);
    assert.equal((await submit('192.0.2.2')).status, 429);
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal((await submit('192.0.2.2')).status, 401);
  } finally {
    await f.cleanup();
  }
});

const hostRequest = (url, route, headers = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request(url + route, { headers: { Host: PRIVATE_HOST, ...headers } }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location }));
    });
    req.on('error', reject);
    req.end();
  });
const cookieOf = (response, prefix) =>
  response.headers.getSetCookie().find((value) => value.startsWith(prefix))?.split(';')[0];
const deviceList = (cookie) =>
  JSON.parse(Buffer.from(cookie.slice(cookie.indexOf('=') + 1), 'base64url').toString('utf8'));

test('keep me signed in survives a restart, remembers device accounts and switches in one click', async () => {
  const f = await fixture({ atlasUsers: ['owner'] });
  let restarted, restartedGateway;
  try {
    const short = await f.form('/login', { username: 'viewer', password: PASSWORD });
    assert.equal(short.status, 303);
    assert.match(short.headers.getSetCookie()[0], /Max-Age=43200/);
    assert.equal(deviceList(cookieOf(short, '__Host-stremio_accounts='))[0].t, undefined);

    const kept = await f.form('/login', { username: 'owner', password: PASSWORD, remember: '1' });
    assert.equal(kept.status, 303);
    assert.match(kept.headers.getSetCookie()[0], /Max-Age=2592000/);
    const session = kept.headers.getSetCookie()[0].split(';')[0];
    const device = cookieOf(kept, '__Host-stremio_accounts=');
    assert.equal(deviceList(device)[0].u, 'owner');

    // A fresh gateway on the same data keeps the remembered sign-in.
    await new Promise((resolve) => setTimeout(resolve, 400));
    restartedGateway = createGateway({
      publicOrigin: ORIGIN,
      privateOrigin: PRIVATE_ORIGIN,
      usersFile: f.store.filename,
      addonsFile: f.addonsFile,
      webTarget: 'http://127.0.0.1:9',
      serverTarget: 'http://127.0.0.1:9',
    });
    restarted = restartedGateway.server;
    const url = await listen(restarted);
    assert.deepEqual(await hostRequest(url, '/login', { Cookie: session }), { status: 303, location: '/' });

    // The login page offers one-click continue for the kept account and prefills others.
    const html = await (await f.request('/login', { headers: { Cookie: device } })).text();
    assert.match(html, /On this device/);
    assert.match(html, /action="\/login\/switch"/);
    assert.doesNotMatch(html, /id="(?:username|password)"/);
    assert.match(html, /Use another account/);
    const prefilled = await (await f.request('/login?u=viewer')).text();
    assert.match(prefilled, /value="viewer"/);
    assert.match(prefilled, /autocomplete="section-login current-password"\s+required maxlength="256"/);
    assert.doesNotMatch(prefilled, /\bautofocus\b/);
    assert.match(prefilled, /name="remember" value="1" checked/);

    const switched = await f.form('/login/switch', { username: 'owner' }, device);
    assert.equal(switched.status, 303);
    assert.equal(switched.headers.get('location'), '/');
    assert.equal(switched.headers.getSetCookie()[0].split(';')[0], session);
    assert.equal((await f.form('/login/switch', { username: 'owner' }, device, 'https://evil.example')).status, 403);

    // Signing out keeps the name for next time but drops this device's kept session token.
    const out = await f.form('/logout', {}, `${session}; ${device}`);
    assert.equal(out.status, 303);
    assert.equal(deviceList(cookieOf(out, '__Host-stremio_accounts='))[0].t, undefined);
    const fallback = await f.form('/login/switch', { username: 'owner' }, device);
    assert.equal(fallback.headers.get('location'), '/login?u=owner');

    // Two kept accounts on one device: either can be continued in one click.
    const viewerKept = await f.form('/login', { username: 'viewer', password: PASSWORD, remember: '1' });
    const viewerSession = viewerKept.headers.getSetCookie()[0].split(';')[0];
    const both = await f.form('/login', { username: 'owner', password: PASSWORD, remember: '1' },
      `${viewerSession}; ${cookieOf(viewerKept, '__Host-stremio_accounts=')}`);
    const bothDevice = cookieOf(both, '__Host-stremio_accounts=');
    assert.deepEqual(deviceList(bothDevice).map((item) => [item.u, Boolean(item.t)]), [['owner', true], ['viewer', true]]);
    const twoChoices = await (await f.request('/login', { headers: { Cookie: bothDevice } })).text();
    assert.equal(twoChoices.match(/action="\/login\/switch"/g).length, 2);
    const backToViewer = await f.form('/login/switch', { username: 'viewer' }, bothDevice);
    assert.equal(backToViewer.headers.getSetCookie()[0].split(';')[0], viewerSession);

    // Forgetting removes the account from this device.
    const again = await f.form('/login', { username: 'owner', password: PASSWORD, remember: '1' });
    const device2 = cookieOf(again, '__Host-stremio_accounts=');
    const session2 = again.headers.getSetCookie()[0].split(';')[0];
    const forgotten = await f.form('/login/forget', { username: 'owner' }, device2);
    assert.deepEqual(deviceList(cookieOf(forgotten, '__Host-stremio_accounts=')), []);
    assert.equal((await f.request('/login', { headers: { Cookie: session2 } })).status, 200);
  } finally {
    if (restarted) { await close(restarted); await restartedGateway.settle(); }
    await f.cleanup();
  }
});

test('access requests wait for owner approval on an owner-only page', async () => {
  const f = await fixture({ atlasUsers: ['owner'] });
  const secret = 'A-long-enough-password-1';
  try {
    const page = await f.request('/signup');
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /autocomplete="section-signup new-password"/);
    assert.match(html, /autocomplete="section-signup username"/);

    const mismatch = await f.form('/signup', { username: 'newcomer', password: secret, confirm: 'Different-password-123' });
    assert.equal(mismatch.status, 400);
    const sent = await f.form('/signup', { username: 'newcomer', password: secret, confirm: secret, note: 'Cousin <b>Ali</b>' });
    assert.equal(sent.status, 202);
    assert.equal(await f.store.get('newcomer'), null);
    const bot = await f.form('/signup', { username: 'botuser', password: secret, confirm: secret, website: 'http://spam.test' });
    assert.equal(bot.status, 202);
    assert.equal((await f.form('/signup', { username: 'newcomer', password: secret, confirm: secret })).status, 409);
    assert.equal((await f.form('/login', { username: 'newcomer', password: secret })).status, 401);

    const viewer = await f.login('viewer');
    assert.equal((await f.request('/requests', { headers: { Cookie: viewer.cookie } })).status, 404);
    assert.equal((await f.form('/requests/approve', { username: 'newcomer' }, viewer.cookie)).status, 404);
    assert.equal(await f.store.get('newcomer'), null);

    const owner = await f.login('owner');
    const list = await (await f.request('/requests', { headers: { Cookie: owner.cookie } })).text();
    assert.match(list, /<strong>newcomer<\/strong>/);
    assert.match(list, /Cousin &lt;b&gt;Ali&lt;\/b&gt;/);
    assert.doesNotMatch(list, /botuser/);
    assert.equal((await f.form('/requests/approve', { username: 'newcomer' }, owner.cookie, 'https://evil.example')).status, 403);
    const approved = await f.form('/requests/approve', { username: 'newcomer' }, owner.cookie);
    assert.equal(approved.status, 303);
    assert.equal(approved.headers.get('location'), '/requests?status=approved&u=newcomer');
    const created = await f.login('newcomer', secret);
    assert.ok(created.cookie);

    await f.form('/signup', { username: 'another', password: secret, confirm: secret });
    await f.form('/requests/reject', { username: 'another' }, owner.cookie);
    const after = await (await f.request('/requests', { headers: { Cookie: owner.cookie } })).text();
    assert.doesNotMatch(after, /<strong>another<\/strong>/);
    assert.equal((await f.form('/login', { username: 'another', password: secret })).status, 401);
  } finally {
    await f.cleanup();
  }
});

test('directory keeps owner boundaries and legacy email writes require the management flow', async () => {
  const f = await fixture({ atlasUsers: ['owner'] });
  try {
    const owner = await f.login('owner'), viewer = await f.login('viewer');
    const get = cookie => f.request('/atlas/users', { headers: { Cookie: cookie || '', Accept: 'application/json' } });
    assert.equal((await get()).status, 401);
    assert.equal((await get(viewer.cookie)).status, 403);
    const html = await (await get(owner.cookie)).text();
    assert.match(html, /Manage/);
    assert.doesNotMatch(html, /Only-a-test|scrypt|profileMarker|revision/);
    const before = await f.store.read();
    assert.equal((await f.form('/atlas/users', { username: 'viewer', email: 'unverified@example.test' }, viewer.cookie)).status, 403);
    assert.equal((await f.form('/atlas/users', { username: 'viewer', email: 'unverified@example.test' }, owner.cookie, 'https://evil.test')).status, 403);
    const result = await f.form('/atlas/users', { username: 'viewer', email: 'unverified@example.test' }, owner.cookie);
    assert.equal(result.status, 303);
    assert.match(result.headers.get('location'), /security/);
    const directory = new UserStore(path.join(path.dirname(f.store.filename), 'user-directory.json'));
    assert.equal(await directory.get('viewer'), null);
    assert.deepEqual(await f.store.read(), before);
  } finally { await f.cleanup(); }
});

test('owner account creation and picture editing preserve access boundaries and existing account fields', async () => {
  const f = await fixture({ atlasUsers: ['owner', 'reserved-owner'] });
  try {
    const owner = await f.login('owner'), viewer = await f.login('viewer');
    const valid = { username: 'newviewer', password: PASSWORD, confirm: PASSWORD, avatar: 'anime-7', ownerPassword: PASSWORD };
    const post = (route, fields, cookie = owner.cookie, origin = PRIVATE_ORIGIN) => f.form(route, fields, cookie, origin);
    for (const route of ['/atlas/users/new', '/atlas/users/avatar?u=viewer']) {
      assert.equal((await f.request(route, { headers: { Accept: 'application/json' } })).status, 401);
      assert.equal((await f.request(route, { headers: { Cookie: viewer.cookie } })).status, 403);
    }
    assert.equal((await post('/atlas/users/new', valid, '')).status, 401);
    assert.equal((await post('/atlas/users/new', valid, viewer.cookie)).status, 403);
    assert.equal((await post('/atlas/users/new', valid, owner.cookie, 'https://evil.test')).status, 403);
    assert.equal((await post('/atlas/users/new', { ...valid, username: 'reserved-owner' })).status, 400);
    assert.equal(await f.store.get('reserved-owner'), null);
    assert.equal((await post('/atlas/users/new', { ...valid, confirm: 'wrong' })).status, 400);
    assert.equal((await post('/atlas/users/new', { ...valid, avatar: '<script>' })).status, 400);
    assert.equal((await post('/atlas/users/new', valid)).status, 303);
    const created = await f.store.get('newviewer');
    assert.equal(created.avatar, 'anime-7');
    assert.ok(created.profileMarker);
    assert.equal(created.password, undefined);
    const login = await f.login('newviewer');
    assert.equal((await f.request('/atlas/users', { headers: { Cookie: login.cookie } })).status, 403);
    assert.equal((await post('/atlas/users/new', valid)).status, 409);
    assert.deepEqual(await f.store.get('newviewer'), created);
    await f.form('/signup', { username: 'pending-user', password: PASSWORD, confirm: PASSWORD });
    assert.equal((await post('/atlas/users/new', { ...valid, username: 'pending-user' })).status, 409);
    assert.equal(await f.store.get('pending-user'), null);
    const html = await (await f.request('/atlas/users/avatar?u=newviewer', { headers: { Cookie: owner.cookie } })).text();
    assert.match(html, /data-avatar-picker/);
    assert.match(html, /name="avatar" value="anime-7"/);
    const fields = Object.fromEntries([...html.matchAll(/name="(username|account|previous)" value="([^"]*)"/g)].map(m => [m[1], m[2]]));
    assert.equal((await post('/atlas/users/avatar', { ...fields, avatar: 'classic-12' }, viewer.cookie)).status, 403);
    assert.equal((await post('/atlas/users/avatar', { ...fields, avatar: 'classic-12' }, owner.cookie, 'null')).status, 403);
    assert.equal((await post('/atlas/users/avatar', { ...fields, avatar: 'invalid' })).status, 400);
    assert.equal((await post('/atlas/users/avatar', { ...fields, avatar: 'classic-12' })).status, 303);
    assert.deepEqual(await f.store.get('newviewer'), { ...created, avatar: 'classic-12' });
    assert.equal((await post('/atlas/users/avatar', { ...fields, avatar: 'classic-1' })).status, 409);
    // Existing sign-in remains valid after an owner changes the picture.
    const profile = await (await f.request('/account/profile.json', { headers: { Cookie: login.cookie } })).json();
    assert.equal(profile.avatar, 'classic-12');
    for (let i = 0; i < 4; i++) await post('/atlas/users/new', { ...valid, username: 'invalid!' });
    assert.equal((await post('/atlas/users/new', valid)).status, 429);
  } finally { await f.cleanup(); }
});

test('integrated recovery links and disabled-mail status are honest and owner-restricted', async () => {
  const f = await fixture({ atlasUsers: ['owner'] });
  try {
    const login = await (await f.request('/login')).text();
    assert.match(login, /href="\/forgot-password"/);
    const forgot = await f.request('/forgot-password');
    assert.equal(forgot.status, 200);
    assert.equal(forgot.headers.get('cache-control'), 'no-store');
    assert.equal(forgot.headers.get('referrer-policy'), 'same-origin');
    const request = await f.form('/forgot-password', { username: 'viewer' });
    assert.equal(request.status, 503);
    assert.match(await request.text(), /not configured/);
    const owner = await f.login('owner'), viewer = await f.login('viewer');
    const account = await (await f.request('/account', { headers: { Cookie: viewer.cookie } })).text();
    assert.match(account, /href="\/account\/recovery"/);
    assert.equal((await f.request('/account/recovery', { headers: { Cookie: viewer.cookie } })).status, 200);
    assert.equal((await f.request('/admin/recovery-status.json', { headers: { Cookie: viewer.cookie } })).status, 404);
    const status = await (await f.request('/admin/recovery-status.json', { headers: { Cookie: owner.cookie } })).json();
    assert.equal(status.enabled, false);
    assert.equal(status.sender, 'recovery@example.invalid');
    const directory = await (await f.request('/atlas/users', { headers: { Cookie: owner.cookie } })).text();
    assert.match(directory, /Email sending is unavailable/);
    assert.match(directory, /Not verified|No email/);
  } finally { await f.cleanup(); }
});

test('integrated verification and reset forms revoke old sessions and reject repeat codes', async () => {
  const messages = [];
  let closed = 0;
  const f = await fixture({
    atlasUsers: ['owner'],
    recoveryMailer: { enabled: true, async send(message) { messages.push(message); }, close() { closed++; } },
  });
  try {
    const viewer = await f.login('viewer');
    const code = () => messages.at(-1).text.split('\n\n')[1];
    let response = await f.form('/account/recovery/email', {
      email: 'viewer@example.test', currentPassword: PASSWORD,
    }, viewer.cookie);
    assert.equal(response.status, 200);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].from, 'recovery@example.invalid');
    assert.equal(messages[0].to, 'viewer@example.test');
    const verificationCode = code();
    response = await f.form('/account/recovery/verify', { token: verificationCode }, viewer.cookie);
    assert.equal(response.status, 200);
    assert.equal((await f.form('/account/recovery/verify', { token: verificationCode }, viewer.cookie)).status, 400);
    const before = await f.store.get('viewer');
    response = await f.form('/forgot-password', { username: 'viewer' });
    assert.equal(response.status, 202);
    for (let attempt = 0; messages.length < 2 && attempt < 100; attempt++)
      await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(messages.length, 2);
    assert.equal((await f.store.get('viewer')).revision, before.revision);
    const resetCode = code();
    const replacement = 'Synthetic replacement password for HTTP test';
    response = await f.form('/reset-password', {
      username: 'viewer', token: resetCode, password: replacement, confirm: replacement,
    });
    assert.equal(response.status, 200);
    assert.equal((await f.request('/account/profile.json', { headers: { Cookie: viewer.cookie, Accept: 'application/json' } })).status, 401);
    assert.equal((await f.form('/reset-password', {
      username: 'viewer', token: resetCode, password: replacement, confirm: replacement,
    })).status, 400);
    const renewed = await f.login('viewer', replacement);
    assert.notEqual(renewed.cookie, viewer.cookie);
  } finally { await f.cleanup(); }
  assert.equal(closed, 1);
});

test('owner password control requires reauthentication, prevents stale writes and revokes target sessions only', async () => {
  const f = await fixture({ atlasUsers: ['owner'] });
  try {
    const owner = await f.login('owner'); const viewer = await f.login('viewer');
    await f.store.update('viewer', user => ({ ...user, avatar: 'anime-3', recoveryData: { verified: { identity: user.profileMarker, email: 'viewer@example.test' }, reset: { hash: 'synthetic' }, verify: { hash: 'synthetic' } } }));
    const before = await f.store.get('viewer');
    const body = { username: 'viewer', account: securityIdentity(before), revision: before.revision,
      password: 'New controlled test password', confirm: 'New controlled test password', ownerPassword: PASSWORD };
    assert.equal((await f.request('/atlas/users/security?u=viewer', { headers: { Cookie: viewer.cookie } })).status, 403);
    assert.equal((await f.form('/atlas/users/password', body, viewer.cookie)).status, 403);
    assert.equal((await f.form('/atlas/users/password', body, owner.cookie, 'https://evil.test')).status, 403);
    assert.equal((await f.form('/atlas/users/password', { ...body, ownerPassword: 'wrong' }, owner.cookie)).status, 401);
    assert.equal((await f.form('/atlas/users/password', { ...body, confirm: 'mismatch' }, owner.cookie)).status, 400);
    assert.equal((await f.form('/atlas/users/password', { ...body, account: 'stale' }, owner.cookie)).status, 409);
    assert.equal((await f.form('/atlas/users/password', body, owner.cookie)).status, 303);
    const after = await f.store.get('viewer');
    assert.equal(after.profileMarker, before.profileMarker); assert.equal(after.avatar, before.avatar);
    assert.deepEqual(after.recoveryData.verified, before.recoveryData.verified);
    assert.equal(after.recoveryData.reset, undefined); assert.equal(after.recoveryData.verify, undefined);
    assert.equal(after.lastOwnerPasswordChange.by, 'owner');
    assert.ok(await passwordMatches(body.password, after)); assert.ok(!await passwordMatches(PASSWORD, after));
    assert.equal((await f.request('/account', { headers: { Cookie: viewer.cookie, Accept: 'application/json' } })).status, 401);
    assert.equal((await f.request('/account', { headers: { Cookie: owner.cookie } })).status, 200);
    assert.equal((await f.form('/atlas/users/password', body, owner.cookie)).status, 409);
    await f.login('viewer', body.password);
  } finally { await f.cleanup(); }
});

test('owner can invite an email to verify recovery, then reset works with one-time codes', async () => {
  const messages = [];
  const f = await fixture({ atlasUsers: ['owner'], recoveryMailer: { enabled: true, send: async message => messages.push(message) } });
  try {
    const owner = await f.login('owner'); const viewer = await f.login('viewer');
    const before = await f.store.get('viewer');
    const body = { username: 'viewer', account: securityIdentity(before), revision: before.revision, email: 'viewer@example.test', ownerPassword: PASSWORD };
    assert.equal((await f.form('/atlas/users/recovery', body, viewer.cookie)).status, 403);
    assert.equal((await f.form('/atlas/users/recovery', body, owner.cookie, 'https://evil.test')).status, 403);
    assert.equal((await f.form('/atlas/users/recovery', { ...body, ownerPassword: 'wrong' }, owner.cookie)).status, 401);
    assert.equal(messages.length, 0);
    assert.equal((await f.form('/atlas/users/recovery', body, owner.cookie)).status, 303);
    assert.equal(messages.length, 1); assert.equal(messages[0].to, body.email);
    assert.equal(messages[0].from, 'recovery@example.invalid');
    assert.ok(messages[0].text.includes(ORIGIN + '/verify-recovery-email'));
    assert.equal((await f.store.get('viewer')).recoveryData.verified, undefined);
    const token = messages[0].text.split('\n\n')[1];
    assert.equal((await f.form('/verify-recovery-email', { username: 'viewer', token }, null, 'https://evil.test')).status, 403);
    assert.equal((await f.form('/verify-recovery-email', { username: 'owner', token })).status, 400);
    assert.equal((await f.form('/verify-recovery-email', { username: 'viewer', token })).status, 200);
    assert.equal((await f.form('/verify-recovery-email', { username: 'viewer', token })).status, 400);
    assert.equal((await f.store.get('viewer')).recoveryData.verified.email, body.email);
    const requested = await f.form('/forgot-password', { username: 'viewer' });
    assert.equal(requested.status, 202); assert.match(await requested.text(), /Enter reset code/);
    for (let i = 0; i < 50 && messages.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(messages.length, 2);
    const reset = { username: 'viewer', token: messages[1].text.split('\n\n')[1], password: 'Reset synthetic password', confirm: 'Reset synthetic password' };
    assert.equal((await f.form('/reset-password', reset)).status, 200);
    assert.equal((await f.form('/reset-password', reset)).status, 400);
    assert.equal((await f.request('/account', { headers: { Cookie: viewer.cookie, Accept: 'application/json' } })).status, 401);
    await f.login('viewer', reset.password);
  } finally { await f.cleanup(); }
});

test('self-service verification codes cannot use the public owner-verification endpoint', async () => {
  const messages = [];
  const f = await fixture({ atlasUsers: ['owner'], recoveryMailer: { enabled: true, send: async message => messages.push(message) } });
  try {
    const viewer = await f.login('viewer');
    assert.equal((await f.form('/account/recovery/email', { email: 'viewer@example.test', currentPassword: PASSWORD }, viewer.cookie)).status, 200);
    const token = messages[0].text.split('\n\n')[1];
    assert.equal((await f.form('/verify-recovery-email', { username: 'viewer', token })).status, 400);
    assert.equal((await f.form('/account/recovery/verify', { token }, viewer.cookie)).status, 200);
  } finally { await f.cleanup(); }
});

test('username or verified email sign-in keeps canonical owner identity and fails closed for unverified or ambiguous addresses', { timeout: 20000 }, async () => {
    const f = await fixture({ atlasUsers: ['owner'] });
  try {
    const approve = (name, email) => f.store.update(name, user => ({ ...user, profileMarker: user.profileMarker || name + '-stable', recoveryData: { verified: { email, identity: user.profileMarker || name + '-stable' } } }));
    await approve('owner', 'admin@example.test');
    await approve('viewer', 'viewer@example.test');
    const sign = identifier => f.form('/login', { username: identifier, password: PASSWORD });
    const owner = await sign(' ADMIN@EXAMPLE.TEST ');
    assert.equal(owner.status, 303);
    const ownerCookie = owner.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    const access = await (await f.request('/workspace-access.json', { headers: { Cookie: ownerCookie } })).json();
    assert.equal(access.username, 'owner'); assert.equal(access.atlas, true);
    const viewer = await sign('VIEWER@EXAMPLE.TEST');
    assert.equal(viewer.status, 303);
    const viewerCookie = viewer.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    assert.equal((await f.request('/atlas/users', { headers: { Cookie: viewerCookie } })).status, 403);
    await f.store.update('viewer', user => ({ ...user, recoveryData: { ...user.recoveryData, verify: { email: 'pending@example.test' } } }));
    assert.equal((await sign('pending@example.test')).status, 401);
    assert.equal((await sign('missing@example.test')).status, 401);
    await approve('viewer', 'admin@example.test');
    assert.equal((await sign('admin@example.test')).status, 401);
    assert.equal((await sign('viewer')).status, 303);
    await f.store.update('viewer', user => ({ ...user, profileMarker: 'new-identity' }));
    assert.equal((await sign('viewer@example.test')).status, 401);
    } finally { await f.cleanup(); }
});


test('manga uses real gateway sessions, isolates accounts, validates origin and revokes on logout', async () => {
  const catalog = {
    home: async () => ({ trending: [], popular: [], newReleases: [], genres: [], source: 'fixture' }),
    title: async id => ({ item: { id, title: 'Synthetic manga' } }),
    titles: async ids => ({ items: ids.map(id => ({ id, title: 'Synthetic manga' })) }),
  };
  const f = await fixture({ directWeb: true, atlasUsers: ['owner'], mangaCatalog: catalog });
  try {
    assert.equal((await f.request('/manga/api/home', { headers: { Accept: 'application/json' } })).status, 401);
    const owner = await f.login('owner'), viewer = await f.login('viewer');
    const get = (route, cookie) => f.request(route, { headers: { Cookie: cookie, Accept: 'application/json' } });
    const post = (route, cookie, body, origin = PRIVATE_ORIGIN) => f.request(route, { method: 'POST', headers: { Cookie: cookie, Origin: origin, Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.match(await (await f.request('/account', { headers: { Cookie: viewer.cookie } })).text(), /href="\/manga\/"/);
    const page = await get('/manga/', viewer.cookie);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal((await get('/manga/api/session', owner.cookie)).status, 200);
    assert.equal((await (await get('/manga/api/session', owner.cookie)).json()).owner, true);
    assert.equal((await (await get('/manga/api/session', viewer.cookie)).json()).owner, false);
    assert.equal((await post('/manga/api/library', viewer.cookie, { id: 'mu-1', action: 'add' }, 'https://evil.test')).status, 403);
    assert.equal((await post('/manga/api/library', viewer.cookie, { id: 'mu-1', action: 'add' })).status, 200);
    assert.equal((await (await get('/manga/api/library', viewer.cookie)).json()).total, 1);
    assert.equal((await (await get('/manga/api/library', owner.cookie)).json()).total, 0);
    const created = await post('/manga/api/requests', viewer.cookie, { title: 'Synthetic missing manga' });
    assert.equal(created.status, 201);
    const id = (await created.json()).request.id;
    assert.equal((await post(`/manga/api/requests/${id}/status`, viewer.cookie, { status: 'searching' })).status, 403);
    assert.equal((await post(`/manga/api/requests/${id}/status`, owner.cookie, { status: 'searching' })).status, 200);
    await f.form('/logout', {}, viewer.cookie);
    assert.equal((await get('/manga/api/library', viewer.cookie)).status, 401);
    assert.equal((await get('/manga/api/library', owner.cookie)).status, 200);
  } finally { await f.cleanup(); }
});

for (const route of ['/account/password', '/account/password.json']) {
  test(`password update rejects a form opened for another account: ${route}`, async () => {
    const f = await fixture();
    try {
      const owner = await f.login('owner');
      const viewer = await f.login('viewer');
      const profile = await (await f.request('/account/profile.json', { headers: { Cookie: owner.cookie } })).json();
      const displayed = await (await f.request('/account', { headers: { Cookie: owner.cookie } })).text();
      assert.match(displayed, /Signed in as <strong>owner<\/strong>/);
      const ownerBefore = await f.store.get('owner');
      const viewerBefore = await f.store.get('viewer');
      const response = await f.form(route, {
        accountId: profile.accountId,
        currentPassword: PASSWORD,
        newPassword: 'Another-secure-password-456',
      }, viewer.cookie);
      assert.equal(response.status, 409, 'A-rendered form must not mutate B even when their passwords match');
      assert.deepEqual(await f.store.get('owner'), ownerBefore);
      assert.deepEqual(await f.store.get('viewer'), viewerBefore);
      for (const cookie of [owner.cookie, viewer.cookie])
        assert.equal((await f.request('/account', { headers: { Cookie: cookie } })).status, 200);
    } finally { await f.cleanup(); }
  });
}

for (const route of ['/account/password', '/account/password.json']) {
  test(`password form binding rejects missing or ambiguous identity and permits its current account: ${route}`, async () => {
    const f = await fixture();
    try {
      const owner = await f.login('owner');
      const profile = await (await f.request('/account/profile.json', { headers: { Cookie: owner.cookie } })).json();
      const page = await (await f.request('/account', { headers: { Cookie: owner.cookie } })).text();
      const boundId = /<input type="hidden" name="accountId" value="([a-f0-9]{64})">/.exec(page)?.[1];
      assert.equal(boundId, profile.accountId);
      const before = await f.store.get('owner');
      for (const ids of [[], [''], ['b'.repeat(64)], [boundId, boundId]]) {
        const values = new URLSearchParams({ currentPassword: 'DO_NOT_ECHO_PASSWORD', newPassword: 'short' });
        for (const id of ids) values.append('accountId', id);
        const response = await f.form(route, values, owner.cookie);
        assert.equal(response.status, 409, 'identity is checked before password validation');
        const body = await response.text();
        assert.match(body, /form is out of date.*Reload your account/);
        assert.doesNotMatch(body, /DO_NOT_ECHO_PASSWORD/);
        if (!route.endsWith('.json')) assert.match(body, new RegExp('name="accountId" value="' + boundId + '"'));
        assert.deepEqual(await f.store.get('owner'), before);
      }
      const values = { accountId: boundId, currentPassword: PASSWORD, newPassword: 'Another-secure-password-456' };
      assert.equal((await f.form(route, values, owner.cookie, 'https://attacker.example')).status, 403);
      const response = await f.form(route, values, owner.cookie);
      assert.equal(response.status, 200);
      assert.equal(await passwordMatches(values.newPassword, await f.store.get('owner')), true);
      assert.equal((await f.request('/account', { headers: { Cookie: owner.cookie, Accept: 'application/json' } })).status, 401);
    } finally { await f.cleanup(); }
  });
}

test('legacy password success returns a form bound to the renewed account identity', async () => {
  const f = await fixture();
  try {
    await f.store.update('owner', (account) => {
      const legacy = { ...account };
      delete legacy.profileMarker;
      return legacy;
    });
    const owner = await f.login('owner');
    const page = await (await f.request('/account', { headers: { Cookie: owner.cookie } })).text();
    const formId = (html) => /<input type="hidden" name="accountId" value="([a-f0-9]{64})">/.exec(html)?.[1];
    const initialId = formId(page);
    assert.ok(initialId);
    const firstPassword = 'Another-secure-password-456';
    const first = await f.form('/account/password', {
      accountId: initialId, currentPassword: PASSWORD, newPassword: firstPassword,
    }, owner.cookie);
    assert.equal(first.status, 200);
    const renewedCookie = first.headers.get('set-cookie').split(';')[0];
    const successId = formId(await first.text());
    const renewedProfile = await (await f.request('/account/profile.json', { headers: { Cookie: renewedCookie } })).json();
    assert.notEqual(renewedProfile.accountId, initialId, 'the legacy marker is initialized by the existing password update');
    assert.equal(successId, renewedProfile.accountId, 'the newly rendered form must match the renewed session');
    const secondPassword = 'A-further-secure-password-789';
    const second = await f.form('/account/password', {
      accountId: successId, currentPassword: firstPassword, newPassword: secondPassword,
    }, renewedCookie);
    assert.equal(second.status, 200, 'the returned form works without reloading the account page');
    assert.equal(await passwordMatches(secondPassword, await f.store.get('owner')), true);
  } finally { await f.cleanup(); }
});
