import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { normalizeEmail, assertEmailAvailable, findSignInAccount } from './email-identity.mjs';
import { validUsername, validPassword, passwordHash, passwordMatches } from './store.mjs';

export const RECOVERY_FROM = 'recovery@example.invalid';
export const disabledMailer = Object.freeze({ enabled: false });
const WINDOW = 15 * 60_000;
const digest = value => createHash('sha256').update(value).digest('hex');
const emailValid = value => { try { return Boolean(normalizeEmail(value)); } catch { return false; } };
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const invalid = () => fail('The code is invalid or expired. Request a new one.');
const text = value => typeof value === 'string' ? value : '';
function matches(token, record, user, now) {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token) && record &&
    record.expires > now && record.identity === user.profileMarker && record.revision === user.revision &&
    /^[a-f0-9]{64}$/.test(record.hash) && timingSafeEqual(Buffer.from(digest(token), 'hex'), Buffer.from(record.hash, 'hex'));
}
function quota(data, purpose, now) {
  const old = data[purpose + 'Limit'];
  const next = old && old.start > now - WINDOW ? { ...old, count: old.count + 1 } : { start: now, count: 1 };
  if (next.count > 3) throw fail('Please wait 15 minutes before trying again.', 429);
  data[purpose + 'Limit'] = next;
}

