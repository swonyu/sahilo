// Real gateway bootstrap/session wiring; no remote library is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import { createGateway } from './server.mjs';
import { UserStore, passwordHash } from './store.mjs';

for (const provider of ['komga', 'suwayomi']) test(`${provider} protected config reaches real gateway and exposes private navigation only to its mapped account`, async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'streamio-private-gateway-')));
  const usersFile = join(dir, 'users.json'), addonsFile = join(dir, 'addons.json');
  const privateMangaConfigFile = join(dir, 'manga-private-sources.json');
  const store = new UserStore(usersFile), password = 'Synthetic-test-only-password-123';
  const markers = { mapped: randomBytes(32).toString('base64url'), unmapped: randomBytes(32).toString('base64url') };
  for (const username of Object.keys(markers)) await store.update(username, async () => ({
    ...(await passwordHash(password)), profileMarker: markers[username], revision: randomBytes(16).toString('hex'),
  }));
  const mappedId = createHash('sha256').update(markers.mapped).digest('hex');
  await writeFile(addonsFile, '[]');
  const configuration = provider === 'komga'
    ? { version: 1, baseUrl: 'https://library.example/komga', accounts: { [mappedId]: { apiKey: 'synthetic-config-test-key' } } }
    : { version: 1, baseUrl: 'https://library.example/suwayomi', accountId: mappedId,
      approvedMangaIds: [1], pagePreparationApproved: true,
      credentials: { username: 'synthetic-reader', password: 'synthetic-config-test-key' } };
  await writeFile(privateMangaConfigFile, JSON.stringify(configuration), { mode: 0o600 });
  const logs = [];
  const gateway = createGateway({ publicOrigin: 'https://private-gateway.test', privateOrigin: '',
    usersFile, addonsFile,
    ...(provider === 'komga' ? { privateMangaConfigFile, suwayomiMangaConfigFile: '' }
      : { privateMangaConfigFile: '', suwayomiMangaConfigFile: privateMangaConfigFile }),
    directWeb: true, secureCookie: true,
    trustedConnectorIP: '', atlasUsers: [], recoveryMailer: { enabled: false }, readHost: async () => ({}),
    webTarget: 'http://127.0.0.1:1', serverTarget: 'http://127.0.0.1:1',
    logger: { info: value => logs.push(value), warn: value => logs.push(value) },
  });
  await new Promise(resolve => gateway.server.listen(0, '127.0.0.1', resolve));
  const request = (path, { method = 'GET', cookie, body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: gateway.server.address().port, path, method,
      headers: { Host: 'private-gateway.test', Accept: 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject); req.end(body);
  });
  const login = async username => {
    const response = await request('/login', { method: 'POST', headers: { Origin: 'https://private-gateway.test',
      'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ username, password }).toString() });
    assert.equal(response.status, 303);
    return response.headers['set-cookie'].find(value => value.startsWith('__Host-stremio_session=')).split(';')[0];
  };
  try {
    assert.equal((await request('/manga/api/session')).status, 401);
    const mapped = await login('mapped'), unmapped = await login('unmapped');
    const first = await request('/manga/api/session', { cookie: mapped });
    const second = await request('/manga/api/session', { cookie: unmapped });
    assert.equal(first.status, 200); assert.equal(second.status, 200);
    assert.equal(JSON.parse(first.text).accountId, mappedId);
    assert.equal(JSON.parse(first.text).privateReader, true);
    assert.equal(JSON.parse(second.text).privateReader, false);
    assert.doesNotMatch(first.text + second.text, /library\.example|synthetic-config-test-key|apiKey/);
    const denied = await request('/manga/api/reader/series?source=private', { cookie: unmapped });
    assert.equal(denied.status, 404);
    assert.equal(JSON.parse(denied.text).code, 'reader_not_found');
    assert.doesNotMatch(logs.join('\n'), /library\.example|synthetic-config-test-key|apiKey/);
    assert.equal(logs.filter(value => value.includes('private_reader_configured')).length, 1);
  } finally {
    gateway.server.closeAllConnections();
    await new Promise(resolve => gateway.server.close(resolve)); await gateway.settle();
    await rm(dir, { recursive: true, force: true });
  }
});

test('gateway fails closed on conflicting private provider environment before opening files or timers', () => {
  const keys = ['STREAMIO_KOMGA_CONFIG_FILE', 'STREAMIO_SUWAYOMI_CONFIG_FILE'];
  const previous = keys.map(key => process.env[key]);
  try {
    process.env.STREAMIO_KOMGA_CONFIG_FILE = '/absent-komga-private-config.json';
    process.env.STREAMIO_SUWAYOMI_CONFIG_FILE = '/absent-suwayomi-private-config.json';
    assert.throws(() => createGateway(), error => error.code === 'PRIVATE_READER_CONFIG_INVALID' &&
      error.message === 'Private manga reader configuration is invalid or not protected.');
  } finally {
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index];
    });
  }
});
