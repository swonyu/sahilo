import express from 'express';
import { randomUUID } from 'node:crypto';
import { UserStore } from './store.mjs';

const states = new Set(['scheduled', 'maintenance', 'completed', 'cancelled']);
const fail = (code, status = 400) => Object.assign(new Error(code), { code, status });
const safeText = (value, limit) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit && !/[^\x20-\x7e\x80-\uffff]/.test(value);
export function validDeployment(value) {
  return value && typeof value === 'object' && states.has(value.status) &&
    safeText(value.id, 64) && Number.isSafeInteger(value.revision) && value.revision > 0 &&
    safeText(value.message, 300) && safeText(value.targetVersion, 60) &&
    Number.isSafeInteger(value.scheduledAt) && Number.isSafeInteger(value.updatedAt) &&
    Number.isSafeInteger(value.expiresAt) && value.expiresAt > value.updatedAt;
}
export function nextDeployment(previous, input, now) {
  if (previous && !validDeployment(previous)) throw fail('invalid_saved_state', 503);
  if (!input || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision !== (previous?.revision ?? 0)) throw fail('state_changed', 409);
  const revision = (previous?.revision ?? 0) + 1;
  if (input.action === 'schedule') {
    if (previous && ['scheduled', 'maintenance'].includes(previous.status) && previous.expiresAt > now) throw fail('deployment_already_active', 409);
    if (!safeText(input.message, 300) || !safeText(input.targetVersion, 60) ||
      !Number.isSafeInteger(input.scheduledAt) || input.scheduledAt < now + 60_000 || input.scheduledAt > now + 7 * 86400_000) throw fail('invalid_schedule');
    return { id: randomUUID(), revision, statusSource: 'operator', status: 'scheduled', message: input.message.trim(), targetVersion: input.targetVersion.trim(), scheduledAt: input.scheduledAt, updatedAt: now, expiresAt: input.scheduledAt + 86400_000 };
  }
  if (!previous || previous.expiresAt <= now) throw fail('no_active_deployment', 409);
  const allowed = { maintenance: ['scheduled'], completed: ['maintenance'], cancelled: ['scheduled', 'maintenance'] };
  if (!allowed[input.action]?.includes(previous.status)) throw fail('invalid_transition', 409);
  if (input.action === 'maintenance' && now < previous.scheduledAt) throw fail('warning_period_not_elapsed', 409);
  return { ...previous, revision, status: input.action, updatedAt: now,
    expiresAt: now + (input.action === 'maintenance' ? 86400_000 : 10 * 60_000) };
}

// Status changes never execute a build, restart, or deployment. Completion is an
// explicit operator assertion, only after the actual release has been verified.
export function mountDeploymentWarning(app, { requireAuth, originCheck, owners, filename, now = Date.now }) {
  const store = new UserStore(filename);
  const noStore = (_req, res, next) => { res.set('Cache-Control', 'no-store, private'); next(); };
  const owner = (req, res, next) => owners?.has(req.auth?.username) ? next() : res.status(403).json({ code: 'owner_required' });
  const run = fn => async (req, res) => {
    try { await fn(req, res); }
    catch (error) { res.status(error.status || 503).json({ code: error.code && error.status ? error.code : 'status_unavailable' }); }
  };
  const read = async () => {
    const value = await store.get('current');
    if (value && !validDeployment(value)) throw fail('invalid_saved_state', 503);
    return value;
  };
  app.get('/deployment-status.json', noStore, requireAuth, run(async (_req, res) => {
    const deployment = await read();
    const serverTime = now();
    res.json({ serverTime, deployment: deployment && deployment.expiresAt > serverTime ? deployment : null });
  }));
  app.get('/atlas/deployment.json', noStore, requireAuth, owner, run(async (_req, res) => {
    const deployment = await read();
    res.json({ serverTime: now(), revision: deployment?.revision ?? 0, deployment,
      delivery: 'Active updated web clients poll every 15 seconds. No all-user delivery guarantee.' });
  }));
  app.post('/atlas/deployment', noStore, requireAuth, owner, originCheck,
    express.json({ limit: '2kb', strict: true }), run(async (req, res) => {
      const deployment = await store.update('current', previous => nextDeployment(previous, req.body, now()));
      res.json({ serverTime: now(), deployment });
    }));
}
