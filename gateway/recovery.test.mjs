import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { UserStore, passwordHash, passwordMatches } from './store.mjs';
import { createRecovery, mountRecovery, RECOVERY_FROM } from './recovery.mjs';

const password = 'synthetic test password only';
const replacement = 'synthetic replacement password';
const origin = 'https://streamio.example';
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'streamio-recovery-test-'));
  t.after(async () => { await store.pending; await rm(dir, { recursive: true, force: true }); });
  const store = new UserStore(join(dir, 'users.json'));
  await store.update('alice', async () => ({ ...await passwordHash(password), revision: 'revision1', profileMarker: 'synthetic-stable-identity', contactEmail: 'unverified@example.com' }));
  const messages = [], revoked = [];
  let time = 1_800_000_000_000;
  const options = { store, origin, now: () => time, mailer: { enabled: true, send: async message => { messages.push(message); } }, revokeUser: user => revoked.push(user) };
  const recovery = createRecovery(options);
  const token = () => messages.at(-1).text.split('\n\n')[1];
  const verify = async (email = 'alice@example.com') => {
    const revision = (await store.get('alice')).revision;
    await recovery.beginVerification('alice', revision, password, email);
    await recovery.verify('alice', revision, token());
  };
  return { store, messages, revoked, options, recovery, token, verify, tick: ms => { time += ms; } };
}
test('manual contact email is never a recovery authority; disabled mail cannot claim sent', async t => {
  const f = await fixture(t);
  await f.recovery.requestReset('alice'); assert.equal(f.messages.length, 0);
  const disabled = createRecovery({ ...f.options, mailer: undefined });
  assert.equal(disabled.status().enabled, false);
  await assert.rejects(disabled.beginVerification('alice', 'revision1', password, 'alice@example.com'), /not configured/);
  await disabled.requestReset('alice'); assert.equal(f.messages.length, 0);
});
test('unknown, unverified and stale recovery identities do not write the auth database', async t => {
  const f = await fixture(t);
  let updates = 0;
  const observedStore = { get: username => f.store.get(username), update: (...args) => { updates++; return f.store.update(...args); } };
  const recovery = createRecovery({ ...f.options, store: observedStore });
  await recovery.requestReset('nonexistent');
  await recovery.requestReset('alice');
  await f.store.update('alice', user => ({ ...user, recoveryData: { verified: { email: 'alice@example.com', identity: 'previous-account' } } }));
  await recovery.requestReset('alice');
  await f.store.update('alice', user => ({ ...user, recoveryData: { verified: { email: 'invalid', identity: user.profileMarker } } }));
  await recovery.requestReset('alice');
  assert.equal(updates, 0); assert.equal(f.messages.length, 0);
});
test('verification requires current password and session revision; identity-bound, single-use proof', async t => {
  const f = await fixture(t);
  await assert.rejects(f.recovery.beginVerification('alice', 'revision1', 'incorrect', 'alice@example.com'), /incorrect/);
  await assert.rejects(f.recovery.beginVerification('alice', 'stale', password, 'alice@example.com'), /incorrect/);
  await f.recovery.beginVerification('alice', 'revision1', password, 'alice@example.com');
  const token = f.token();
  assert.equal(f.messages[0].from, RECOVERY_FROM);
  assert.ok(!f.messages[0].text.includes('?')); assert.ok(!f.messages[0].text.includes('#'));
  assert.ok(!(await readFile(f.store.filename, 'utf8')).includes(token));
  await assert.rejects(f.recovery.verify('alice', 'stale', token));
  await f.recovery.verify('alice', 'revision1', token);
  await assert.rejects(f.recovery.verify('alice', 'revision1', token));
  assert.equal((await f.store.get('alice')).recoveryData.verified.email, 'alice@example.com');
});
test('reset survives restart, rotates revision and invalidates sessions only on success, replay fails', async t => {
  const f = await fixture(t); await f.verify();
  await f.recovery.requestReset('alice'); const token = f.token();
  assert.equal((await f.store.get('alice')).revision, 'revision1');
  assert.equal(f.revoked.length, 0);
  assert.ok(!(await readFile(f.store.filename, 'utf8')).includes(token));
  const restarted = createRecovery({ ...f.options, store: new UserStore(f.store.filename) });
  await restarted.reset('alice', token, replacement);
  const user = await f.store.get('alice');
  assert.notEqual(user.revision, 'revision1'); assert.equal(user.profileMarker, 'synthetic-stable-identity');
  assert.ok(await passwordMatches(replacement, user)); assert.ok(!await passwordMatches(password, user));
  assert.deepEqual(f.revoked, ['alice']); assert.equal(user.recoveryData.reset, undefined);
  await assert.rejects(restarted.reset('alice', token, replacement));
});
test('expired/malformed codes, username reuse, changed password, and changed recovery email reject reset', async t => {
  const f = await fixture(t); await f.verify();
  await f.recovery.requestReset('alice'); const first = f.token();
  for (const token of ['', 'short', {}, null, first + 'a']) await assert.rejects(f.recovery.reset('alice', token, replacement));
  await assert.rejects(f.recovery.reset('alice', first, 'short'));
  f.tick(15 * 60_000); await assert.rejects(f.recovery.reset('alice', first, replacement));
  await f.recovery.requestReset('alice'); const second = f.token();
  await f.store.update('alice', user => ({ ...user, profileMarker: 'different-account' }));
  await assert.rejects(f.recovery.reset('alice', second, replacement));
  await f.store.update('alice', user => ({ ...user, profileMarker: 'synthetic-stable-identity', revision: 'revision2' }));
  await assert.rejects(f.recovery.reset('alice', second, replacement));
  await f.recovery.requestReset('alice'); const third = f.token();
  await f.verify('changed@example.com');
  await assert.rejects(f.recovery.reset('alice', third, replacement));
});
test('concurrent submissions consume once across store instances', async t => {
  const f = await fixture(t); await f.verify(); await f.recovery.requestReset('alice'); const token = f.token();
  const other = createRecovery({ ...f.options, store: new UserStore(f.store.filename) });
  const results = await Promise.allSettled([f.recovery.reset('alice', token, replacement), other.reset('alice', token, replacement)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(f.revoked.length, 1);
});
test('resends invalidate older tokens, persist account throttles and never expose mail errors', async t => {
  const f = await fixture(t); await f.verify();
  await f.recovery.requestReset('alice'); const old = f.token();
  await f.recovery.requestReset('alice'); await assert.rejects(f.recovery.reset('alice', old, replacement));
  await f.recovery.requestReset('alice');
  const count = f.messages.length;
  await createRecovery({ ...f.options, store: new UserStore(f.store.filename) }).requestReset('alice');
  assert.equal(f.messages.length, count);
  f.tick(15 * 60_000);
  const failing = createRecovery({ ...f.options, mailer: { enabled: true, send: async () => { throw Error('synthetic sensitive mail contents'); } } });
  await failing.requestReset('alice'); assert.equal(failing.status().deliveryState, 'delivery-failed');
  assert.equal((await f.store.get('alice')).recoveryData.reset, undefined);
  assert.ok(!JSON.stringify(failing.status()).includes('sensitive'));
});
test('trusted origin refuses paths, HTTP, credentials, and host injection', async t => {
  const f = await fixture(t);
  for (const bad of ['http://streamio.example', 'https://streamio.example/path', 'https://user@streamio.example', 'https://streamio.example/']) assert.throws(() => createRecovery({ ...f.options, origin: bad }));
  assert.equal(createRecovery({ ...f.options, origin: 'http://127.0.0.1:3000', mailer: undefined }).status().enabled, false);
  assert.throws(() => createRecovery({ ...f.options, origin: 'http://127.0.0.1:3000' }));
});
test('verification expiry and resend limits persist; failed delivery revokes only the pending code', async t => {
  const f = await fixture(t);
  await f.recovery.beginVerification('alice', 'revision1', password, 'alice@example.com'); const first = f.token();
  f.tick(15 * 60_000); await assert.rejects(f.recovery.verify('alice', 'revision1', first));
  for (let i = 0; i < 3; i++) await f.recovery.beginVerification('alice', 'revision1', password, 'alice@example.com');
  await assert.rejects(createRecovery({ ...f.options, store: new UserStore(f.store.filename) }).beginVerification('alice', 'revision1', password, 'alice@example.com'), /wait 15 minutes/);
  await f.recovery.verify('alice', 'revision1', f.token());
  f.tick(15 * 60_000);
  const failed = createRecovery({ ...f.options, mailer: { enabled: true, send: async () => { throw Error('private adapter error'); } } });
  await assert.rejects(failed.beginVerification('alice', 'revision1', password, 'new@example.com'), /delivery is unavailable/);
  const data = (await f.store.get('alice')).recoveryData;
  assert.equal(data.verify, undefined); assert.equal(data.verified.email, 'alice@example.com');
});
test('HTTP boundaries: authentication, exact origin, owner status, generic responses and IP throttling', async t => {
  const f = await fixture(t); const app = express(); let attempts = 0;
  app.use((req, _res, next) => { if (req.headers['x-test-auth']) req.auth = { username: req.headers['x-test-auth'], revision: 'revision1' }; next(); });
  mountRecovery(app, { ...f.options, owners: new Set(['owner']), requireAuth: (req, res, next) => req.auth ? next() : res.sendStatus(401), originCheck: (req, res, next) => req.headers.origin === origin ? next() : res.sendStatus(403), allowAttempt: () => ++attempts <= 10, render: (res, status, html) => res.status(status).type('html').send(html), page: (title, body) => title + body, escapeHtml: value => String(value).replaceAll('<', '&lt;') });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, extra = {}) => fetch(base + path, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded', ...extra }, body: new URLSearchParams(body) });
  const accountPage = await fetch(base + '/account/recovery', { headers: { 'x-test-auth': 'alice' } });
  assert.equal(accountPage.headers.get('referrer-policy'), 'same-origin');
  assert.match(await accountPage.text(), /autocomplete="section-recovery current-password"/);
  await f.verify(); await f.recovery.requestReset('alice'); const resetToken = f.token();
  assert.equal((await post('/reset-password', { username: 'alice', token: resetToken, password: replacement, confirm: 'mismatch' })).status, 400);
  assert.ok((await f.store.get('alice')).recoveryData.reset);
  await f.recovery.reset('alice', resetToken, replacement);
  assert.equal((await fetch(base + '/account/recovery')).status, 401);
  assert.equal((await post('/account/recovery/email', {})).status, 401);
  assert.equal((await post('/account/recovery/verify', {})).status, 401);
  assert.equal((await post('/reset-password', {}, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('/forgot-password', {}, { Origin: '' })).status, 403);
  assert.equal((await fetch(base + '/admin/recovery-status.json', { headers: { 'x-test-auth': 'alice' } })).status, 404);
  assert.equal((await fetch(base + '/admin/recovery-status.json', { headers: { 'x-test-auth': 'owner' } })).status, 200);
  const existing = await post('/forgot-password', { username: 'alice' }); const unknown = await post('/forgot-password', { username: 'nonexistent' });
  assert.equal(existing.status, 202); assert.equal(unknown.status, 202); assert.equal(await existing.text(), await unknown.text());
  for (let i = 0; i < 9; i++) await post('/forgot-password', { username: 'nonexistent' });
  assert.equal((await post('/forgot-password', { username: 'alice' })).status, 429);
});

test('verified emails are canonical, unique under the shared lock, and replacements preserve the previous address until proof', async t => {
  const f = await fixture(t);
  await f.store.update('bob', async () => ({ ...await passwordHash(password), revision: 'bob1', profileMarker: 'bob-stable' }));
  await f.recovery.beginVerification('alice', 'revision1', password, ' SHARED@Example.com ');
  const aliceToken = f.token();
  await f.recovery.beginVerification('bob', 'bob1', password, 'shared@example.com');
  const bobToken = f.token();
  const otherStore = new UserStore(f.store.filename);
  const other = createRecovery({ ...f.options, store: otherStore });
  const outcomes = await Promise.allSettled([
    f.recovery.verify('alice', 'revision1', aliceToken), other.verify('bob', 'bob1', bobToken),
  ]);
  assert.equal(outcomes.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(x => x.status === 'rejected' && x.reason.status === 409).length, 1);
  const doc = await f.store.read();
  const name = Object.entries(doc.users).find(([, user]) => user.recoveryData?.verified)?.[0];
  const user = await f.store.get(name);
  assert.equal(user.recoveryData.verified.email, 'shared@example.com');
  await f.recovery.beginVerification(name, user.revision, password, 'replacement@example.com');
  assert.equal((await f.store.get(name)).recoveryData.verified.email, 'shared@example.com');
  await f.recovery.verify(name, user.revision, f.token());
  assert.equal((await f.store.get(name)).recoveryData.verified.email, 'replacement@example.com');
});
