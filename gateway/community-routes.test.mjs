import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createGateway } from './server.mjs';
import { UserStore, passwordHash } from './store.mjs';
import { createFixtureClient } from './test-support/http-client.mjs';

test('community routes require consent, current identity and origin; opt-out and deletion immediately remove contributions', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'streamio-community-'));
  const users = new UserStore(join(directory, 'users.json'));
  const password = 'Synthetic community test password';
  const encoded = await passwordHash(password);
  for (const username of ['alice', 'bravo', 'charlie']) await users.update(username, () => ({
    ...encoded, profileMarker: randomBytes(32).toString('base64url'), revision: randomBytes(16).toString('hex'),
  }));
  await writeFile(join(directory, 'site-addons.json'), '[]');
  const { server, settle } = createGateway({ publicOrigin: 'https://sahilo.example', directWeb: true,
    usersFile: users.filename, addonsFile: join(directory, 'site-addons.json'), recoveryMailer: { enabled: false } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const client = createFixtureClient(`http://127.0.0.1:${server.address().port}`, { server,
    headers: { Host: 'sahilo.example', Accept: 'application/json' } });
  t.after(async () => {
    client.close(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve)); await settle();
    await rm(directory, { recursive: true, force: true });
  });
  const get = (route, cookie) => client.request(route, { headers: { Cookie: cookie || '' } });
  const post = (route, body, user, origin = 'https://sahilo.example', accountId = user?.id) => client.request(route, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json',
      Cookie: user?.cookie || '', 'X-Streamio-Account': accountId || '' }, body: JSON.stringify(body),
  });
  const accounts = [];
  for (const username of ['alice', 'bravo', 'charlie']) {
    const response = await client.request('/login', { method: 'POST', headers: {
      Origin: 'https://sahilo.example', 'Content-Type': 'application/x-www-form-urlencoded',
    }, body: new URLSearchParams({ username, password }) });
    assert.equal(response.status, 303);
    const cookie = response.headers.get('set-cookie').split(';')[0];
    const profile = await (await get('/account/profile.json', cookie)).json();
    assert.equal(profile.communitySharing, false);
    accounts.push({ cookie, id: profile.accountId });
  }
  const [alice, bravo, charlie] = accounts;
  assert.equal((await get('/account/community-popular')).status, 401);
  assert.equal((await post('/account/community-sharing', { enabled: true })).status, 401);
  assert.equal((await post('/account/community-sharing', { enabled: true }, alice, 'https://foreign.invalid')).status, 403);
  assert.equal((await post('/account/community-sharing', { enabled: true }, alice, undefined, bravo.id)).status, 409);
  assert.equal((await post('/account/community-sharing', { enabled: 'true' }, alice)).status, 400);
  const now = new Date().toISOString();
  for (const account of accounts) {
    assert.equal((await post('/account/library', { items: [{ _id: 'tt0111161', type: 'movie',
      name: 'Private library label', poster: 'https://private.invalid/cover.jpg', _mtime: now,
      state: { timeWatched: 300000, duration: 600000, lastWatched: now } }] }, account)).status, 204);
  }
  const popular = async () => {
    const response = await get('/account/community-popular', alice.cookie);
    assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  };
  assert.deepEqual((await popular()).items, []);
  for (const account of [alice, bravo]) assert.equal((await post('/account/community-sharing', { enabled: true }, account)).status, 200);
  assert.deepEqual((await popular()).items, []);
  assert.equal((await post('/account/community-sharing', { enabled: true }, charlie)).status, 200);
  const result = await popular();
  assert.deepEqual(result, { items: [{ id: 'tt0111161', type: 'movie' }], windowDays: 30, minimumAccounts: 3 });
  assert.doesNotMatch(JSON.stringify(result), /private|alice|bravo|charlie|"count"|lastWatched|poster/i);
  for (const account of accounts) assert.ok(!JSON.stringify(result).includes(account.id));
  // A retried library update can arrive after another tab removed that same episode.
  const episode = { _id: 'tt202:1:2', type: 'series', _mtime: new Date(Date.parse(now) - 1).toISOString(),
    state: { lastWatched: now, timeWatched: 300000, duration: 600000 } };
  const removal = { ...episode, removed: true };
  const save = async (account, ...items) => assert.equal((await post('/account/library', { items }, account)).status, 204);
  for (const account of accounts) await save(account, episode);
  const withSeries = [...result.items, { id: 'tt202', type: 'series' }];
  assert.deepEqual((await popular()).items, withSeries);
  await save(charlie, removal);
  await save(charlie, episode);
  assert.deepEqual((await popular()).items, result.items);
  assert.equal((await (await get('/account/library', charlie.cookie)).json()).items[episode._id].removed, true);
  await save(charlie, { ...episode, _mtime: now });
  assert.deepEqual((await popular()).items, withSeries);
  const laterRemoval = { ...removal, _mtime: now };
  await save(charlie, laterRemoval, { ...episode, _mtime: now });
  assert.deepEqual((await popular()).items, result.items);
  assert.equal((await post('/account/community-sharing', { enabled: false }, charlie)).status, 200);
  assert.deepEqual((await popular()).items, []);
  assert.equal((await post('/account/community-sharing', { enabled: true }, charlie)).status, 200);
  await users.update('charlie', () => null);
  assert.deepEqual((await popular()).items, []);
  assert.equal((await post('/account/community-sharing', { enabled: true }, charlie)).status, 401);
  await users.update('charlie', () => ({ ...encoded, communitySharing: true,
    profileMarker: randomBytes(32).toString('base64url'), revision: randomBytes(16).toString('hex') }));
  assert.deepEqual((await popular()).items, []);
  assert.equal((await get('/account/profile.json', alice.cookie)).status, 200);
  // Oversized or corrupt snapshots fail honestly without parsing unbounded private state.
  await writeFile(join(directory, 'libraries.json'), ' '.repeat(32 * 1024 * 1024 + 1));
  assert.equal((await get('/account/community-popular', alice.cookie)).status, 503);
  await writeFile(join(directory, 'libraries.json'), '{invalid');
  assert.equal((await get('/account/community-popular', alice.cookie)).status, 503);
  await rm(join(directory, 'libraries.json'));
  assert.deepEqual((await popular()).items, []);
});
