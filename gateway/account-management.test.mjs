import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createGateway } from './server.mjs';
import { UserStore, passwordHash, passwordMatches, validUsername, validPassword } from './store.mjs';
import { securityIdentity } from './owner-security.mjs';

const ORIGIN = 'https://sahilo.example';
const PASSWORD = 'Synthetic admin password 2026';
const NEW_PASSWORD = 'Synthetic viewer password 2026';
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const close = server => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));

async function fixture({ send = async () => {}, mailEnabled = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'streamio-account-management-'));
  const store = new UserStore(join(dir, 'users.json'));
  const directory = new UserStore(join(dir, 'user-directory.json'));
  const requests = new UserStore(join(dir, 'signup-requests.json'));
  const encoded = await passwordHash(PASSWORD);
  for (const name of ['demouser2', 'viewer']) await store.update(name, () => ({
    ...encoded, profileMarker: randomBytes(32).toString('base64url'), revision: randomBytes(16).toString('hex'), avatar: 'classic-0',
  }));
  await writeFile(join(dir, 'site-addons.json'), '[]');
  const upstream = http.createServer((_req, res) => res.end('Synthetic player'));
  const upstreamPort = await listen(upstream);
  const messages = [];
  const { server, settle, store: gatewayStore } = createGateway({
    publicOrigin: ORIGIN, usersFile: store.filename, addonsFile: join(dir, 'site-addons.json'),
    atlasUsers: ['demouser2', 'reserved-owner'], directWeb: true,
    webTarget: 'http://127.0.0.1:' + upstreamPort,
    recoveryMailer: { enabled: mailEnabled, async send(message) { await send(message); messages.push(message); } },
  });
  const port = await listen(server);
  const request = (route, { method = 'GET', cookie, body, origin = ORIGIN, accept } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: route, method, headers: {
      Host: 'sahilo.example', ...(cookie ? { Cookie: cookie } : {}), ...(accept ? { Accept: accept } : {}),
      ...(method === 'POST' ? { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const headers = new Headers();
        for (let i = 0; i < res.rawHeaders.length; i += 2) headers.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
        resolve(new Response(res.statusCode === 204 ? null : Buffer.concat(chunks), { status: res.statusCode, headers }));
      });
    });
    req.on('error', reject); req.end(body ? new URLSearchParams(body).toString() : undefined);
  });
  const post = (route, body, cookie, origin) => request(route, { method: 'POST', body, cookie, origin });
  const login = async (username = 'demouser2', password = PASSWORD) => {
    const response = await post('/login', { username, password });
    assert.equal(response.status, 303);
    return response.headers.getSetCookie().find(value => value.startsWith('__Host-stremio_session=')).split(';')[0];
  };
  const fields = async username => {
    const user = await store.get(username);
    return { username, account: securityIdentity(user), revision: user.revision };
  };
  return { dir, store, gatewayStore, directory, requests, messages, request, post, login, fields,
    async cleanup() { await close(server); await close(upstream); await settle(); await rm(dir, { recursive: true, force: true }); } };
}

