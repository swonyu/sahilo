import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createGateway } from './server.mjs';
import { UserStore, passwordHash, passwordMatches, validUsername } from './store.mjs';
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


test('canonical hearts keep exact safe identities and ASCII compatibility', () => {
  for (const name of ['fahda❤️', 'fahda', 'a.b_c-123', 'a'.repeat(40), 'a❤️', 'a'.repeat(38) + '❤️']) assert.equal(validUsername(name), true, name);
  for (const name of ['fahda❤', 'fahda❤︎', 'fahda❤️️', '❤️fahda', 'fahda💙', 'fahda/❤️', 'fahda\\❤️', 'fahda❤️\n', 'fahda❤️\r', 'fahda❤️\0', 'fahda❤️\u202e', 'fahda❤️\u200d', 'fahda%2f❤️', 'fahdá❤️', 'fahda\u0301❤️', 'a'.repeat(39) + '❤️', 'aa', null]) assert.equal(validUsername(name), false, String(name));
  assert.equal('fahda❤️'.normalize('NFC'), 'fahda❤️');
  assert.equal('fahda❤️'.normalize('NFKC'), 'fahda❤️');
});

test('heart signup, approval, duplicate protection, login, remember, switch, recovery and account paths', async () => {
  const f = await fixture();
  try {
    const username = 'fahda❤️'; const owner = await f.login();
    const form = { username, password: NEW_PASSWORD, confirm: NEW_PASSWORD };
    assert.equal((await f.post('/signup', form)).status, 202);
    assert.equal((await f.post('/signup', form)).status, 409);
    assert.equal((await f.post('/requests/approve', { username }, owner)).status, 303);
    assert.ok(await f.store.get(username));
    assert.equal((await f.post('/signup', form)).status, 409);
    const signed = await f.post('/login', { username: 'FAHDA❤️', password: NEW_PASSWORD, remember: '1' });
    assert.equal(signed.status, 303);
    const cookies = signed.headers.getSetCookie();
    const session = cookies.find(c => c.startsWith('__Host-stremio_session=')).split(';')[0];
    const device = cookies.find(c => c.startsWith('__Host-stremio_accounts=')).split(';')[0];
    assert.match(await (await f.request('/login', { cookie: device })).text(), /fahda❤️/);
    assert.equal((await f.post('/login/switch', { username }, device)).status, 303);
    assert.equal((await f.request('/site-config.json', { cookie: session })).status, 200);
    assert.equal((await f.request('/atlas/users', { cookie: session })).status, 403);
    assert.equal((await f.request('/atlas/users/security?u=' + encodeURIComponent(username), { cookie: owner })).status, 200);
    assert.equal((await f.post('/account/recovery/email', { email: 'synthetic@example.test', currentPassword: NEW_PASSWORD }, session)).status, 200);
    const verifyToken = f.messages.at(-1).text.split('\n\n')[1];
    assert.equal((await f.post('/account/recovery/verify', { token: verifyToken }, session)).status, 200);
    assert.equal((await f.post('/forgot-password', { username })).status, 202);
    for (let i = 0; i < 100 && f.messages.length < 2; i++) await new Promise(r => setTimeout(r, 10));
    assert.equal(f.messages.length, 2);
    const resetToken = f.messages.at(-1).text.split('\n\n')[1];
    assert.equal((await f.post('/reset-password', { username, token: resetToken, password: PASSWORD, confirm: PASSWORD })).status, 200);
    assert.equal((await f.post('/login', { username, password: PASSWORD })).status, 303);
    const second = { username: 'another❤️', password: NEW_PASSWORD, confirm: NEW_PASSWORD, ownerPassword: PASSWORD, avatar: 'classic-0' };
    assert.equal((await f.post('/atlas/users/new', second, owner)).status, 303);
    assert.equal((await f.post('/atlas/users/new', second, owner)).status, 409);
    const html = await (await f.request('/atlas/users/new', { cookie: owner })).text();
    assert.doesNotMatch(html, /pattern="\[a-z0-9\]/);
  } finally { await f.cleanup(); }
});
