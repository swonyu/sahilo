import express from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { UserStore, validUsername, validPassword, passwordHash, passwordMatches } from './store.mjs';
import { normalizeEmail, verifiedEmail, assertEmailAvailable } from './email-identity.mjs';
import { accountDocument, avatarMarkup } from './owner-accounts.mjs';

const escape = value => String(value ?? '').replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const securityIdentity = user => createHash('sha256').update(user.profileMarker || user.revision).digest('hex');
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const text = value => typeof value === 'string' ? value : '';

export function mountOwnerSecurity(app, { store, directoryFile, originCheck, allowAttempt, runBoundedCrypto, revokeUser, recovery, owners }) {
  const directory = new UserStore(directoryFile);
  const parse = express.urlencoded({ extended: false, limit: '4kb', parameterLimit: 8 });
  const page = async (req, { message = '', error = false, emailValue, passwordOpen = false, deleteOpen = false } = {}) => {
    const username = text(req.query.u || req.body?.username);
    const user = await store.get(username);
    if (!user) throw fail('Account not found.', 404);
    const contact = await directory.get(username);
    const currentContact = contact?.account === securityIdentity(user) ? contact : null;
    const active = verifiedEmail(user);
    const pending = user.recoveryData?.verify;
    const pendingEmail = pending?.identity === user.profileMarker && pending.revision === user.revision && pending.expires > Date.now() ? pending.email : '';
    const contactIsNew = currentContact?.updatedAt && (!user.recoveryData?.verified?.verifiedAt || currentContact.updatedAt > user.recoveryData.verified.verifiedAt);
    const email = emailValue === undefined ? pendingEmail || (contactIsNew ? currentContact.email : '') || active || currentContact?.email || '' : emailValue;
    const fields = '<input type="hidden" autocomplete="section-target username" name="username" value="' + escape(username) + '">' +
      '<input type="hidden" name="account" value="' + securityIdentity(user) + '">' +
      '<input type="hidden" name="revision" value="' + escape(user.revision) + '">';
    // The read-only companion intentionally has no name: it is not submitted or trusted.
    const ownerPassword = section => '<fieldset class="account-create"><legend>Confirm your admin account</legend><label for="' + section + '-owner-username">Admin username<input id="' + section + '-owner-username" autocomplete="section-' + section + '-owner username" value="' + escape(req.auth.username) + '" readonly></label>' +
      '<label for="' + section + '-owner-password">Your current admin password<input id="' + section + '-owner-password" name="ownerPassword" type="password" autocomplete="section-' + section + '-owner current-password" required maxlength="256"' + (error ? ' aria-describedby="manage-notice"' : '') + '></label></fieldset>';
    const mailEnabled = recovery.status().enabled;
    let notice = message;
    let noticeError = error;
    if (!notice) {
      if (req.query.email === 'failed') {
        notice = mailEnabled ? 'Account created. Email not sent. Try again below.' : 'Account created. Email sending is unavailable.';
        noticeError = mailEnabled;
      }
      else if (req.query.sent === '1') notice = req.query.created === '1' ? 'Account created. Verification email sent.' : 'Email saved. Verification email sent.';
      else if (req.query.created === '1') notice = 'Account created.';
      else if (req.query.password === '1') notice = 'Password saved. Devices signed out.';
      else if (req.query.picture === '1') notice = 'Picture saved.';
      else if (req.query.legacy === '1') notice = 'Confirm your password to save this email.';
    }
    const status = active ? '<span class="status-badge verified">Verified</span> <span>' + escape(active) + '</span>' :
      '<span class="status-badge ' + (pendingEmail ? 'pending' : 'missing') + '">' + (pendingEmail ? 'Verification pending' : 'Not verified') + '</span>';
    const pendingLine = pendingEmail ? '<p class="field-hint">Pending: ' + escape(pendingEmail) + ' · <a href="/verify-recovery-email">Enter code</a></p>' : '';
    return accountDocument('Manage ' + username,
      (notice ? '<p id="manage-notice" class="notice ' + (noticeError ? 'error' : 'success') + '" role="' + (noticeError ? 'alert' : 'status') + '">' + escape(notice) + '</p>' : '') +
      '<section class="form-panel"><h2>Email</h2><p class="account-meta">' + status + '</p>' + pendingLine +
      (!mailEnabled ? '<p class="notice warning" role="status">Email sending is unavailable.</p>' : '') +
      '<form class="account-create" method="post" action="/atlas/users/recovery">' + fields + ownerPassword('email') +
      '<label for="manage-email">Email<input id="manage-email" name="email" type="email" required maxlength="254" autocomplete="section-target email"' + (error ? ' aria-describedby="manage-notice"' : '') + ' autocapitalize="none" spellcheck="false" value="' + escape(email) + '"></label>' +
      '<div class="form-actions"><button class="button primary" type="submit"' + (!mailEnabled ? ' disabled' : '') + '>Save &amp; verify email</button></div></form></section>' +
      '<details class="form-panel"' + (passwordOpen ? ' open' : '') + '><summary>Password</summary>' +
      '<form class="account-create" method="post" action="/atlas/users/password">' + fields + ownerPassword('password') +
      '<div class="form-grid"><label for="manage-password">New password<input id="manage-password" name="password" type="password" autocomplete="section-target new-password" required minlength="14" maxlength="256" aria-describedby="password-hint' + (error ? ' manage-notice' : '') + '"></label>' +
      '<label for="manage-confirm">Confirm password<input id="manage-confirm" aria-describedby="password-hint' + (error ? ' manage-notice' : '') + '" name="confirm" type="password" autocomplete="section-target new-password" required minlength="14" maxlength="256"></label></div>' +
      '<p class="field-hint" id="password-hint">Signs out this user’s devices.</p>' +
      '<div class="form-actions"><button class="button primary" type="submit">Save password</button></div></form></details>' +
      '<details class="form-panel danger-panel"' + (deleteOpen ? ' open' : '') + '><summary>Delete user</summary>' +
      (username === req.auth.username ? '<p class="field-hint">You cannot delete your own admin account.</p>' :
        '<p id="delete-warning" class="notice warning">This removes sign-in and recovery access and signs out this user’s devices. Existing saved content is retained. This cannot be undone here.</p>' +
        '<form class="account-create" method="post" action="/atlas/users/delete">' + fields + ownerPassword('delete') +
        '<label for="delete-confirm">Type ' + escape(username) + ' to confirm<input id="delete-confirm" name="confirmUsername" required maxlength="40" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="delete-warning' + (error ? ' manage-notice' : '') + '"></label>' +
        '<div class="form-actions"><button class="button danger" type="submit">Delete user</button></div></form>') + '</details>' +
      '<div class="account-actions"><a class="button secondary" href="/atlas/users/avatar?u=' + encodeURIComponent(username) + '">Change picture</a><a href="/atlas/users">Back to users</a></div>',
      { narrow: true, heading: '<div class="account-identity">' + avatarMarkup(user.avatar, username) + '<div><h1>' + escape(username) + '</h1><span class="account-meta">' + (owners?.has(username) ? 'Admin' : 'Viewer') + '</span></div></div>' });
  };
  const run = (fn, options = {}) => async (req, res) => {
    try { await fn(req, res); }
    catch (error) {
      const status = error.status || 503;
      if (status === 429) res.set('Retry-After', '900');
      const message = error.status ? error.message : 'Could not save. Try again shortly.';
      try {
        res.status(status).type('html').send(await page(req, {
          message, error: true, passwordOpen: options.passwordOpen, deleteOpen: options.deleteOpen,
          ...(options.email ? { emailValue: text(req.body?.email).slice(0, 254) } : {}),
        }));
      } catch {
        res.status(status).type('html').send(accountDocument('Account update',
          '<p class="notice error" role="alert">' + escape(message) + '</p><a href="/atlas/users">Back to users</a>', { narrow: true }));
      }
    }
  };
  const stillAuthorized = async req => {
    if (!owners?.has(req.auth?.username)) throw fail('Admin access required.', 403);
    const owner = await store.get(req.auth.username);
    if (!owner || owner.revision !== req.auth.revision) throw fail('Sign in again to continue.', 401);
    return owner;
  };
  const reauthenticate = async req => {
    if (!allowAttempt(req, 'owner-security', 10)) throw fail('Too many attempts. Try again in 15 minutes.', 429);
    const owner = await stillAuthorized(req);
    if (!await runBoundedCrypto(() => passwordMatches(req.body?.ownerPassword, owner)))
      throw fail('Your admin password is incorrect.', 401);
  };
  const target = body => {
    if (!validUsername(body?.username) || typeof body.account !== 'string' || typeof body.revision !== 'string')
      throw fail('Choose a valid account.');
  };
  app.get('/atlas/users/security', run(async (req, res) => res.type('html').send(await page(req))));
  app.post('/atlas/users/password', originCheck, parse, run(async (req, res) => {
    await reauthenticate(req); target(req.body);
    const { username, account, revision, password, confirm } = req.body;
    if (!validPassword(password) || password !== confirm) throw fail('Use matching passwords with 14–256 characters.');
    const encoded = await runBoundedCrypto(() => passwordHash(password));
    await store.update(username, async user => {
      await stillAuthorized(req);
      if (!user || securityIdentity(user) !== account || user.revision !== revision)
        throw fail('This account changed. Reload before saving.', 409);
      const data = { ...user.recoveryData }; delete data.reset; delete data.verify;
      return { ...user, ...encoded, recoveryData: data, revision: randomBytes(16).toString('hex'),
        updatedAt: new Date().toISOString(), lastOwnerPasswordChange: { by: req.auth.username, at: new Date().toISOString() } };
    });
    revokeUser(username);
    res.redirect(303, username === req.auth.username ? '/login' : '/atlas/users/security?u=' + encodeURIComponent(username) + '&password=1');
  }, { passwordOpen: true }));
  app.post('/atlas/users/delete', originCheck, parse, run(async (req, res) => {
    await reauthenticate(req); target(req.body);
    const { username, account, revision, confirmUsername } = req.body;
    if (confirmUsername !== username) throw fail('Type the account username exactly to confirm deletion.');
    await store.update(username, (user, doc) => {
      // Recheck both actor and target under the same account-store lock. Concurrent
      // admin removals cannot authorize one another from an earlier snapshot.
      const actor = doc.users[req.auth.username];
      if (!owners.has(req.auth.username) || !actor || actor.revision !== req.auth.revision)
        throw fail('Sign in again to continue.', 401);
      if (username === req.auth.username) throw fail('You cannot delete your own admin account.');
      if (!user || securityIdentity(user) !== account || user.revision !== revision)
        throw fail('This account changed. Reload before deleting.', 409);
      if (owners.has(username) && Object.keys(doc.users).filter(name => owners.has(name)).length <= 1)
        throw fail('The last admin account cannot be deleted.');
      return null;
    });
    revokeUser(username);
    // Never clear a newly created identity's directory entry after a concurrent recreation.
    let contactRemoved = true;
    try { await directory.update(username, contact => contact?.account === account ? null : contact); }
    catch { contactRemoved = false; console.warn(JSON.stringify({ timestamp: new Date().toISOString(), event: 'account_delete_directory_cleanup_failed', targetAccountId: account })); }
    console.info(JSON.stringify({ timestamp: new Date().toISOString(), event: 'account_deleted', actorAccountId: req.auth.accountId, targetAccountId: account }));
    res.type('html').send(accountDocument('User deleted', '<p class="notice success" role="status">The user account was deleted. Sign-in and recovery access are revoked. Existing saved content is retained.</p>' +
      (!contactRemoved ? '<p class="notice warning">An old contact entry could not be cleared. It cannot restore sign-in or recovery access.</p>' : '') +
      '<a class="button secondary" href="/atlas/users">Back to users</a>', { narrow: true }));
  }, { deleteOpen: true }));
  app.post('/atlas/users/recovery', originCheck, parse, run(async (req, res) => {
    await reauthenticate(req); target(req.body);
    let email;
    try { email = normalizeEmail(req.body.email); } catch (error) { throw fail(error.message); }
    if (!email) throw fail('Enter an email address.');
    const { username, account, revision } = req.body;
    await directory.update(username, async () => {
      await stillAuthorized(req);
      const doc = await store.read();
      const user = doc.users[username];
      if (!user || securityIdentity(user) !== account || user.revision !== revision)
        throw fail('This account changed. Reload before saving.', 409);
      assertEmailAvailable(doc.users, username, email);
      return { account, email, updatedAt: new Date().toISOString() };
    });
    await recovery.beginOwnerVerification(username, account, revision, email,
      () => stillAuthorized(req), req.auth.username);
    res.redirect(303, '/atlas/users/security?u=' + encodeURIComponent(username) + '&sent=1');
  }, { email: true }));
}