test('compact creation requires admin reauthentication and creates a viewer with pending email verification', async () => {
  const f = await fixture();
  try {
    const owner = await f.login(); const viewer = await f.login('viewer');
    const html = await (await f.request('/atlas/users/new', { cookie: owner })).text();
    assert.match(html, /name="email" type="email"/);
    assert.match(html, /name="ownerPassword"/);
    assert.ok(html.indexOf('>Create account</button>') < html.indexOf('<details class="avatar-options">'));
    const form = { username: 'newviewer', email: 'New.Viewer@EXAMPLE.test', password: NEW_PASSWORD, confirm: NEW_PASSWORD, ownerPassword: PASSWORD, avatar: 'anime-7' };
    assert.equal((await f.post('/atlas/users/new', form, viewer)).status, 403);
    assert.equal((await f.post('/atlas/users/new', form, owner, 'https://evil.test')).status, 403);
    const wrong = await f.post('/atlas/users/new', { ...form, ownerPassword: 'wrong' }, owner);
    assert.equal(wrong.status, 401);
    const wrongHtml = await wrong.text();
    assert.match(wrongHtml, /value="newviewer"/); assert.match(wrongHtml, /value="New.Viewer@EXAMPLE.test"/);
    assert.doesNotMatch(wrongHtml, /Synthetic viewer password|value="wrong"/);
    assert.equal(await f.store.get('newviewer'), null); assert.equal(f.messages.length, 0);
    assert.equal((await f.post('/atlas/users/new', { ...form, username: 'reserved-owner' }, owner)).status, 400);
    assert.equal((await f.post('/atlas/users/new', { ...form, email: 'a..b@example.test' }, owner)).status, 400);
    assert.equal((await f.post('/atlas/users/new', form, owner)).status, 303);
    const created = await f.store.get('newviewer');
    assert.equal(created.avatar, 'anime-7'); assert.ok(await passwordMatches(NEW_PASSWORD, created));
    assert.equal(created.recoveryData.verified, undefined); assert.equal(created.recoveryData.verify.email, 'new.viewer@example.test');
    assert.equal((await f.directory.get('newviewer')).email, 'new.viewer@example.test');
    assert.equal(f.messages.length, 1); assert.equal(f.messages[0].from, 'recovery@example.invalid');
    assert.equal((await f.post('/login', { username: form.email, password: NEW_PASSWORD })).status, 401);
    const token = f.messages[0].text.split('\n\n')[1];
    assert.equal((await f.post('/verify-recovery-email', { username: form.username, token })).status, 200);
    const newSession = await f.login('NEW.VIEWER@example.test', NEW_PASSWORD);
    assert.equal((await f.request('/atlas/users', { cookie: newSession })).status, 403);
    const profile = await (await f.request('/workspace-access.json', { cookie: newSession })).json();
    assert.equal(profile.username, 'newviewer'); assert.equal(profile.atlas, false);
    assert.equal((await f.post('/atlas/users/new', form, owner)).status, 409);
    assert.equal((await f.post('/atlas/users/new', { ...form, username: 'different' }, owner)).status, 409);
    assert.equal(await f.store.get('different'), null);
  } finally { await f.cleanup(); }
});

test('mail failure after account creation preserves the account and email for a safe retry', async () => {
  let unavailable = true;
  const f = await fixture({ send: async () => { if (unavailable) throw new Error('Synthetic mail failure'); } });
  try {
    const owner = await f.login();
    const created = await f.post('/atlas/users/new', { username: 'mailretry', email: 'retry@example.test', password: NEW_PASSWORD, confirm: NEW_PASSWORD, ownerPassword: PASSWORD }, owner);
    assert.equal(created.status, 303);
    assert.match(created.headers.get('location'), /created=1&email=failed/);
    assert.ok(await passwordMatches(NEW_PASSWORD, await f.store.get('mailretry')));
    assert.equal((await f.directory.get('mailretry')).email, 'retry@example.test');
    assert.equal((await f.store.get('mailretry')).recoveryData.verify, undefined);
    const html = await (await f.request(created.headers.get('location'), { cookie: owner })).text();
    assert.match(html, /Account created\. Email not sent/); assert.match(html, /value="retry@example.test"/);
    unavailable = false;
    assert.equal((await f.post('/atlas/users/recovery', { ...await f.fields('mailretry'), email: 'retry@example.test', ownerPassword: PASSWORD }, owner)).status, 303);
    assert.equal(f.messages.length, 1);
    assert.ok((await f.store.get('mailretry')).recoveryData.verify);
  } finally { await f.cleanup(); }
});