// Only an explicitly injected, authorized adapter can deliver. Never read SMTP secrets here.
export function createRecovery({ store, origin, mailer = disabledMailer, now = Date.now, runBoundedCrypto = work => work(), revokeUser = () => {} }) {
  const url = new URL(origin);
  const disabledLoopback = mailer.enabled !== true && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !disabledLoopback) || url.origin !== origin || url.username || url.password) throw Error('Recovery requires an exact trusted HTTPS origin.');
  let deliveryState = mailer.enabled === true && typeof mailer.send === 'function' ? 'configured' : 'disabled';
  const enabled = () => mailer.enabled === true && typeof mailer.send === 'function';
  const status = () => ({ enabled: enabled(), sender: RECOVERY_FROM, deliveryState, setupRequired: !enabled(), setupMessage: mailer.setupMessage || (enabled() ? 'Mail adapter configured.' : 'Recovery mail is disabled.') });
  async function send(username, kind, token, email, ownerAssigned = false) {
    try {
      await mailer.send({ from: RECOVERY_FROM, to: email, subject: kind === 'reset' ? 'Reset your Sahilo password' : 'Verify your Sahilo recovery email', text: `Open ${origin}${kind === 'reset' ? '/reset-password' : ownerAssigned ? '/verify-recovery-email' : '/account/recovery'} and enter your username and this code:\n\n${token}\n\nUsername: ${username}\nThis code expires in 15 minutes and can be used once. ${ownerAssigned ? 'The Sahilo owner requested this recovery address. Only confirm if this is your Sahilo account. ' : ''}If you did not request this, ignore this email.` });
      deliveryState = 'accepted';
    } catch {
      deliveryState = 'delivery-failed';
      // Do not log adapter errors: SMTP errors can contain addresses or message bodies.
      await store.update(username, user => {
        if (!user || user.recoveryData?.[kind]?.hash !== digest(token)) return user;
        const data = { ...user.recoveryData }; delete data[kind];
        return { ...user, recoveryData: data };
      });
      throw fail('Email delivery is unavailable. Ask the administrator to check mail setup.', 503);
    }
  }
  async function beginVerification(username, revision, password, email) {
    if (!enabled()) throw fail('Recovery email delivery is not configured. Ask the administrator to connect mail securely.', 503);
    if (!emailValid(email)) throw fail('Enter a valid email address.');
    email = normalizeEmail(email);
    const before = await store.get(username);
    if (!before || before.revision !== revision || !await runBoundedCrypto(() => passwordMatches(password, before))) throw fail('The current password is incorrect.', 401);
    const token = randomBytes(32).toString('base64url');
    await store.update(username, (user, doc) => {
      assertEmailAvailable(doc.users, username, email);
      if (!user || user.revision !== revision) throw fail('Account changed. Sign in again.', 409);
      const data = { ...user.recoveryData }; quota(data, 'verify', now());
      const identity = user.profileMarker || randomBytes(32).toString('base64url');
      data.verify = { hash: digest(token), email, identity, revision, expires: now() + WINDOW };
      return { ...user, profileMarker: identity, recoveryData: data };
    });
    await send(username, 'verify', token, email);
  }
  async function verify(username, revision, token) {
    await store.update(username, (user, doc) => {
      if (!user || user.revision !== revision || !matches(token, user.recoveryData?.verify, user, now())) throw invalid();
      assertEmailAvailable(doc.users, username, user.recoveryData.verify.email);
      const data = { ...user.recoveryData, verified: { email: user.recoveryData.verify.email, identity: user.profileMarker, verifiedAt: new Date(now()).toISOString() } };
      delete data.verify; delete data.reset;
      return { ...user, recoveryData: data };
    });
  }
  async function beginOwnerVerification(username, account, revision, email, authorize, ownerUsername) {
    if (!enabled()) throw fail('Recovery email delivery is not configured.', 503);
    if (!validUsername(username) || !emailValid(email)) throw fail('Choose a valid account and email.');
    email = normalizeEmail(email);
    const token = randomBytes(32).toString('base64url');
    await store.update(username, async (user, doc) => {
      await authorize();
      assertEmailAvailable(doc.users, username, email);
      if (!user || digest(user.profileMarker || user.revision) !== account || user.revision !== revision)
        throw fail('This account changed. Reload before saving.', 409);
      const data = { ...user.recoveryData }; quota(data, 'verify', now());
      const identity = user.profileMarker || randomBytes(32).toString('base64url');
      data.verify = { hash: digest(token), email, identity, revision, expires: now() + WINDOW,
        ownerAssigned: true, requestedBy: ownerUsername };
      return { ...user, profileMarker: identity, recoveryData: data };
    });
    await send(username, 'verify', token, email, true);
  }
  async function verifyOwnerAssigned(username, token) {
    if (!validUsername(username)) throw invalid();
    await store.update(username, (user, doc) => {
      const pending = user?.recoveryData?.verify;
      if (!user || !pending?.ownerAssigned || !matches(token, pending, user, now())) throw invalid();
      assertEmailAvailable(doc.users, username, pending.email);
      const data = { ...user.recoveryData, verified: { email: pending.email, identity: user.profileMarker,
        verifiedAt: new Date(now()).toISOString(), requestedBy: pending.requestedBy } };
      delete data.verify; delete data.reset;
      return { ...user, recoveryData: data };
    });
  }
  async function requestReset(identifier) {
    if (!enabled()) return;
    const account = await findSignInAccount(store, identifier);
    if (!account) return;
    const { username, user: candidate } = account;
    const approved = candidate?.recoveryData?.verified;
    if (!approved || !candidate.profileMarker || approved.identity !== candidate.profileMarker || !emailValid(approved.email)) return;
    const token = randomBytes(32).toString('base64url');
    let email;
    try {
      await store.update(username, user => {
        const verified = user?.recoveryData?.verified;
        if (!user || !verified || !user.profileMarker || verified.identity !== user.profileMarker || !emailValid(verified.email)) return user;
        const data = { ...user.recoveryData }; quota(data, 'reset', now());
        email = verified.email;
        data.reset = { hash: digest(token), email, identity: user.profileMarker, revision: user.revision, expires: now() + WINDOW };
        return { ...user, recoveryData: data };
      });
      if (email) await send(username, 'reset', token, email);
    } catch { /* Public request response never reveals account or delivery status. */ }
  }
  async function reset(identifier, token, password) {
    const account = await findSignInAccount(store, identifier);
    if (!account) throw invalid();
    const { username } = account;
    if (!validPassword(password)) throw fail('Use a password between 14 and 256 characters.');
    const before = await store.get(username);
    if (!before || !matches(token, before.recoveryData?.reset, before, now())) throw invalid();
    const encoded = await runBoundedCrypto(() => passwordHash(password));
    await store.update(username, user => {
      const data = user?.recoveryData;
      if (!user || !matches(token, data?.reset, user, now()) || data.reset.email !== data.verified?.email || data.verified.identity !== user.profileMarker) throw invalid();
      const next = { ...data }; delete next.reset; delete next.verify;
      return { ...user, ...encoded, recoveryData: next, revision: randomBytes(16).toString('hex'), updatedAt: new Date(now()).toISOString() };
    });
    // Revision rotation already invalidates persisted and in-memory sessions on next use.
    revokeUser(username);
  }
  return { status, beginVerification, verify, beginOwnerVerification, verifyOwnerAssigned, requestReset, reset };
}

