import express from 'express';
import { randomUUID } from 'node:crypto';

// Accept up to two configured stable account IDs. Empty or malformed
// configuration enables nobody; display names and administrator roles are irrelevant.
export function createLoginCelebration({ store, sessions, accountIds = [], now = Date.now }) {
  const eligibleIds = new Set(Array.isArray(accountIds) && accountIds.length <= 2 &&
    accountIds.every(id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)) ? accountIds : []);
  const pending = new Map();
  const live = auth => {
    const session = sessions.get(auth.key);
    return session && session.username === auth.username && session.revision === auth.revision && session.expires > now();
  };
  const eligible = (auth, user) => Boolean(user?.profileMarker && eligibleIds.has(auth.accountId));
  const prune = () => {
    for (const [key, entry] of pending) if (entry.expires <= now() || !sessions.has(key)) pending.delete(key);
  };
  const recordEntry = (auth, user) => {
    prune(); pending.delete(auth.key);
    if (live(auth) && eligible(auth, user) && user.loginCelebration !== false && pending.size < 5000) {
      const eventId = randomUUID();
      pending.set(auth.key, { accountId: auth.accountId, eventId, expires: now() + 60000 });
      return eventId;
    }
    return null;
  };
  const fail = (message, status) => Object.assign(Error(message), { status });
  const currentUser = async auth => {
    const user = await store.get(auth.username);
    if (!user || user.revision !== auth.revision || !live(auth)) throw fail('Sign in again.', 401);
    return user;
  };
  const state = (auth, user) => ({ accountId: auth.accountId, eligible: eligible(auth, user),
    enabled: eligible(auth, user) && user.loginCelebration !== false });
  const mount = (app, { requireAuth, originCheck }) => {
    const run = fn => async (req, res) => {
      res.set('Cache-Control', 'no-store');
      try { await fn(req, res); }
      catch (error) { res.status(error.status || 503).json({ message: error.status ? error.message : 'Celebration preferences are unavailable. Try again.' }); }
    };
    const sameAccount = (req, res, next) => req.headers['x-streamio-account'] === req.auth.accountId
      ? next() : res.status(409).json({ message: 'Your account changed. Reload to continue.' });
    const parse = express.json({ limit: '512b' });
    app.get('/account/login-celebration', requireAuth, run(async (req, res) => res.json(state(req.auth, await currentUser(req.auth)))));
    app.post('/account/login-celebration', requireAuth, originCheck, sameAccount, parse, run(async (req, res) => {
      const user = await currentUser(req.auth);
      if (!eligible(req.auth, user)) throw fail('Login celebration is unavailable for this account.', 403);
      if (typeof req.body?.enabled !== 'boolean') throw fail('Choose whether to show the login celebration.', 400);
      const enabled = req.body.enabled;
      await store.update(req.auth.username, current => {
        if (!current || current.revision !== req.auth.revision || current.profileMarker !== user.profileMarker || !live(req.auth))
          throw fail('Your account changed. Reload to continue.', 409);
        return { ...current, loginCelebration: enabled };
      });
      if (!enabled) for (const [key, entry] of pending) if (entry.accountId === req.auth.accountId) pending.delete(key);
      res.json({ accountId: req.auth.accountId, eligible: true, enabled });
    }));
    app.post('/account/login-celebration/claim', requireAuth, originCheck, sameAccount, parse, run(async (req, res) => {
      if (typeof req.body?.display !== 'boolean') throw fail('Invalid celebration request.', 400);
      // Bind the atomic claim to the intentional entry's navigation, not merely
      // the shared session cookie. An older tab must not consume a newer entry.
      prune(); const candidate = pending.get(req.auth.key);
      const entry = candidate && candidate.eventId === req.body.entryId && candidate.accountId === req.auth.accountId ? candidate : null;
      if (entry) pending.delete(req.auth.key);
      const user = await currentUser(req.auth);
      res.json({ accountId: req.auth.accountId, eventId: req.body.display && entry?.accountId === req.auth.accountId &&
        eligible(req.auth, user) && user.loginCelebration !== false ? entry.eventId : null });
    }));
  };
  return { recordEntry, mount, clear: () => pending.clear() };
}