test('created account does not offer an unavailable email retry when delivery is disabled', async () => {
  const f = await fixture({ mailEnabled: false });
  try {
    const owner = await f.login();
    const created = await f.post('/atlas/users/new', { username: 'maildisabled', email: 'disabled@example.test', password: NEW_PASSWORD, confirm: NEW_PASSWORD, ownerPassword: PASSWORD }, owner);
    assert.equal(created.status, 303);
    const html = await (await f.request(created.headers.get('location'), { cookie: owner })).text();
    assert.match(html, /Account created\. Email sending is unavailable\./);
    assert.doesNotMatch(html, /Try again below/);
    assert.match(html, /type="submit" disabled>Save &amp; verify email/);
    assert.ok(await passwordMatches(NEW_PASSWORD, await f.store.get('maildisabled')));
    assert.equal(f.messages.length, 0);
  } finally { await f.cleanup(); }
});

test('email changes require reauthentication and verification while legacy directory writes cannot mutate accounts', async () => {
  const f = await fixture();
  try {
    await f.store.update('viewer', user => ({ ...user, recoveryData: { verified: { identity: user.profileMarker, email: 'old@example.test', verifiedAt: '2026-01-01T00:00:00.000Z' } } }));
    const owner = await f.login(); const viewer = await f.login('viewer');
    const original = await f.store.get('viewer');
    const form = { ...await f.fields('viewer'), email: 'new@example.test', ownerPassword: PASSWORD };
    assert.equal((await f.post('/atlas/users/recovery', form, viewer)).status, 403);
    assert.equal((await f.post('/atlas/users/recovery', { ...form, ownerPassword: 'wrong' }, owner)).status, 401);
    assert.equal((await f.post('/atlas/users/recovery', { ...form, revision: 'stale' }, owner)).status, 409);
    assert.equal(await f.directory.get('viewer'), null); assert.deepEqual(await f.store.get('viewer'), original);
    const oldPost = await f.post('/atlas/users', { username: 'viewer', email: 'bypass@example.test' }, owner);
    assert.equal(oldPost.status, 303); assert.match(oldPost.headers.get('location'), /security\?u=viewer&legacy=1/);
    assert.equal(await f.directory.get('viewer'), null); assert.deepEqual(await f.store.get('viewer'), original);
    assert.equal((await f.post('/atlas/users/recovery', form, owner)).status, 303);
    assert.equal((await f.directory.get('viewer')).email, 'new@example.test');
    assert.equal((await f.store.get('viewer')).recoveryData.verified.email, 'old@example.test');
    await f.login('old@example.test');
    assert.equal((await f.post('/login', { username: 'new@example.test', password: PASSWORD })).status, 401);
    const page = await (await f.request('/atlas/users/security?u=viewer', { cookie: owner })).text();
    assert.match(page, /Save &amp; verify email/); assert.match(page, /Pending: new@example.test/);
    assert.ok(page.indexOf('<h2>Email</h2>') < page.indexOf('<summary>Password</summary>'));
    const token = f.messages[0].text.split('\n\n')[1];
    assert.equal((await f.post('/verify-recovery-email', { username: 'viewer', token })).status, 200);
    assert.equal((await f.post('/login', { username: 'old@example.test', password: PASSWORD })).status, 401);
    await f.login('new@example.test');
    const directory = await (await f.request('/atlas/users', { cookie: owner })).text();
    assert.match(directory, /Manage account/); assert.doesNotMatch(directory, /<form|name="email"/);
    assert.match(directory, /new@example.test/); assert.doesNotMatch(directory, /profileMarker|revision|scrypt/);
    const viewerProfile = await (await f.request('/account/profile.json', { cookie: viewer })).text();
    assert.doesNotMatch(viewerProfile, /example.test/);
  } finally { await f.cleanup(); }
});


const cookieOf = (response, prefix) => response.headers.getSetCookie().find(value => value.startsWith(prefix))?.split(';')[0];

