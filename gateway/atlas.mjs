import express from 'express';
import { mountOwnerSecurity } from './owner-security.mjs';
import { mountOwnerAccounts } from './owner-accounts.mjs';
import { mountUserDirectory } from './user-directory.mjs';
import { fileURLToPath } from 'node:url';
import { createTorboxReader } from './integrations/torbox.mjs';
import { appRelease } from './release.mjs';

export function mountAtlas(
  app,
  { requireAuth, owners, integrationsDirectory, readTorbox, readMonitor, store, directoryFile, originCheck, requests, allowAttempt, runBoundedCrypto, readRecoveryStatus, recovery, revokeUser, cinema },
) {
  const reader = readTorbox || createTorboxReader({ directory: integrationsDirectory });
  const canAccess = (username) => owners.has(username);
  app.get('/workspace-access.json', requireAuth, (req, res) =>
    res.json({
      username: req.auth.username,
      accountId: req.auth.accountId,
      avatar: req.auth.avatar,
      atlas: canAccess(req.auth.username),
      release: appRelease,
      ...(cinema ? { catalogPreset: 'cinema' } : {}),
    }),
  );
  app.use('/atlas', requireAuth, (req, res, next) => {
    if (!canAccess(req.auth.username))
      return res.status(403).type('text').send('This setup dashboard is available to its owner.');
    res.set(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
    next();
  });
  mountOwnerSecurity(app, { store, directoryFile, originCheck, allowAttempt, runBoundedCrypto, revokeUser, recovery, owners });
  mountOwnerAccounts(app, { store, requests, directoryFile, originCheck, allowAttempt, runBoundedCrypto, owners, recovery });
  mountUserDirectory(app, { store, filename: directoryFile, originCheck, readRecoveryStatus, owners });
  app.get('/atlas/api/session', (req, res) =>
    res.json({
      username: req.auth.username,
      environment:
        new URL(req.siteOrigin).hostname === '127.0.0.1' ? 'Local development' : 'Hosted workspace',
    }),
  );
  app.get('/atlas/api/torbox', async (req, res) => {
    try {
      res.json(await reader(req.auth.username));
    } catch {
      res.status(503).json({
        connected: false,
        error: 'TorBox could not be reached. Retry shortly or open its dashboard.',
      });
    }
  });
  app.get('/atlas/api/monitor', async (_req, res) => {
    try {
      res.json(await readMonitor());
    } catch {
      res.status(503).json({ error: 'Diagnostics unavailable. Retry shortly.' });
    }
  });
  app.get('/atlas', (req, res, next) =>
    req.path.endsWith('/') ? next() : res.redirect(303, '/atlas/'),
  );
  app.use(
    '/atlas',
    express.static(fileURLToPath(new URL('./atlas/', import.meta.url)), {
      dotfiles: 'deny',
      index: 'index.html',
      redirect: false,
      etag: false,
      lastModified: false,
    }),
  );
  app.use('/atlas', (_req, res) => res.status(404).type('text').send('Not found.'));
  return { canAccess };
}
