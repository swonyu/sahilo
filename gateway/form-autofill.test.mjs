import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createGateway } from './server.mjs';
import { UserStore, passwordHash, passwordMatches } from './store.mjs';
import { securityIdentity } from './owner-security.mjs';

const ORIGIN = 'https://sahilo.example';
const PASSWORD = 'Synthetic admin password 2026';
const NEW_PASSWORD = 'Synthetic viewer password 2026';
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const close = server => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));

async function fixture({ send = async () => {} } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'streamio-account-management-'));
  const store = new UserStore(join(dir, 'users.json'));
  const directory = new UserStore(join(dir, 'user-directory.json'));
  const encoded = await passwordHash(PASSWORD);
  for (const name of ['demouser2', 'viewer']) await store.update(name, () => ({
    ...encoded, profileMarker: randomBytes(32).toString('base64url'), revision: randomBytes(16).toString('hex'), avatar: 'classic-0',
  }));
  await writeFile(join(dir, 'site-addons.json'), '[]');
  const upstream = http.createServer((_req, res) => res.end('Synthetic player'));
  const upstreamPort = await listen(upstream);
  const messages = [];
  const { server, settle } = createGateway({
    publicOrigin: ORIGIN, usersFile: store.filename, addonsFile: join(dir, 'site-addons.json'),
    atlasUsers: ['demouser2', 'reserved-owner'], directWeb: true,
    webTarget: 'http://127.0.0.1:' + upstreamPort,
    recoveryMailer: { enabled: true, async send(message) { await send(message); messages.push(message); } },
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
  return { store, directory, messages, request, post, login, fields,
    async cleanup() { await close(server); await close(upstream); await settle(); await rm(dir, { recursive: true, force: true }); } };
}

// Synthetic fixture only. No saved browser credentials or production accounts are read.
function input(html, id) {
  const tag = html.match(new RegExp('<input[^>]*id="' + id + '"[^>]*>'))?.[0];
  assert.ok(tag, 'missing input ' + id);
  assert.ok(html.includes('for="' + id + '"'), 'missing label for ' + id);
  return tag;
}
function uniqueIds(html) {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length, 'duplicate IDs');
}
test('login, request access and recovery fields have correct credential roles and validation', async () => {
  const f = await fixture();
  try {
    const login = await (await f.request('/login')).text();
    assert.match(input(login, 'username'), /autocomplete="section-login username"/);
    assert.match(input(login, 'password'), /autocomplete="section-login current-password"/);
    const signup = await (await f.request('/signup')).text();
    // Server validation is authoritative; an ASCII-only browser pattern blocks emoji names.
    assert.doesNotMatch(input(signup, 'username'), /pattern=/);
    assert.match(input(signup, 'username'), /autocomplete="section-signup username"/);
    assert.doesNotMatch(signup, /❤️|Your password manager can generate one/);
    assert.match(input(signup, 'username'), /minlength="3" maxlength="40"/);
    assert.match(input(signup, 'password'), /minlength="14" maxlength="256"/);
    for (const id of ['password', 'confirm']) assert.match(input(signup, id), /autocomplete="section-signup new-password"/);
    const forgot = await (await f.request('/forgot-password')).text();
    assert.match(input(forgot, 'username'), /autocomplete="section-recovery username"/);
    const reset = await (await f.request('/reset-password')).text();
    assert.match(input(reset, 'token'), /autocomplete="one-time-code"/);
    for (const id of ['password', 'confirm']) {
      assert.match(input(reset, id), /minlength="14"/);
      assert.match(input(reset, id), /autocomplete="section-recovery new-password"/);
    }
    for (const html of [login, signup, forgot, reset]) uniqueIds(html);
  } finally { await f.cleanup(); }
});
test('admin and target credential identities are separated without adding POST parameters', async () => {
  const f = await fixture();
  try {
    const cookie = await f.login();
    const create = await (await f.request('/atlas/users/new', { cookie })).text();
    const admin = input(create, 'create-owner-username');
    assert.match(admin, /autocomplete="section-owner username"/);
    assert.match(admin, /readonly/);
    assert.doesNotMatch(admin, /\bname=/);
    assert.match(input(create, 'create-owner-password'), /autocomplete="section-owner current-password"/);
    assert.match(input(create, 'create-username'), /autocomplete="section-target username"/);
    for (const id of ['create-password', 'create-confirm']) assert.match(input(create, id), /autocomplete="section-target new-password"/);
    const manage = await (await f.request('/atlas/users/security?u=viewer', { cookie })).text();
    uniqueIds(create); uniqueIds(manage);
    for (const section of ['email', 'password']) {
      assert.match(input(manage, section + '-owner-username'), new RegExp('autocomplete="section-' + section + '-owner username"'));
      assert.match(input(manage, section + '-owner-password'), new RegExp('autocomplete="section-' + section + '-owner current-password"'));
    }
    const recovery = await (await f.request('/account/recovery', { cookie })).text();
    assert.match(input(recovery, 'recovery-username'), /autocomplete="section-recovery username"/);
    assert.match(input(recovery, 'currentPassword'), /autocomplete="section-recovery current-password"/);
    assert.match(input(recovery, 'email'), /type="email"/);
    const account = await (await f.request('/account', { cookie })).text();
    assert.match(input(account, 'account-username'), /autocomplete="section-account username"/);
  } finally { await f.cleanup(); }
});
test('server rejection is linked to fields and never echoes submitted passwords', async () => {
  const f = await fixture();
  try {
    const cookie = await f.login();
    const response = await f.post('/atlas/users/new', { username: 'newviewer', password: NEW_PASSWORD, confirm: NEW_PASSWORD, ownerPassword: 'synthetic incorrect' }, cookie);
    assert.equal(response.status, 401);
    const html = await response.text();
    assert.match(input(html, 'create-owner-password'), /aria-describedby="create-error"/);
    assert.match(html, /id="create-error"[^>]*role="alert"/);
    assert.doesNotMatch(html, /synthetic incorrect|Synthetic viewer password/);
    uniqueIds(html);
  } finally { await f.cleanup(); }
});
test('recovery failures retain accessible retry forms without echoing passwords or codes', async () => {
  const f = await fixture();
  try {
    const reset = await f.post('/reset-password', { username: 'viewer', token: 'synthetic-code', password: NEW_PASSWORD, confirm: 'different synthetic password' });
    assert.equal(reset.status, 400);
    const html = await reset.text();
    assert.match(input(html, 'confirm'), /aria-describedby="recovery-error"/);
    assert.match(html, /id="recovery-error" role="alert"/);
    assert.doesNotMatch(html, /synthetic-code|Synthetic viewer password|different synthetic password/);
    const cookie = await f.login();
    const email = await f.post('/account/recovery/email', { email: 'synthetic@example.test', currentPassword: 'synthetic incorrect' }, cookie);
    assert.equal(email.status, 401);
    const retry = await email.text();
    assert.match(input(retry, 'currentPassword'), /aria-describedby="recovery-error"/);
    assert.doesNotMatch(retry, /synthetic incorrect/);
  } finally { await f.cleanup(); }
});