test('saved account choices hide credentials until deliberate password sign-in and never authenticate a remembered name', async () => {
  const f = await fixture();
  try {
    const kept = await f.post('/login', { username: 'viewer', password: PASSWORD, remember: '1' });
    const device = cookieOf(kept, '__Host-stremio_accounts=');
    const html = await (await f.request('/login', { cookie: device })).text();
    assert.match(html, /action="\/login\/switch"/);
    assert.match(html, /Continue/);
    assert.match(html, /Use another account/);
    assert.doesNotMatch(html, /id="(?:username|password)"/);
    const another = await (await f.request('/login?another=1', { cookie: device })).text();
    assert.match(another, /id="username"/); assert.match(another, /id="password"/);
    assert.match(another, /name="remember" value="1" checked/);
    const selected = await (await f.request('/login?u=viewer', { cookie: device })).text();
    assert.match(selected, /value="viewer"/); assert.match(selected, /Not this account/);
    assert.equal((await f.post('/login/switch', { username: 'viewer' }, device)).headers.get('location'), '/');
    await f.store.update('viewer', user => ({ ...user, revision: randomBytes(16).toString('hex') }));
    const expired = await f.post('/login/switch', { username: 'viewer' }, device);
    assert.equal(expired.headers.get('location'), '/login?u=viewer');
    assert.equal(cookieOf(expired, '__Host-stremio_session='), undefined);
    const short = await f.post('/login', { username: 'viewer', password: PASSWORD });
    const nameOnly = cookieOf(short, '__Host-stremio_accounts=');
    const choice = await (await f.request('/login', { cookie: nameOnly })).text();
    assert.doesNotMatch(choice, /id="(?:username|password)"/);
    assert.match(choice, /href="\/login\?u=viewer"/);
    const blocked = await f.post('/login/switch', { username: 'viewer' }, nameOnly);
    assert.equal(blocked.headers.get('location'), '/login?u=viewer');
    assert.equal(cookieOf(blocked, '__Host-stremio_session='), undefined);
  } finally { await f.cleanup(); }
});

test('concise form copy retains username and password validation including existing heart support', async () => {
  const f = await fixture();
  try {
    const owner = await f.login();
    for (const [route, cookie] of [['/signup', undefined], ['/atlas/users/new', owner]]) {
      const html = await (await f.request(route, { cookie })).text();
      assert.doesNotMatch(html, /password manager|heart|at least 14|username-hint/i);
      assert.match(html, /minlength="14" maxlength="256"/);
    }
    assert.equal(validUsername('a❤️'), true);
    for (const name of ['ab', 'Auser', '_user', 'a'.repeat(41)]) assert.equal(validUsername(name), false);
    assert.equal(validUsername('a.b-c_d'), true);
    assert.equal(validPassword('a'.repeat(13)), false);
    assert.equal(validPassword('a'.repeat(14)), true);
    assert.equal(validPassword('a'.repeat(257)), false);
    const bad = await f.post('/atlas/users/new', { username: '_bad', email: 'test@example.test', password: NEW_PASSWORD, confirm: NEW_PASSWORD, ownerPassword: PASSWORD }, owner);
    assert.equal(bad.status, 400);
    const errorHtml = await bad.text();
    assert.match(errorHtml, /role="alert"/); assert.match(errorHtml, /aria-describedby="create-error"/);
  } finally { await f.cleanup(); }
});

