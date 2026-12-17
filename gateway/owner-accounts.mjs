import express from 'express';
import { randomBytes, createHash } from 'node:crypto';
import { UserStore, validUsername, validPassword, passwordHash, passwordMatches } from './store.mjs';
import { validAvatar, defaultAvatar } from './account-profile.mjs';
import { normalizeEmail, assertEmailAvailable } from './email-identity.mjs';
import { avatarImageMarkup, avatarPickerMarkup, avatarAssetTags } from './avatar-gallery.mjs';
import { readAvatarAvailability, avatarAvailable } from './avatar-availability.mjs';

const escape = value => String(value ?? '').replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const accountIdentity = account => createHash('sha256').update(account.profileMarker || account.revision).digest('hex');
const text = value => typeof value === 'string' ? value : '';
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

export function avatarMarkup(value, username = '') {
  const avatar = validAvatar(value) ? value : defaultAvatar(username);
  return avatarImageMarkup(avatar);
}

export function pictures(selected) {
  return avatarPickerMarkup(selected);
}

export const accountDocument = (title, body, { narrow = false, heading = '' } = {}) =>
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<meta name="color-scheme" content="dark"><title>' + escape(title) + ' · Sahilo</title><link rel="stylesheet" href="/atlas/styles.css">' + avatarAssetTags + '</head>' +
  '<body><a class="skip" href="#main">Skip to content</a><main id="main" class="directory-page' + (narrow ? ' security-page' : '') + '">' +
  '<div class="admin-toolbar"><a class="brand" href="/">Sahilo</a><nav class="account-nav" aria-label="Account navigation">' +
  '<a href="/atlas/users">Users</a><a href="/atlas/">Atlas</a></nav></div>' +
  '<header class="admin-header">' + (heading || '<h1>' + escape(title) + '</h1>') + '</header>' + body + '</main></body></html>';

function createForm(values = {}, message = '', ownerUsername = '') {
  const username = text(values.username).slice(0, 40);
  const email = text(values.email).slice(0, 254);
  const avatar = validAvatar(values.avatar) ? values.avatar : 'classic-0';
  return accountDocument('Create account',
    (message ? '<p id="create-error" class="notice error" role="alert">' + escape(message) + '</p>' : '') +
    '<form method="post" action="/atlas/users/new" class="account-create form-panel"' + (message ? ' aria-describedby="create-error"' : '') + '>' +
    '<fieldset class="account-create"><legend>Confirm your admin account</legend><label for="create-owner-username">Admin username<input id="create-owner-username" autocomplete="section-owner username" value="' + escape(ownerUsername) + '" readonly></label>' +
    '<label for="create-owner-password">Your current admin password<input id="create-owner-password" name="ownerPassword" type="password" autocomplete="section-owner current-password" required maxlength="256"' + (message ? ' aria-describedby="create-error"' : '') + '></label></fieldset>' +
    '<fieldset class="account-create"><legend>New viewer account</legend>' +
    '<label for="create-username">Username<input id="create-username" name="username" required minlength="3" maxlength="40" autocomplete="section-target username"' + (message ? ' aria-describedby="create-error"' : '') + ' autocapitalize="none" spellcheck="false" value="' + escape(username) + '"></label>' +
    '<label for="create-email">Email <span class="optional">optional</span><input id="create-email" name="email" type="email" maxlength="254" autocomplete="section-target email"' + (message ? ' aria-describedby="create-error"' : '') + ' autocapitalize="none" spellcheck="false" value="' + escape(email) + '"></label>' +
    '<div class="form-grid"><label for="create-password">Password<input id="create-password" name="password" type="password" required minlength="14" maxlength="256" autocomplete="section-target new-password"' + (message ? ' aria-describedby="create-error"' : '') + '></label>' +
    '<label for="create-confirm">Confirm password<input id="create-confirm" name="confirm" type="password" required minlength="14" maxlength="256" autocomplete="section-target new-password"' + (message ? ' aria-describedby="create-error"' : '') + '></label></div>' +
    '</fieldset>' +
    '<div class="form-actions"><button class="button primary" type="submit">Create account</button><a class="button secondary" href="/atlas/users">Cancel</a></div>' +
    '<details class="avatar-options"><summary>Choose profile picture</summary>' + pictures(avatar) + '</details></form>', { narrow: true });
}