export function mountRecovery(app, options) {
  const { requireAuth, originCheck, allowAttempt, render, page, escapeHtml, owners, store } = options;
  const recovery = createRecovery(options);
  const parse = express.urlencoded({ extended: false, limit: '3kb', parameterLimit: 5 });
  const rate = (req, res, next) => {
    if (!allowAttempt(req, 'recovery', 10)) return res.status(429).set('Retry-After', '900').send('Too many attempts. Try again later.');
    next();
  };
  const show = (res, title, body, status = 200) => { res.set('Referrer-Policy', 'same-origin'); return render(res, status, page(title, body)); };
  const input = (name, label, type = 'text', max = 256) => `<label for="${name}">${label}</label><input id="${name}" name="${name}" type="${type}" required maxlength="${max}" ${type === 'password' && name !== 'currentPassword' ? 'minlength="14"' : ''} ${type !== 'password' ? 'autocapitalize="none" spellcheck="false"' : ''} autocomplete="${name === 'currentPassword' ? 'section-recovery current-password' : type === 'password' ? 'section-recovery new-password' : name === 'username' ? 'section-recovery username' : name === 'token' ? 'one-time-code' : 'off'}">`;
  const notice = message => `<p role="status">${escapeHtml(message)}</p><p><a href="/login">Sign in</a></p>`;
  // Re-render only the same form on failure; never preserve passwords or one-time codes.
  const withError = (html, message) => message ? '<p id="recovery-error" role="alert">' + escapeHtml(message) + '</p>' +
    html.replace(/<input /g, '<input aria-describedby="recovery-error" ') : html;
  const run = fn => async (req, res) => {
    try { await fn(req, res); }
    catch (error) {
      const message = error.status ? error.message : 'Recovery is temporarily unavailable. Try again later.';
      const status = error.status || 503;
      if (req.path === '/reset-password') return show(res, 'Reset password', withError(resetForm(), message), status);
      if (req.path === '/verify-recovery-email') return show(res, 'Verify recovery email', withError(verifyForm(), message), status);
      if (req.path === '/account/recovery/email' || req.path === '/account/recovery/verify') {
        try { return await accountRecoveryPage(req, res, message, status); } catch { /* Fall back if the profile is unavailable. */ }
      }
      return show(res, 'Recovery', notice(message), status);
    }
  };
  app.get('/forgot-password', (_req, res) => show(res, 'Forgot password', `<p>Get a code to reset your password.</p><form method="post" action="/forgot-password">${input('username', 'Username or verified email', 'text', 254)}<button>Request reset</button></form><div class="auth-links"><a href="/login">Back to sign in</a><a href="/reset-password">I have a reset code</a></div>`));
  app.post('/forgot-password', originCheck, rate, parse, (req, res) => {
    const username = text(req.body?.username).trim().toLowerCase();
    if (!recovery.status().enabled) return show(res, 'Recovery unavailable', notice('Recovery email delivery is not configured. Ask the administrator for help.'), 503);
    show(res, 'Check your email', notice('If this account has a verified recovery email and delivery is available, a reset code will arrive shortly.') + '<a href="/reset-password">Enter reset code</a>', 202);
    // End response before account lookup or SMTP to avoid delivery-dependent enumeration.
    void recovery.requestReset(username).catch(() => {});
  });
  const resetForm = () => `<form method="post" action="/reset-password">${input('username', 'Username or verified email', 'text', 254)}${input('token', 'Code from email', 'text', 43)}${input('password', 'New password (14–256 characters)', 'password')}${input('confirm', 'Confirm new password', 'password')}<button>Reset password</button></form><div class="auth-links"><a href="/login">Back to sign in</a><a href="/forgot-password">Request a new code</a></div>`;
  app.get('/reset-password', (_req, res) => show(res, 'Reset password', resetForm()));
  app.post('/reset-password', originCheck, rate, parse, run(async (req, res) => {
    if (req.body?.password !== req.body?.confirm) throw fail('The passwords do not match.');
    await recovery.reset(text(req.body?.username).trim().toLowerCase(), req.body?.token, req.body?.password);
    show(res, 'Password reset', notice('Your password has been changed. Sign in again on your devices.'));
  }));
  const verifyForm = () => `<p>Enter the code from your email.</p><form method="post" action="/verify-recovery-email">${input('username', 'Username', 'text', 40)}${input('token', 'Verification code from email', 'text', 43)}<button>Verify recovery email</button></form><a href="/login">Back to sign in</a>`;
  app.get('/verify-recovery-email', (_req, res) => show(res, 'Verify recovery email', verifyForm()));
  app.post('/verify-recovery-email', originCheck, rate, parse, run(async (req, res) => {
    await recovery.verifyOwnerAssigned(text(req.body?.username).trim().toLowerCase(), req.body?.token);
    show(res, 'Recovery email verified', notice('Your email is verified. You can now sign in with it or reset your password.') + '<a href="/forgot-password">Request a password reset</a>');
  }));
  const accountRecoveryPage = async (req, res, message = '', status = 200) => {
    const user = await store.get(req.auth.username);
    const verified = user?.recoveryData?.verified;
    const activeEmail = verified && user?.profileMarker && verified.identity === user.profileMarker ? verified.email : '';
    const pending = user?.recoveryData?.verify;
    const pendingEmail = pending?.identity === user?.profileMarker && pending.expires > Date.now() ? pending.email : '';
    const value = escapeHtml(pendingEmail || activeEmail || '');
    return show(res, 'Email & security', withError(`${activeEmail ? `<p class="notice">Verified: ${escapeHtml(activeEmail)}</p>` : ''}${!recovery.status().enabled ? '<p class="notice">Email delivery is unavailable.</p>' : ''}<form method="post" action="/account/recovery/email"><label for="recovery-username">Username</label><input id="recovery-username" autocomplete="section-recovery username" value="${escapeHtml(req.auth.username)}" readonly><label for="email">Email</label><input id="email" name="email" type="email" required maxlength="254" autocomplete="section-recovery email" autocapitalize="none" spellcheck="false" value="${value}">${input('currentPassword', 'Your password', 'password')}<button>Save &amp; verify email</button></form>${pendingEmail ? `<details open><summary>Verify ${escapeHtml(pendingEmail)}</summary><form method="post" action="/account/recovery/verify">${input('token', 'Code from email', 'text', 43)}<button>Verify email</button></form></details>` : ''}<p class="small"><a href="/account">Back to account</a></p>`, message), status);
  };
  app.get('/account/recovery', requireAuth, run(accountRecoveryPage));
  app.post('/account/recovery/email', requireAuth, originCheck, rate, parse, run(async (req, res) => {
    await recovery.beginVerification(req.auth.username, req.auth.revision, req.body?.currentPassword, text(req.body?.email).trim());
    show(res, 'Verify your email', notice('Code sent. It expires in 15 minutes.') + '<a href="/account/recovery">Enter verification code</a>');
  }));
  app.post('/account/recovery/verify', requireAuth, originCheck, rate, parse, run(async (req, res) => {
    await recovery.verify(req.auth.username, req.auth.revision, req.body?.token);
    show(res, 'Recovery email verified', notice('Your email is verified for sign-in and password resets.'));
  }));
  app.get('/admin/recovery-status.json', requireAuth, (req, res) => owners.has(req.auth.username) ? res.json(recovery.status()) : res.status(404).send('Not found.'));
  return recovery;
}