test('user deletion requires admin, origin, fresh password, exact confirmation and unchanged target; revokes access and preserves content', async () => {
  const f = await fixture();
  try {
    await f.store.update('viewer', user => ({ ...user, recoveryData: { verified: { identity: user.profileMarker, email: 'viewer@example.test', verifiedAt: '2026-01-01T00:00:00.000Z' } } }));
    const owner = await f.login(); const viewer = await f.login('viewer');
    const fields = await f.fields('viewer');
    await f.directory.update('viewer', () => ({ account: fields.account, email: 'viewer@example.test' }));
    await f.directory.update('demouser2', () => ({ account: 'synthetic-owner-contact', email: 'owner@example.test' }));
    const originalOwner = await f.store.get('demouser2');
    const ownerContact = await f.directory.get('demouser2');
    const content = join(f.dir, 'saved-content-sentinel.json');
    await writeFile(content, '{"retained":true}');
    const form = { ...fields, ownerPassword: PASSWORD, confirmUsername: 'viewer' };
    const page = await (await f.request('/atlas/users/security?u=viewer', { cookie: owner })).text();
    assert.match(page, /action="\/atlas\/users\/delete"/);
    assert.match(page, /name="confirmUsername"/); assert.match(page, /delete-owner-password/);
    assert.equal((await f.post('/atlas/users/delete', form)).status, 401);
    assert.equal((await f.post('/atlas/users/delete', form, viewer)).status, 403);
    assert.equal((await f.post('/atlas/users/delete', form, owner, 'https://evil.test')).status, 403);
    assert.equal((await f.post('/atlas/users/delete', { ...form, ownerPassword: 'wrong' }, owner)).status, 401);
    assert.equal((await f.post('/atlas/users/delete', { ...form, confirmUsername: 'VIEWER' }, owner)).status, 400);
    assert.equal((await f.post('/atlas/users/delete', { ...form, account: 'stale' }, owner)).status, 409);
    assert.equal((await f.post('/atlas/users/delete', { ...form, revision: 'stale' }, owner)).status, 409);
    assert.equal((await f.post('/atlas/users/delete', { ...await f.fields('demouser2'), ownerPassword: PASSWORD, confirmUsername: 'demouser2' }, owner)).status, 400);
    assert.ok(await f.store.get('viewer'));
    const deleted = await f.post('/atlas/users/delete', form, owner);
    assert.equal(deleted.status, 200); assert.match(await deleted.text(), /User deleted/);
    assert.equal(await f.store.get('viewer'), null); assert.equal(await f.directory.get('viewer'), null);
    assert.deepEqual(await f.store.get('demouser2'), originalOwner);
    assert.deepEqual(await f.directory.get('demouser2'), ownerContact);
    assert.equal(await readFile(content, 'utf8'), '{"retained":true}');
    assert.equal((await f.request('/account/profile.json', { cookie: viewer, accept: 'application/json' })).status, 401);
    assert.equal((await f.post('/login', { username: 'viewer', password: PASSWORD })).status, 401);
    assert.equal((await f.post('/login', { username: 'viewer@example.test', password: PASSWORD })).status, 401);
    await f.store.update('viewer', () => ({ ...originalOwner, profileMarker: randomBytes(32).toString('base64url'), revision: randomBytes(16).toString('hex') }));
    assert.equal((await f.post('/atlas/users/delete', form, owner)).status, 409);
    assert.ok(await f.store.get('viewer'));
  } finally { await f.cleanup(); }
});

test('concurrent admin deletion cannot remove the final administrator', async () => {
  const f = await fixture();
  try {
    const original = await f.store.get('demouser2');
    await f.store.update('reserved-owner', () => ({ ...original, profileMarker: randomBytes(32).toString('base64url'), revision: randomBytes(16).toString('hex') }));
    const first = await f.login('demouser2'); const second = await f.login('reserved-owner');
    const firstTarget = await f.fields('reserved-owner'); const secondTarget = await f.fields('demouser2');
    const results = await Promise.all([
      f.post('/atlas/users/delete', { ...firstTarget, ownerPassword: PASSWORD, confirmUsername: 'reserved-owner' }, first),
      f.post('/atlas/users/delete', { ...secondTarget, ownerPassword: PASSWORD, confirmUsername: 'demouser2' }, second),
    ]);
    assert.equal(results.filter(result => result.status === 200).length, 1);
    assert.ok(results.some(result => [401, 409].includes(result.status)));
    const doc = await f.store.read();
    assert.equal(['demouser2', 'reserved-owner'].filter(name => doc.users[name]).length, 1);
  } finally { await f.cleanup(); }
});