export function mountOwnerAccounts(app, { store, requests, directoryFile, originCheck, allowAttempt, runBoundedCrypto, owners: optionsOwners, recovery }) {
  const directory = new UserStore(directoryFile);
  const stillAuthorized = async req => {
    const owner = await store.get(req.auth.username);
    if (!owner || owner.revision !== req.auth.revision) throw fail('Sign in again to continue.', 401);
    return owner;
  };
  app.get('/atlas/users/new', (req, res) => res.type('html').send(createForm({}, '', req.auth.username)));
  app.post('/atlas/users/new', originCheck, express.urlencoded({ extended: false, limit: '4kb', parameterLimit: 7 }), async (req, res) => {
    const values = req.body || {};
    try {
      if (!allowAttempt(req, 'owner-create', 10)) {
        res.set('Retry-After', '900');
        throw fail('Too many attempts. Try again in 15 minutes.', 429);
      }
      const owner = await stillAuthorized(req);
      if (!await runBoundedCrypto(() => passwordMatches(values.ownerPassword, owner)))
        throw fail('Your admin password is incorrect.', 401);
      const username = text(values.username).trim().toLowerCase();
      const { password, confirm } = values;
      const avatar = values.avatar === undefined ? 'classic-0' : values.avatar;
      let email;
      try { email = normalizeEmail(values.email ?? ''); } catch (error) { throw fail(error.message); }
      if (!validUsername(username)) throw fail('Use 3–40 lowercase letters, numbers, dots, dashes or underscores; start with a letter or number.');
      if (!validPassword(password)) throw fail('Use a password with 14–256 characters.');
      if (password !== confirm) throw fail('The passwords do not match.');
      if (!avatarAvailable(avatar, readAvatarAvailability(store.filename))) throw fail('Choose an available profile picture.');
      if (optionsOwners.has(username)) throw fail('This username is reserved.');
      if (await store.get(username) || await requests.get(username)) throw fail('This username is already taken.', 409);
      if (email) assertEmailAvailable((await store.read()).users, username, email);
      const encoded = await runBoundedCrypto(() => passwordHash(password));
      const created = await store.update(username, async (previous, doc) => {
        await stillAuthorized(req);
        if (!avatarAvailable(avatar, readAvatarAvailability(store.filename))) throw fail('Choose an available profile picture.');
        if (previous || await requests.get(username)) throw fail('This username is already taken.', 409);
        if (email) assertEmailAvailable(doc.users, username, email);
        return { ...encoded, avatar, profileMarker: randomBytes(32).toString('base64url'),
          revision: randomBytes(16).toString('hex'), updatedAt: new Date().toISOString() };
      });
      const destination = '/atlas/users/security?u=' + encodeURIComponent(username) + '&created=1';
      if (email) {
        try {
          await directory.update(username, async () => {
            await stillAuthorized(req);
            const current = await store.get(username);
            if (!current || accountIdentity(current) !== accountIdentity(created)) throw fail('This account changed. Reload to continue.', 409);
            return { account: accountIdentity(created), email };
          });
          await recovery.beginOwnerVerification(username, accountIdentity(created), created.revision, email,
            () => stillAuthorized(req), req.auth.username);
          return res.redirect(303, destination + '&sent=1');
        } catch {
          return res.redirect(303, destination + '&email=failed');
        }
      }
      return res.redirect(303, destination);
    } catch (error) {
      return res.status(error.status || 503).type('html').send(createForm(values,
        error.status ? error.message : 'Account creation is unavailable. Try again.', req.auth.username));
    }
  });
  app.get('/atlas/users/avatar', async (req, res) => {
    const username = text(req.query.u);
    const user = await store.get(username);
    if (!user) return res.status(404).type('html').send(accountDocument('Account not found', '<a href="/atlas/users">Back to users</a>', { narrow: true }));
    res.type('html').send(accountDocument('Profile picture',
      '<form class="avatar-library-form" method="post" action="/atlas/users/avatar"><input type="hidden" name="username" value="' + escape(username) +
      '"><input type="hidden" name="account" value="' + accountIdentity(user) +
      '"><input type="hidden" name="previous" value="' + escape(user.avatar || '') + '">' +
      '<div class="form-actions avatar-sticky-actions"><button class="button primary" type="submit">Save picture</button><a class="button secondary" href="/atlas/users/security?u=' + encodeURIComponent(username) + '">Cancel</a></div>' +
      pictures(validAvatar(user.avatar) ? user.avatar : defaultAvatar(username)) + '</form>'));
  });
  app.post('/atlas/users/avatar', originCheck, express.urlencoded({ extended: false, limit: '1kb', parameterLimit: 5 }), async (req, res) => {
    const { username, account, avatar, previous } = req.body || {};
    try {
      if (!validUsername(username) || !avatarAvailable(avatar, readAvatarAvailability(store.filename)) || typeof account !== 'string' || typeof previous !== 'string')
        throw fail('Choose a valid account and profile picture.');
      await store.update(username, async current => {
        await stillAuthorized(req);
        if (!current || accountIdentity(current) !== account || (current.avatar || '') !== previous)
          throw fail('This account or picture changed. Reload before saving.', 409);
        if (!avatarAvailable(avatar, readAvatarAvailability(store.filename))) throw fail('Choose an available profile picture.');
        return { ...current, avatar };
      });
      res.redirect(303, '/atlas/users/security?u=' + encodeURIComponent(username) + '&picture=1');
    } catch (error) {
      return res.status(error.status || 503).type('html').send(accountDocument('Picture not saved',
        '<p id="create-error" class="notice error" role="alert">' + escape(error.status ? error.message : 'Try again shortly.') + '</p>' +
        '<a href="/atlas/users/avatar?u=' + encodeURIComponent(text(username)) + '">Choose picture</a>', { narrow: true }));
    }
  });
}
