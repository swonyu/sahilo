import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { nextDeployment, mountDeploymentWarning } from './deployment-warning.mjs';
const require = createRequire(import.meta.url);
const { parseSnapshot, countdown } = require('../frontend/src/App/DeploymentWarning/policy.js');
const time = 1800000000000;
const schedule = { action: 'schedule', expectedRevision: 0, scheduledAt: time + 120000, message: 'Brief interruption expected.', targetVersion: '1.5.0' };

test('schedule, explicit maintenance, completion and cancellation; no automatic completion', () => {
  const d = nextDeployment(null, schedule, time);
  assert.equal(d.status, 'scheduled');
  assert.throws(() => nextDeployment(d, { action: 'maintenance', expectedRevision: 1 }, time), /warning_period/);
  assert.throws(() => nextDeployment(d, { action: 'completed', expectedRevision: 1 }, time + 120000), /invalid_transition/);
  const m = nextDeployment(d, { action: 'maintenance', expectedRevision: 1 }, time + 120000);
  const c = nextDeployment(m, { action: 'completed', expectedRevision: 2 }, time + 125000);
  assert.equal(c.status, 'completed');
  assert.equal(c.revision, 3);
  assert.equal(c.expiresAt, time + 725000);
  assert.equal(nextDeployment(d, { action: 'cancelled', expectedRevision: 1 }, time).status, 'cancelled');
});
test('invalid input, duplicate schedules, stale writes and expired transitions fail closed', () => {
  assert.throws(() => nextDeployment(null, { ...schedule, scheduledAt: time }, time), /invalid_schedule/);
  assert.throws(() => nextDeployment(null, { ...schedule, message: '\n' }, time), /invalid_schedule/);
  const d = nextDeployment(null, schedule, time);
  assert.throws(() => nextDeployment(d, { ...schedule, expectedRevision: 1 }, time), /already_active/);
  assert.throws(() => nextDeployment(d, { action: 'cancelled', expectedRevision: 0 }, time), /state_changed/);
  assert.throws(() => nextDeployment(d, { action: 'cancelled', expectedRevision: 1 }, d.expiresAt), /no_active/);
  assert.throws(() => nextDeployment({ garbage: true }, schedule, time), /invalid_saved/);
});
test('client countdown clamps zero and never invents maintenance/completion', () => {
  assert.equal(countdown(time + 61000, time), '1:01');
  assert.equal(countdown(time, time + 1000), '0:00');
  const d = nextDeployment(null, schedule, time);
  assert.equal(parseSnapshot({ serverTime: d.scheduledAt + 1000, deployment: d }).status, 'scheduled');
  assert.equal(parseSnapshot({ serverTime: d.expiresAt, deployment: d }), null);
  assert.throws(() => parseSnapshot({ serverTime: time, deployment: {} }));
});
test('routes enforce sign-in, owner, origin, persistence, CAS and no cache', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'deployment-warning-'));
  const filename = join(dir, 'status.json');
  let now = time;
  const app = express();
  app.use((req, _res, next) => { if (req.headers['x-test-user']) req.auth = { username: req.headers['x-test-user'] }; next(); });
  const requireAuth = (req, res, next) => req.auth ? next() : res.status(401).end();
  const originCheck = (req, res, next) => req.headers.origin === 'https://streamio.test' ? next() : res.status(403).end();
  mountDeploymentWarning(app, { requireAuth, originCheck, owners: new Set(['owner']), filename, now: () => now });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = (path, user, body, origin = 'https://streamio.test') => fetch(base + path, { method: body ? 'POST' : 'GET', headers: { ...(user ? { 'x-test-user': user } : {}), 'content-type': 'application/json', origin }, ...(body ? { body: JSON.stringify(body) } : {}) });
  try {
    assert.equal((await call('/deployment-status.json')).status, 401);
    assert.equal((await call('/atlas/deployment.json', 'viewer')).status, 403);
    assert.equal((await call('/atlas/deployment', 'viewer', schedule)).status, 403);
    assert.equal((await call('/atlas/deployment', 'owner', schedule, 'https://evil.test')).status, 403);
    const initial = await call('/deployment-status.json', 'viewer');
    assert.match(initial.headers.get('cache-control'), /no-store/);
    assert.equal((await initial.json()).deployment, null);
    assert.equal((await call('/atlas/deployment', 'owner', schedule)).status, 200);
    assert.equal((await call('/atlas/deployment', 'owner', schedule)).status, 409);
    const seen = await (await call('/deployment-status.json', 'viewer')).json();
    assert.equal(seen.deployment.status, 'scheduled');
    assert.equal(JSON.parse(await readFile(filename, 'utf8')).users.current.id, seen.deployment.id);
    now += 120000;
    assert.equal((await (await call('/deployment-status.json', 'viewer')).json()).deployment.status, 'scheduled');
    assert.equal((await call('/atlas/deployment', 'owner', { action: 'maintenance', expectedRevision: 1 })).status, 200);
    assert.equal((await call('/atlas/deployment', 'owner', { action: 'completed', expectedRevision: 2 })).status, 200);
    now += 600001;
    assert.equal((await (await call('/deployment-status.json', 'viewer')).json()).deployment, null);
    assert.equal((await (await call('/atlas/deployment.json', 'owner')).json()).revision, 3);
  } finally { await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true }); }
});