test('configured owner names stay reserved for signup and pre-existing requests cannot inherit owner access', async () => {
  const f = await fixture();
  try {
    const owner = await f.login();
    const form = { username: 'reserved-owner', password: NEW_PASSWORD, confirm: NEW_PASSWORD };
    assert.equal((await f.post('/signup', form)).status, 409);
    assert.equal((await f.requests.get('reserved-owner')), null);

    // Simulate a request that predates deletion of this configured owner account.
    const encoded = await passwordHash(NEW_PASSWORD);
    const ownerEncoded = await passwordHash(PASSWORD);
    await f.requests.update('reserved-owner', () => ({ ...encoded, requestedAt: new Date().toISOString() }));
    await f.store.update('reserved-owner', () => ({
      ...ownerEncoded,
      profileMarker: randomBytes(32).toString('base64url'),
      revision: randomBytes(16).toString('hex'),
    }));
    const target = await f.fields('reserved-owner');
    const deleted = await f.post('/atlas/users/delete', {
      ...target, ownerPassword: PASSWORD, confirmUsername: 'reserved-owner',
    }, owner);
    assert.equal(deleted.status, 200);
    assert.equal(await f.store.get('reserved-owner'), null);

    const approval = await f.post('/requests/approve', { username: 'reserved-owner' }, owner);
    assert.equal(approval.status, 303);
    assert.equal(approval.headers.get('location'), '/requests?status=reserved&u=reserved-owner');
    assert.equal(await f.store.get('reserved-owner'), null);
    assert.equal(await f.requests.get('reserved-owner'), null);
    assert.equal((await f.post('/signup', form)).status, 409);
  } finally { await f.cleanup(); }
});

test('owner avatar routes honor withdrawals, authorization and stale account protection', async () => {
  const f = await fixture();
  try {
    const owner = await f.login();
    const viewer = await f.login('viewer');
    const target = { ...await f.fields('viewer'), previous: 'classic-0', avatar: 'anilist-1' };
    const create = { username: 'portraitviewer', ownerPassword: PASSWORD, password: NEW_PASSWORD, confirm: NEW_PASSWORD, avatar: target.avatar };
    assert.equal((await f.post('/atlas/users/avatar', target, viewer)).status, 403);
    assert.equal((await f.post('/atlas/users/avatar', target, owner, 'https://evil.test')).status, 403);
    assert.equal((await f.post('/atlas/users/avatar', { ...target, account: 'obsolete' }, owner)).status, 409);
    assert.equal((await f.post('/atlas/users/avatar', target, owner)).status, 303);
    const saved = await f.store.get('viewer');
    const policy = join(f.dir, 'avatar-withdrawals.json');
    await writeFile(policy, JSON.stringify({ version: 1, withdrawn: [target.avatar] }), { mode: 0o600 });
    assert.equal((await f.post('/atlas/users/avatar', { ...target, previous: target.avatar }, owner)).status, 400);
    assert.equal((await f.post('/atlas/users/new', create, owner)).status, 400);
    assert.equal(await f.store.get(create.username), null);
    assert.deepEqual(await f.store.get('viewer'), saved);
    await writeFile(policy, JSON.stringify({ version: 1, withdrawn: [] }));
    assert.equal((await f.post('/atlas/users/new', create, owner)).status, 303);
    assert.equal((await f.store.get(create.username)).avatar, target.avatar);
  } finally { await f.cleanup(); }
});

test('both owner avatar routes recheck withdrawals inside queued writes', async () => {
  for (const route of ['/atlas/users/avatar', '/atlas/users/new']) {
    const f = await fixture();
    try {
      const owner = await f.login();
      const avatar = 'anilist-1';
      const original = f.gatewayStore.update.bind(f.gatewayStore);
      const username = route.endsWith('/new') ? 'queuedportrait' : 'viewer';
      f.gatewayStore.update = async (name, operation) => {
        if (name === username) await writeFile(join(f.dir, 'avatar-withdrawals.json'), JSON.stringify({ version: 1, withdrawn: [avatar] }), { mode: 0o600 });
        return original(name, operation);
      };
      const body = route.endsWith('/new') ? { username, avatar, ownerPassword: PASSWORD, password: NEW_PASSWORD, confirm: NEW_PASSWORD } : { ...await f.fields(username), previous: 'classic-0', avatar };
      const response = await f.post(route, body, owner);
      assert.equal(response.status, 400);
      if (route.endsWith('/new')) assert.equal(await f.store.get(username), null);
      else assert.equal((await f.store.get(username)).avatar, 'classic-0');
    } finally { await f.cleanup(); }
  }
});
