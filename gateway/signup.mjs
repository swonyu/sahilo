// Access requests: anyone may ask for an account; nothing is created until an owner approves it
// on the owner-only /requests page. Passwords are hashed at request time and never stored in clear.
import { randomBytes } from 'node:crypto';
import express from 'express';
import { validUsername, validPassword, passwordHash } from './store.mjs';

const MAX_PENDING = 25;
const parseRequest = express.urlencoded({ extended: false, limit: '4kb', parameterLimit: 6 });
const parseDecision = express.urlencoded({ extended: false, limit: '1kb', parameterLimit: 2 });
const text = (value) => (typeof value === 'string' ? value : '');

export function mountSignup(app, options) {
  const { store, requests, owners, requireAuth, originCheck, render, page, escapeHtml, allowAttempt, runBoundedCrypto } = options;
  const requestForm = (message = '', values = {}) =>
    page(
      'Request access',
      `<p>Ask the owner for a Sahilo account. You can sign in once your request is approved.</p>${
        message ? `<p id="signup-error" class="notice" role="alert">${escapeHtml(message)}</p>` : ''
      }<form method="post" action="/signup" autocomplete="on"><label for="username">Username</label><input id="username" name="username" autocomplete="section-signup username" ${message ? 'aria-describedby="signup-error"' : ''} required minlength="3" maxlength="40" autocapitalize="none" spellcheck="false" value="${escapeHtml(values.username || '')}"><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="section-signup new-password" ${message ? 'aria-describedby="signup-error"' : ''} required minlength="14" maxlength="256"><label for="confirm">Confirm password</label><input id="confirm" name="confirm" type="password" autocomplete="section-signup new-password" ${message ? 'aria-describedby="signup-error"' : ''} required minlength="14" maxlength="256"><label for="note">Who are you? <span class="optional">(optional)</span></label><input id="note" name="note" maxlength="200" autocomplete="off" value="${escapeHtml(values.note || '')}"><div class="trap" aria-hidden="true"><label for="website">Leave empty</label><input id="website" name="website" tabindex="-1" autocomplete="off"></div><button type="submit">Send request</button></form><p class="switch">Already have an account? <a href="/login">Sign in</a></p>`,
    );
  const sentPage = () =>
    page(
      'Request sent',
      '<p>Thanks. The owner has been asked to approve your account.</p><p class="small">After approval, sign in with the username and password you chose. Nothing is created until then.</p><p><a class="button" href="/login">Back to sign in</a></p>',
    );

  app.get('/signup', (req, res) => (req.auth ? res.redirect(303, '/') : render(res, 200, requestForm())));
  app.post('/signup', originCheck, parseRequest, async (req, res) => {
    const username = text(req.body?.username).trim().toLowerCase();
    const note = text(req.body?.note).trim().replace(/\s+/g, ' ').slice(0, 200);
    const keep = { username, note };
    if (!allowAttempt(req, 'signup', 5)) {
      res.set('Retry-After', '900');
      return render(res, 429, requestForm('Too many requests from this network. Try again later.', keep));
    }
    if (text(req.body?.website)) return render(res, 202, sentPage()); // automated form fill: accept silently, store nothing
    if (!validUsername(username))
      return render(res, 400, requestForm('Use 3–40 lowercase letters, numbers, dots, dashes or underscores; start with a letter or number.', keep));
    // Configured owner names are reserved even after their account is deleted. Roles are
    // currently keyed by username, so allowing reuse would transfer owner access.
    if (owners.has(username))
      return render(res, 409, requestForm('That username is not available.', { note }));
    if (!validPassword(req.body?.password))
      return render(res, 400, requestForm('Use a password of at least 14 characters.', keep));
    if (req.body.password !== req.body?.confirm)
      return render(res, 400, requestForm('The passwords do not match.', keep));
    if (await store.get(username))
      return render(res, 409, requestForm('That username is not available.', { note }));
    const pending = await requests.read();
    if (Object.hasOwn(pending.users, username))
      return render(res, 409, requestForm('A request for this username is already waiting for approval.', { note }));
    if (Object.keys(pending.users).length >= MAX_PENDING)
      return render(res, 503, requestForm('Access requests are paused right now. Try again later.', keep));
    const encoded = await runBoundedCrypto(() => passwordHash(req.body.password));
    try {
      await requests.update(username, (previous) => {
        if (previous) throw Object.assign(new Error('pending'), { status: 409 });
        return { ...encoded, note, requestedAt: new Date().toISOString() };
      });
    } catch (error) {
      if (error.message === 'pending')
        return render(res, 409, requestForm('A request for this username is already waiting for approval.', { note }));
      throw error;
    }
    return render(res, 202, sentPage());
  });

  const ownerOnly = (req, res, next) =>
    owners.has(req.auth?.username) ? next() : res.status(404).type('text').send('Not found.');
  const statusText = { approved: 'approved and can now sign in', rejected: 'rejected', missing: 'no longer pending', exists: 'already an account; the request was removed', reserved: 'reserved for owner access; the request was removed' };
  app.get('/requests', requireAuth, ownerOnly, async (req, res) => {
    const pending = Object.entries((await requests.read()).users).sort(([, a], [, b]) =>
      String(a.requestedAt).localeCompare(String(b.requestedAt)),
    );
    const done = statusText[text(req.query.status)] && validUsername(text(req.query.u))
      ? `<p class="notice" role="status">${escapeHtml(text(req.query.u))} was ${statusText[text(req.query.status)]}.</p>` : '';
    const rows = pending
      .map(([username, item]) => {
        const when = Number.isFinite(Date.parse(item.requestedAt)) ? new Date(item.requestedAt).toUTCString().replace(' GMT', ' UTC') : 'unknown time';
        return `<li class="request"><div class="who"><strong>${escapeHtml(username)}</strong><span class="small">${escapeHtml(when)}</span>${item.note ? `<span class="note">${escapeHtml(item.note)}</span>` : ''}</div><div class="decide"><form method="post" action="/requests/approve"><input type="hidden" name="username" value="${escapeHtml(username)}"><button type="submit">Approve</button></form><form method="post" action="/requests/reject"><input type="hidden" name="username" value="${escapeHtml(username)}"><button class="secondary" type="submit">Reject</button></form></div></li>`;
      })
      .join('');
    return render(
      res,
      200,
      page(
        'Access requests',
        `${done}<p class="small">Only you can see this page. Approving creates the account with the password the person chose; rejecting deletes the request.</p>${
          rows ? `<ul class="requests">${rows}</ul>` : '<p>No requests are waiting.</p>'
        }<p class="switch"><a href="/">Back to Sahilo</a></p>`,
      ),
    );
  });
  app.post('/requests/approve', originCheck, requireAuth, ownerOnly, parseDecision, async (req, res) => {
    const username = text(req.body?.username).trim().toLowerCase();
    const item = validUsername(username) ? await requests.get(username) : null;
    if (!item) return res.redirect(303, `/requests?status=missing&u=${encodeURIComponent(username)}`);
    // Recheck at approval: a pending request may have been created before a name
    // became reserved in configuration (or while an owner account still existed).
    if (owners.has(username)) {
      await requests.update(username, () => null);
      return res.redirect(303, `/requests?status=reserved&u=${encodeURIComponent(username)}`);
    }
    let status = 'approved';
    try {
      await store.update(username, (previous) => {
        if (previous) throw Object.assign(new Error('exists'), { status: 409 });
        return {
          algorithm: item.algorithm,
          salt: item.salt,
          hash: item.hash,
          profileMarker: randomBytes(32).toString('base64url'),
          revision: randomBytes(16).toString('hex'),
          updatedAt: new Date().toISOString(),
        };
      });
    } catch (error) {
      if (error.message !== 'exists') throw error;
      status = 'exists';
    }
    await requests.update(username, () => null);
    return res.redirect(303, `/requests?status=${status}&u=${encodeURIComponent(username)}`);
  });
  app.post('/requests/reject', originCheck, requireAuth, ownerOnly, parseDecision, async (req, res) => {
    const username = text(req.body?.username).trim().toLowerCase();
    if (validUsername(username)) await requests.update(username, () => null);
    return res.redirect(303, `/requests?status=rejected&u=${encodeURIComponent(username)}`);
  });
}
