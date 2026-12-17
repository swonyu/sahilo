import express from 'express';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { appRelease } from './release.mjs';
import { validCatalogAvatar, avatarFromFilename } from './avatar-catalog.mjs';
import { readAvatarAvailability, avatarAvailable, unavailableAvatar } from './avatar-availability.mjs';
import { mountAvatarGallery } from './avatar-gallery.mjs';
import { verifiedEmail } from './email-identity.mjs';

export const defaultAvatar = (username) =>
  `classic-${parseInt(createHash('sha256').update(username).digest('hex').slice(0, 4), 16) % 16}`;
export const validAvatar = validCatalogAvatar;
// Expose only readiness, never the address, SMTP setup details, or session credential.
export function recoveryNoticeStatus(account, auth, status) {
  const service = status?.enabled === false || status?.deliveryState === 'disabled' ? 'disabled' :
    status?.deliveryState === 'delivery-failed' ? 'unavailable' : status?.enabled === true ? 'configured' : 'unknown';
  const pending = account.recoveryData?.verify;
  return {
    verified: Boolean(verifiedEmail(account)),
    pendingVerification: Boolean(account.profileMarker && pending?.identity === account.profileMarker && pending?.revision === account.revision && pending?.expires > Date.now()),
    service,
    // Domain-separated hash is a UI dismissal scope, not a credential accepted by any endpoint.
    noticeKey: createHash('sha256').update(JSON.stringify(['recovery-notice-v1', auth.username, account.profileMarker || account.revision, auth.key])).digest('hex'),
  };
}

export function mountAccountProfile(app, { requireAuth, originCheck, store, owners, readRecoveryStatus = () => null }) {
  mountAvatarGallery(app, { requireAuth, originCheck, store });
  app.get('/account/profile.json', requireAuth, async (req, res) => {
    const account = await store.get(req.auth.username);
    if (!account || account.revision !== req.auth.revision) return res.status(401).json({ message: 'Sign in again.' });
    let recoveryStatus;
    try { recoveryStatus = readRecoveryStatus(); } catch { recoveryStatus = null; }
    res.set('Cache-Control', 'no-store');
    res.json({
      recovery: recoveryNoticeStatus(account, req.auth, recoveryStatus),
      username: req.auth.username,
      accountId: req.auth.accountId,
      owner: owners.has(req.auth.username),
      release: appRelease,
      avatar: validAvatar(account.avatar) ? account.avatar : defaultAvatar(req.auth.username),
      communitySharing: account.communitySharing === true,
    });
  });
  app.post('/account/community-sharing', requireAuth, originCheck, express.json({ limit: '1kb' }), async (req, res) => {
    if (req.headers['x-streamio-account'] !== req.auth.accountId)
      return res.status(409).json({ message: 'Your account changed. Reload to continue.' });
    if (typeof req.body?.enabled !== 'boolean')
      return res.status(400).json({ message: 'Choose whether to contribute to community picks.' });
    await store.update(req.auth.username, (current) => {
      if (!current || current.revision !== req.auth.revision)
        throw Object.assign(Error('Your account changed. Sign in again.'), { status: 409 });
      return { ...current, communitySharing: req.body.enabled };
    });
    res.json({ accountId: req.auth.accountId, communitySharing: req.body.enabled });
  });
  app.post(
    '/account/avatar',
    requireAuth,
    originCheck,
    express.json({ limit: '1kb' }),
    async (req, res) => {
      if (!avatarAvailable(req.body?.avatar, readAvatarAvailability(store.filename)))
        return res.status(400).json({ message: 'Choose one of the available pictures.' });
      try {
        await store.update(req.auth.username, (current) => {
          if (!current || current.revision !== req.auth.revision) throw Object.assign(Error('Account changed'), { status: 409 });
          if (!avatarAvailable(req.body.avatar, readAvatarAvailability(store.filename)))
            throw Object.assign(Error('Picture unavailable'), { status: 400 });
          return { ...current, avatar: req.body.avatar };
        });
      } catch (error) {
        if (error.status === 409) return res.status(409).json({ message: 'Your account changed. Sign in again.' });
        if (error.status === 400) return res.status(400).json({ message: 'Choose one of the available pictures.' });
        return res.status(503).json({ message: 'Could not save the picture. Try again later.' });
      }
      res.json({ avatar: req.body.avatar, message: 'Profile picture saved.' });
    },
  );
  // Legacy asset URLs must obey the same withdrawals as the account image route.
  app.get('/account-assets/portraits/:filename', requireAuth, (req, res) => {
    const item = avatarFromFilename(req.params.filename);
    if (!item) return res.status(404).end();
    if (!avatarAvailable(item.id, readAvatarAvailability(store.filename))) return unavailableAvatar(res);
    res.set('Cache-Control', 'no-store');
    return res.sendFile('portraits/' + req.params.filename, {
      root: fileURLToPath(new URL('./account-assets/', import.meta.url)), dotfiles: 'deny',
    }, error => {
      if (error && !res.headersSent) res.status(error.status || 500).end();
    });
  });
  app.use(
    '/account-assets',
    requireAuth,
    (req, res, next) => {
      // Do not let alternate path spellings bypass the checked portrait route.
      if (!['/avatar-picker.js', '/avatar-picker.css', '/avatars-classic.png', '/avatars-anime.png'].includes(req.path)) return res.status(404).end();
      next();
    },
    express.static(fileURLToPath(new URL('./account-assets/', import.meta.url)), {
      dotfiles: 'deny',
      index: false,
      redirect: false,
      maxAge: '1d',
    }),
  );
}
