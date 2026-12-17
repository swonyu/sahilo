import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createGateway } from './server.mjs';
import { UserStore, passwordHash } from './store.mjs';
import { createLoginCelebration } from './login-celebration.mjs';

const ORIGIN = 'https://sahilo.example', PASSWORD = 'Synthetic-celebration-only-123';
const id = name => createHash('sha256').update(`fixture-celebration-${name}`).digest('hex');
const entryOf = response => new URLSearchParams(new URL(response.headers.get('location') || '/', ORIGIN).hash.split('?')[1]).get('loginCelebration');
const cookieOf = (response, prefix) => response.headers.getSetCookie().find(value => value.startsWith(prefix))?.split(';')[0];
async function fixture(eligible = [id('alpha'), id('beta')]) {
  const dir = await mkdtemp(join(tmpdir(), 'streamio-celebration-'));
  const store = new UserStore(join(dir, 'users.json')), hash = await passwordHash(PASSWORD);
  for (const name of ['alpha', 'beta', 'viewer']) await store.update(name, () => ({ ...hash, revision: `revision-${name}`,
    profileMarker: `fixture-celebration-${name}`, avatar: 'classic-0', untouched: name }));
  await writeFile(join(dir, 'addons.json'), '[]');
  const { server, settle } = createGateway({ usersFile: store.filename, addonsFile: join(dir, 'addons.json'),
    publicOrigin: ORIGIN, directWeb: true, atlasUsers: [], celebrationAccountIds: eligible,
    recoveryMailer: { enabled: false }, webTarget: 'http://127.0.0.1:9', readHost: async () => ({}) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const request = (route, { cookie, json, form, accountId, origin = ORIGIN } = {}) => new Promise((resolve, reject) => {
    const post = json !== undefined || form !== undefined;
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path: route, method: post ? 'POST' : 'GET',
      headers: { Host: 'sahilo.example', Accept: 'application/json', ...(cookie ? { Cookie: cookie } : {}),
        ...(post ? { Origin: origin, 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' } : {}),
        ...(accountId ? { 'X-Streamio-Account': accountId } : {}) } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('end', () => {
        const headers = new Headers();
        for (let n = 0; n < res.rawHeaders.length; n += 2) headers.append(res.rawHeaders[n], res.rawHeaders[n + 1]);
        resolve(new Response(res.statusCode === 204 ? null : Buffer.concat(chunks), { status: res.statusCode, headers }));
      });
    }); req.on('error', reject); req.end(form ? new URLSearchParams(form).toString() : json !== undefined ? JSON.stringify(json) : undefined);
  });
  const entries = new Map();
  const login = async (name, remember = false) => {
    const response = await request('/login', { form: { username: name, password: PASSWORD, ...(remember ? { remember: '1' } : {}) } });
    assert.equal(response.status, 303);
    const cookie = cookieOf(response, '__Host-stremio_session=');
    entries.set(cookie, entryOf(response));
    return { response, cookie };
  };
  const claim = (cookie, accountId, display = true, entryId = entries.get(cookie)) => request('/account/login-celebration/claim', { cookie, accountId, json: { display, entryId } });
  return { store, request, login, claim, async close() {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await settle(); await rm(dir, { recursive: true, force: true });
  } };
}

test('real login creates one noncredential event across concurrent tabs; polling and reload cannot replay it', async () => {
  const f = await fixture();
  try {
    const { cookie, response } = await f.login('alpha');
    assert.match(response.headers.get('location'), /^\/#\/\?loginCelebration=[0-9a-f-]{36}$/);
    for (let n = 0; n < 3; n++) {
      const state = await (await f.request('/account/login-celebration', { cookie })).json();
      assert.deepEqual(state, { accountId: id('alpha'), eligible: true, enabled: true });
      await f.request('/workspace-access.json', { cookie });
    }
    const claims = await Promise.all([f.claim(cookie, id('alpha')), f.claim(cookie, id('alpha'))]);
    const events = (await Promise.all(claims.map(response => response.json()))).map(value => value.eventId).filter(Boolean);
    assert.equal(events.length, 1); assert.match(events[0], /^[0-9a-f-]{36}$/);
    assert.equal(events[0], entryOf(response));
    assert.ok(!cookie.includes(events[0])); assert.notEqual(events[0], id('alpha'));
    assert.equal((await (await f.claim(cookie, id('alpha'))).json()).eventId, null);
    const again = await f.login('alpha');
    assert.equal((await (await f.claim(again.cookie, id('alpha'), false)).json()).eventId, null);
    assert.equal((await (await f.claim(again.cookie, id('alpha'))).json()).eventId, null);
  } finally { await f.close(); }
});

test('independent persistent opt-out survives login and changes only the authenticated account', async () => {
  const f = await fixture();
  try {
    let alpha = await f.login('alpha'); const beta = await f.login('beta');
    const save = enabled => f.request('/account/login-celebration', { cookie: alpha.cookie, accountId: id('alpha'), json: { enabled } });
    assert.equal((await save(false)).status, 200);
    assert.equal((await f.store.get('alpha')).loginCelebration, false);
    assert.equal((await f.store.get('alpha')).untouched, 'alpha');
    assert.equal((await f.store.get('beta')).loginCelebration, undefined);
    alpha = await f.login('alpha');
    assert.equal(alpha.response.headers.get('location'), '/');
    assert.equal((await (await f.claim(alpha.cookie, id('alpha'))).json()).eventId, null);
    assert.ok((await (await f.claim(beta.cookie, id('beta'))).json()).eventId);
    assert.equal((await save(true)).status, 200);
    assert.equal((await (await f.claim(alpha.cookie, id('alpha'))).json()).eventId, null, 'enabling is not a login event');
    alpha = await f.login('alpha'); assert.ok((await (await f.claim(alpha.cookie, id('alpha'))).json()).eventId);
  } finally { await f.close(); }
});

test('intentional saved-account entry creates a fresh event, while ordinary accounts and logout receive none', async () => {
  const f = await fixture();
  try {
    const { cookie, response } = await f.login('alpha', true);
    const first = (await (await f.claim(cookie, id('alpha'))).json()).eventId;
    const device = cookieOf(response, '__Host-stremio_accounts=');
    const switched = await f.request('/login/switch', { cookie: device, form: { username: 'alpha' } });
    assert.equal(switched.status, 303);
    const active = cookieOf(switched, '__Host-stremio_session=');
    const second = (await (await f.claim(active, id('alpha'), true, entryOf(switched))).json()).eventId;
    assert.ok(second); assert.notEqual(first, second);
    const viewer = await f.login('viewer');
    assert.equal(viewer.response.headers.get('location'), '/');
    assert.equal((await (await f.claim(viewer.cookie, id('viewer'))).json()).eventId, null);
    assert.equal((await f.request('/account/login-celebration', { cookie: viewer.cookie, accountId: id('viewer'), json: { enabled: true, eligible: true } })).status, 403);
    await f.request('/logout', { cookie: active, form: {} });
    assert.equal((await f.claim(active, id('alpha'))).status, 401);
  } finally { await f.close(); }
});

test('eligibility is empty by default and malformed configuration fails closed', async () => {
  for (const eligible of [[], ['alpha'], [id('alpha'), id('beta'), id('viewer')]]) {
    const f = await fixture(eligible);
    try {
      const { cookie, response } = await f.login('alpha');
      assert.equal(response.headers.get('location'), '/');
      assert.deepEqual(await (await f.request('/account/login-celebration', { cookie })).json(), { accountId: id('alpha'), eligible: false, enabled: false });
      assert.equal((await (await f.claim(cookie, id('alpha'))).json()).eventId, null);
    } finally { await f.close(); }
  }
});

test('preference and claim reject missing auth, foreign origin, stale account and stale revision', async () => {
  const f = await fixture();
  try {
    const { cookie } = await f.login('alpha');
    for (const route of ['/account/login-celebration', '/account/login-celebration/claim']) {
      const json = route.endsWith('/claim') ? { display: true } : { enabled: false };
      assert.equal((await f.request(route, { json, accountId: id('alpha') })).status, 401);
      assert.equal((await f.request(route, { cookie, json, accountId: id('alpha'), origin: 'https://foreign.test' })).status, 403);
      assert.equal((await f.request(route, { cookie, json, accountId: id('beta') })).status, 409);
    }
    await f.store.update('alpha', user => ({ ...user, revision: 'changed' }));
    assert.equal((await f.claim(cookie, id('alpha'))).status, 401);
    assert.equal((await f.store.get('alpha')).loginCelebration, undefined);
  } finally { await f.close(); }
});

test('an older reloaded or hidden tab cannot consume the next intentional saved-account entry', async () => {
  const f = await fixture();
  try {
    const { cookie, response } = await f.login('alpha', true);
    const firstId = (await (await f.claim(cookie, id('alpha'))).json()).eventId;
    const device = cookieOf(response, '__Host-stremio_accounts=');
    const switched = await f.request('/login/switch', { cookie: device, form: { username: 'alpha' } });
    const entryId = entryOf(switched);
    for (const old of [undefined, firstId]) {
      const skipped = await f.request('/account/login-celebration/claim', { cookie, accountId: id('alpha'), json: { display: false, entryId: old } });
      assert.equal((await skipped.json()).eventId, null);
    }
    const matching = await f.request('/account/login-celebration/claim', { cookie, accountId: id('alpha'), json: { display: true, entryId } });
    const received = (await matching.json()).eventId;
    assert.ok(received, 'the new sign-in tab must retain its own event');
    assert.equal(received, entryId);
    assert.notEqual(received, firstId);
  } finally { await f.close(); }
});

test('copied markers cannot consume another account or another session event, while a matching reload consumes once', async () => {
  const f = await fixture();
  try {
    const alpha = await f.login('alpha'), otherDevice = await f.login('alpha'), beta = await f.login('beta');
    const alphaEntry = entryOf(alpha.response), otherEntry = entryOf(otherDevice.response), betaEntry = entryOf(beta.response);
    assert.equal((await (await f.claim(otherDevice.cookie, id('alpha'), false, alphaEntry)).json()).eventId, null);
    assert.equal((await (await f.claim(alpha.cookie, id('alpha'), false, betaEntry)).json()).eventId, null);
    assert.equal((await (await f.claim(alpha.cookie, id('alpha'))).json()).eventId, alphaEntry);
    assert.equal((await (await f.claim(beta.cookie, id('beta'))).json()).eventId, betaEntry);
    assert.equal((await (await f.claim(otherDevice.cookie, id('alpha'), false, otherEntry)).json()).eventId, null);
    assert.equal((await (await f.claim(otherDevice.cookie, id('alpha'), true, otherEntry)).json()).eventId, null);
  } finally { await f.close(); }
});

test('entry expiry and unavailable account storage consume events without a later replay', async () => {
  let clock = 1000, unavailable = false;
  const auth = { key: 'synthetic-session', username: 'alpha', accountId: id('alpha'), revision: 'one' };
  const user = { revision: 'one', profileMarker: 'fixture-celebration-alpha' };
  const sessions = new Map([[auth.key, { ...auth, expires: 1000000 }]]), handlers = new Map();
  const controller = createLoginCelebration({ sessions, accountIds: [auth.accountId], now: () => clock,
    store: { async get() { if (unavailable) throw Error('unavailable'); return user; } } });
  controller.mount({ get(path, ...callbacks) { handlers.set(path, callbacks.at(-1)); }, post(path, ...callbacks) { handlers.set(path, callbacks.at(-1)); } }, {});
  let entryId;
  const claim = async () => {
    let status = 200, body;
    const res = { set() { return this; }, status(value) { status = value; return this; }, json(value) { body = value; } };
    await handlers.get('/account/login-celebration/claim')({ auth, body: { display: true, entryId } }, res);
    return { status, body };
  };
  entryId = controller.recordEntry(auth, user); clock += 60001;
  assert.equal((await claim()).body.eventId, null);
  entryId = controller.recordEntry(auth, user); unavailable = true;
  assert.equal((await claim()).status, 503);
  unavailable = false; assert.equal((await claim()).body.eventId, null);
  entryId = controller.recordEntry(auth, user); sessions.clear();
  assert.equal((await claim()).status, 401);
});
