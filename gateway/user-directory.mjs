import express from 'express';
import { createHash } from 'node:crypto';
import { UserStore, validUsername } from './store.mjs';
import { normalizeEmail, verifiedEmail } from './email-identity.mjs';
import { accountDocument, avatarMarkup } from './owner-accounts.mjs';

export const normalizeDirectoryEmail = normalizeEmail;
const escape = value => String(value ?? '').replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const identity = account => createHash('sha256').update(account.profileMarker || account.revision).digest('hex');
export function mountUserDirectory(app, { store, filename, originCheck, readRecoveryStatus, owners }) {
  const directory = new UserStore(filename);
  app.get('/atlas/users', async (req, res) => {
    const mail = readRecoveryStatus?.();
    const accounts = await store.read();
    const metadata = await directory.read();
    const rows = Object.entries(accounts.users).filter(([username]) => validUsername(username))
      .sort(([a], [b]) => a.localeCompare(b)).map(([username, account]) => {
        const saved = Object.hasOwn(metadata.users, username) ? metadata.users[username] : null;
        const current = saved?.account === identity(account) ? saved : null;
        const active = verifiedEmail(account);
        const pending = account.recoveryData?.verify;
        const awaiting = pending?.identity === account.profileMarker && pending.revision === account.revision && pending.expires > Date.now() ? pending.email : '';
        const email = active || awaiting || current?.email || '';
        const status = active ? 'Verified' : awaiting ? 'Verification pending' : email ? 'Not verified' : 'No email';
        const state = active ? 'verified' : awaiting ? 'pending' : 'missing';
        return '<article class="account-card"><div class="account-identity">' + avatarMarkup(account.avatar, username) +
          '<div><h2>' + escape(username) + '</h2><span class="account-meta">' + (owners?.has(username) ? 'Admin' : 'Viewer') + '</span></div></div>' +
          '<div class="account-meta"><p>' + escape(email || 'Add an email') + '</p><span class="status-badge ' + state + '">' + status + '</span>' +
          (active && awaiting ? '<p class="field-hint">New email pending</p>' : '') + '</div>' +
          '<div class="account-actions"><a class="button secondary" href="/atlas/users/security?u=' + encodeURIComponent(username) + '" aria-label="Manage ' + escape(username) + '">Manage account</a></div></article>';
      }).join('');
    const notice = !mail?.enabled ? '<p class="notice warning" role="status">Email sending is unavailable.</p>' :
      mail.deliveryState === 'delivery-failed' ? '<p class="notice warning" role="status">The last email could not be sent.</p>' : '';
    res.type('html').send(accountDocument('Users',
      '<div class="admin-toolbar"><a class="button primary" href="/atlas/users/new">Create account</a><a class="button secondary" href="/requests">Access requests</a></div>' +
      notice + '<section class="user-grid" aria-label="Website accounts">' + (rows || '<p>No accounts yet.</p>') + '</section>'));
  });
  // Older open forms must lead to the reauthenticated email flow, never save a contact directly.
  app.post('/atlas/users', originCheck, express.urlencoded({ extended: false, limit: '2kb' }), (req, res) => {
    const username = req.body?.username;
    if (!validUsername(username)) return res.status(400).type('html').send(accountDocument('Choose an account', '<a href="/atlas/users">Back to users</a>'));
    return res.redirect(303, '/atlas/users/security?u=' + encodeURIComponent(username) + '&legacy=1');
  });
}
