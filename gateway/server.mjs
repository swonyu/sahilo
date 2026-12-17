import { localHeaders, remoteSourcesEnabled } from './provider-policy.mjs';
import cinemaDescriptors from '../frontend/src/common/cinema.json' with { type: 'json' };
import { mountPublicReading } from './public-reading.mjs';
import { mountReadingSources } from './reading-sources.mjs';
import { mountReadingWebseed } from './integrations/reading-webseed.mjs';
import { mountShortlists } from './shortlists.mjs';
import http from 'node:http';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';
import { randomBytes, createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import express from 'express';
import httpProxy from 'http-proxy';
import {
  UserStore,
  validUsername,
  validPassword,
  passwordMatches,
  passwordHash,
} from './store.mjs';
import { mountAtlas } from './atlas.mjs';
import { createLoginCelebration } from './login-celebration.mjs';
import { mountFeeds } from './feeds.mjs';
import { mountFeedback } from './feedback.mjs';
import { mountBooks } from './books.mjs';
import { mountPublisherPreview } from './publisher-preview.mjs';
import { mountCalendar } from './calendar.mjs';
import { mountDeploymentWarning } from './deployment-warning.mjs';
import { mountManga } from './manga.mjs';
import { loadConfiguredPrivateReader } from './integrations/manga-private-config.mjs';
import { mountChangelog } from './changelog.mjs';
import { createPlaybackMonitor, createHostReader } from './monitor.mjs';
import { createUsageStore } from './usage.mjs';
import { createSharedAddons } from './shared-addons.mjs';
import { createPrivateAddons, PRIVATE_ADDON_PREFIX } from './private-addons.mjs';
import { mountAccountProfile, defaultAvatar, validAvatar } from './account-profile.mjs';
import { mountVotes } from './votes.mjs';
import { mountAccountLibrary } from './account-library.mjs';
import { mountAssistant } from './assistant.mjs';
import { appRelease } from './release.mjs';
import { createSessionPersistence } from './session-persistence.mjs';
import { mountSignup } from './signup.mjs';
import { mountRecovery } from './recovery.mjs';
import { createBridgeMailer } from './bridge-mailer.mjs';
import { createNeonAnnouncementHandler } from './neon-announcement.mjs';
import { createNeonRoundStateHandler } from './neon-round-state.mjs';
import { findSignInAccount } from './email-identity.mjs';
import { createIntroMarkerHandler } from './intro-markers.mjs';
import { APP_INSTALL_HEAD, createPublicAppMetadata } from './app-branding.mjs';

// Eight retained reports: at most 8s admission + 8s response each (128s).
// Add up to 16s for an already-reserved image to enqueue its report, 30s
// for accepted requests to close, and 6s for final persistence/cleanup.
export const GATEWAY_SHUTDOWN_TIMEOUT_MS = 180_000;

const escapeHtml = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const hashSessionToken = (token) => createHash('sha256').update(token).digest('hex');
function canonicalJSON(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJSON).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJSON(value[key])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}
async function readAddonDescriptors(filename) {
  try {
    if ((await stat(filename)).size > 256 * 1024)
      throw new Error('Add-on configuration is too large.');
    const descriptors = JSON.parse(await readFile(filename, 'utf8'));
    if (!Array.isArray(descriptors)) throw new Error('Add-on configuration must be an array.');
    return descriptors;
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}
const serverAliases = new Set([
  '/create',
  '/get-https',
  '/opensubHash',
  '/subtitles.vtt',
  '/subtitleSignature',
]);
const torrentServerPath =
  /^\/[0-9a-fA-F]{40}\/(?:create|stats\.json|-?[0-9]+(?:\/stats\.json)?)\/?$/;
function serverPathKind(pathname) {
  if (pathname === '/server' || pathname.startsWith('/server/')) return 'prefixed';
  if (
    serverAliases.has(pathname) ||
    torrentServerPath.test(pathname) ||
    ['/hlsv2', '/proxy', '/embedded-ass'].some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    )
  )
    return 'alias';
  return null;
}

function renderPage(title, content, closable = false) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} · Sahilo</title>${APP_INSTALL_HEAD}<style>
  :root{color-scheme:dark;font:16px/1.5 system-ui,-apple-system,sans-serif;background:#0e0e14;color:#f4f4f7}*{box-sizing:border-box}body{margin:0;min-height:100svh;display:grid;place-items:center;padding:32px 20px;background:radial-gradient(ellipse at 50% 0, #361a2433,transparent 65%)}main{position:relative;width:min(100%,460px);border:1px solid #ffffff12;border-radius:24px;padding:36px;background:#16161f;box-shadow:0 24px 80px #0004}.brand{font-size:12px;color:#ffaaa2;letter-spacing:.2em;font-weight:800}h1{line-height:1.15;font-size:34px;letter-spacing:-.045em;margin:18px 0 24px}p{color:#b8b8c5;margin:12px 0}label{display:block;margin:18px 0 8px;font-size:14px;font-weight:600;color:#e0e0e8}input{width:100%;min-height:48px;background:#101017;border:1px solid #ffffff20;border-radius:12px;color:inherit;font:inherit;padding:12px 14px}input:focus-visible,a:focus-visible,button:focus-visible,summary:focus-visible{outline:3px solid #ff9e95;outline-offset:3px}input:-webkit-autofill{-webkit-text-fill-color:#f4f4f7;box-shadow:0 0 0 1000px #20202a inset}button,.button{width:100%;min-height:48px;display:block;margin-top:22px;background:#cc3441;color:#fff;border:1px solid transparent;border-radius:12px;padding:12px 18px;font:inherit;font-weight:700;text-align:center;text-decoration:none;cursor:pointer}button:hover,.button:hover{background:#df3d4b}a{color:#ffaaa2;text-underline-offset:4px}.secondary{background:#ffffff06;border:1px solid #ffffff20;color:#e8e8ee}.secondary:hover{background:#ffffff10}.notice{border:1px solid #f08e7933;border-radius:12px;padding:12px 14px;background:#352025;color:#ffe6e2}.small,.hint{font-size:12px;line-height:1.6}.hint{color:#a4a4b3;margin:6px 0}.optional{color:#a4a4b3;font-weight:400}form{margin:0}footer{margin-top:24px;font-size:11px;color:#9393a4}.close-account{position:absolute;right:18px;top:18px;display:grid;place-items:center;width:44px;height:44px;border:1px solid #ffffff20;border-radius:12px;text-decoration:none;font-size:24px;line-height:1}details{margin-top:20px;border-top:1px solid #ffffff12;padding-top:14px}summary{cursor:pointer;color:#b8b8c5;min-height:32px;font-size:13px}.privacy-note{margin-top:20px;padding-top:12px}.privacy-note summary{font-size:12px}.auth-links{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-top:20px;font-size:13px}.auth-links a{min-height:32px;display:inline-flex;align-items:center}h2{font-size:12px;letter-spacing:.1em;text-transform:uppercase;color:#aaaabb;margin:24px 0 10px}.device-accounts ul,.requests{list-style:none;margin:0 0 8px;padding:0;display:grid;gap:8px}.device-accounts li{display:flex;gap:8px;align-items:stretch}.device-accounts li>form:first-child,.device-accounts li>a{flex:1;min-width:0;margin:0}.device-accounts .account{display:flex;align-items:center;gap:12px;width:100%;margin:0;padding:10px 12px;border:1px solid #ffffff16;border-radius:12px;background:#20202b;color:#f4f4f7;text-align:left;font-weight:400;text-decoration:none;cursor:pointer}.device-accounts .account strong{display:block}.device-accounts .account:hover{border-color:#ff9e95}.initial{display:grid;place-items:center;flex:none;width:36px;height:36px;border-radius:50%;background:#ae3946;color:#fff;font-weight:800}.device-accounts .forget{width:44px;height:100%;margin:0;padding:0;border:1px solid #ffffff16;border-radius:12px;background:transparent;color:#aaaabb;font-size:20px}.check{display:flex;align-items:center;gap:10px;margin:18px 0 0;min-height:32px;font-size:13px;font-weight:400;color:#c8c8d3}.check input{width:18px;height:18px;min-height:18px;margin:0;padding:0;accent-color:#cc3441}.switch{margin-top:18px;font-size:14px}.trap{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}.request{display:flex;flex-wrap:wrap;justify-content:space-between;gap:12px;padding:14px;border:1px solid #ffffff16;border-radius:14px;background:#20202b}.request .who{display:grid;gap:2px}.request .note{color:#c8c8d3;font-size:14px}.decide{display:flex;gap:8px;align-items:center}.decide form{margin:0}.decide button{width:auto;margin:0;padding:8px 14px}@media(max-width:480px){body{padding:20px 16px;place-items:start center}main{padding:26px 22px;border-radius:20px;margin:auto 0}h1{font-size:30px}.auth-links{flex-wrap:wrap}}@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto!important}}
  </style></head><body><main>${closable ? '<a class="close-account" href="/" aria-label="Close account">×</a>' : ''}<div class="brand">Sahilo</div><h1>${escapeHtml(title)}</h1>${content}<footer><span aria-label="Sahilo release">${escapeHtml(appRelease.label)}</span></footer></main></body></html>`;
}

const deviceAccountsBlock = (accounts) =>
  accounts.length
    ? `<section class="device-accounts" aria-label="Accounts on this device"><h2>On this device</h2><ul>${accounts
        .map(({ username, switchable }) => {
          const name = escapeHtml(username);
          const face = `<span class="initial" aria-hidden="true">${escapeHtml(username.slice(0, 1).toUpperCase())}</span>`;
          const main = switchable
            ? `<form method="post" action="/login/switch"><input type="hidden" name="username" value="${name}"><button class="account" type="submit">${face}<span><strong>${name}</strong><span class="small">Continue — signed in on this device</span></span></button></form>`
            : `<a class="account" href="/login?u=${encodeURIComponent(username)}">${face}<span><strong>${name}</strong><span class="small">Sign in with your password</span></span></a>`;
          return `<li>${main}<form method="post" action="/login/forget"><input type="hidden" name="username" value="${name}"><button class="forget" type="submit" aria-label="Forget ${name} on this device" title="Forget on this device">×</button></form></li>`;
        })
        .join('')}</ul></section>`
    : '';
const loginPage = (message = '', local = false, { prefill = '', accounts = [], passwordRequired = false } = {}) => {
  const showPassword = passwordRequired || Boolean(message || prefill) || accounts.length === 0;
  const form = `<form method="post" action="/login" autocomplete="on"><label for="username">Username or email</label><input id="username" name="username" autocomplete="section-login username" ${message ? 'aria-describedby="login-error"' : ''} required maxlength="254" autocapitalize="none" spellcheck="false" value="${escapeHtml(prefill)}"><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="section-login current-password" ${message ? 'aria-describedby="login-error"' : ''} required maxlength="256"><label class="check"><input id="login-remember" type="checkbox" name="remember" value="1" checked> Keep me signed in for 30 days</label><button type="submit">Sign in</button></form>`;
  return renderPage('Welcome back',
    `${message ? `<p id="login-error" class="notice" role="alert">${escapeHtml(message)}</p>` : ''}${showPassword ? form : deviceAccountsBlock(accounts)}${showPassword ? (prefill ? '<p class="switch"><a href="/login?another=1">Not this account? Use another account</a></p>' : '') + (accounts.length ? '<p class="switch"><a href="/login">Choose a saved account</a></p>' : '') : '<a class="button secondary" href="/login?another=1">Use another account</a>'}<div class="auth-links"><a href="/forgot-password">Forgot password?</a><a href="/signup">Request access</a></div><details class="privacy-note"><summary>Privacy on Sahilo</summary><p class="small">The owner can see current viewing and device diagnostics for troubleshooting. Live diagnostics expire after 15 minutes; private usage totals are kept for 7 days.</p></details>`);
};
const accountPage = (username, message = '', accountId = '') =>
  renderPage(
    'Account',
    `<p>Signed in as <strong>${escapeHtml(username)}</strong>.</p>${message ? `<p id="account-feedback" class="notice" role="status">${escapeHtml(message)}</p>` : ''}<p><a class="button secondary" href="/account/recovery">Email &amp; security</a></p><p><a href="/changelog">What changed · Release notes</a></p><details><summary>Change password</summary><form method="post" action="/account/password"><input type="hidden" name="accountId" value="${escapeHtml(accountId)}"><label for="account-username">Username</label><input id="account-username" autocomplete="section-account username" value="${escapeHtml(username)}" readonly><label for="current">Current password</label><input id="current" type="password" name="currentPassword" autocomplete="section-account current-password" ${message ? 'aria-describedby="account-feedback"' : ''} required maxlength="256"><label for="new">New password</label><input id="new" type="password" name="newPassword" autocomplete="section-account new-password" aria-describedby="account-password-hint${message ? ' account-feedback' : ''}" required minlength="14" maxlength="256"><p id="account-password-hint" class="small">Changing your password signs out your other sessions.</p><button type="submit">Save password</button></form></details><form method="post" action="/logout"><button class="secondary" type="submit">Sign out</button></form>`,
    true,
  );

function normalizeIPAddress(value) {
  if (typeof value !== 'string' || !isIP(value) || value.includes('%')) return null;
  if (isIP(value) === 4) return value;
  const canonical = new URL(`http://[${value}]/`).hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(canonical);
  if (!mapped) return canonical;
  const high = parseInt(mapped[1], 16),
    low = parseInt(mapped[2], 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

class AttemptLimiter {
  constructor({ windowMs = 15 * 60_000, maxEntries = 5000 } = {}) {
    this.windowMs = windowMs;
    this.maxEntries = maxEntries;
    this.entries = new Map();
  }
  retryAfter(key, maximum) {
    const now = Date.now();
    const item = this.entries.get(key);
    if (item && item.until > now)
      return item.count >= maximum ? Math.ceil((item.until - now) / 1000) : 0;
    // A full limiter also fails closed for a new key. Retry when its earliest
    // entry expires rather than inventing another full lockout window.
    if (this.entries.size >= this.maxEntries) {
      let earliest = Infinity;
      for (const entry of this.entries.values()) earliest = Math.min(earliest, entry.until);
      return Number.isFinite(earliest) ? Math.max(0, Math.ceil((earliest - now) / 1000)) : 0;
    }
    return 0;
  }
  take(key, maximum) {
    const now = Date.now();
    let item = this.entries.get(key);
    if (!item || item.until <= now) {
      if (this.entries.size >= this.maxEntries) {
        for (const [k, v] of this.entries) if (v.until <= now) this.entries.delete(k);
        if (this.entries.size >= this.maxEntries) return false;
      }
      item = { count: 0, until: now + this.windowMs };
      this.entries.set(key, item);
    }
    item.count += 1;
    return item.count <= maximum;
  }
}

export function createGateway(options = {}) {
  // Load before starting timers/listeners. Invalid explicit configuration fails closed.
  // The file is operator-owned; clients cannot supply its path or credentials.
  const privateMangaReader = options.privateMangaReader ?? loadConfiguredPrivateReader({
    komgaFilename: options.privateMangaConfigFile ?? process.env.STREAMIO_KOMGA_CONFIG_FILE,
    suwayomiFilename: options.suwayomiMangaConfigFile ?? process.env.STREAMIO_SUWAYOMI_CONFIG_FILE,
    logger: options.logger ?? console,
  });
  const publicOrigin = options.publicOrigin ?? process.env.PUBLIC_ORIGIN ?? 'http://127.0.0.1:8080';
  const origin = new URL(publicOrigin).origin;
  const privateValue = options.privateOrigin ?? process.env.PRIVATE_ORIGIN;
  const privateOrigin = privateValue ? new URL(privateValue).origin : null;
  const directWeb = options.directWeb ?? process.env.DIRECT_WEB === 'true';
  if (privateOrigin === origin) throw new Error('Public and private origins must differ.');
  const hostOrigins = new Map(
    [origin, ...(privateOrigin ? [privateOrigin] : [])].map((value) => [
      new URL(value).host,
      value,
    ]),
  );
  const store = new UserStore(options.usersFile ?? process.env.USERS_FILE ?? './.local/users.json');
  const addonsFile = options.addonsFile ?? process.env.SITE_ADDONS_FILE ?? './.local/site-addons.json';
  const userAddonsDirectory =
    options.userAddonsDirectory ?? join(dirname(addonsFile), 'user-addons');
  const sharedAddonsEnabled = options.sharedAddons ?? process.env.SHARED_ADDONS === 'true';
  const sharedAddons = createSharedAddons({
    filename: join(dirname(addonsFile), 'shared-addons.json'),
    readDefaults: () => readAddonDescriptors(addonsFile),
  });
  // Shared mode and the private proxy must each be explicitly enabled.
  const privateAddonTransport = sharedAddonsEnabled &&
    (options.privateAddonTransport ?? process.env.PRIVATE_SHARED_ADDON_TRANSPORT === 'true');
  const privateAddons = privateAddonTransport ? createPrivateAddons({
    readAddons: () => sharedAddons.read(), keyFile: join(dirname(addonsFile), 'shared-addon-transport.key'),
    transport: options.addonTransport, limits: options.addonLimits, logger: options.logger ?? console,
  }) : null;
  const atlasOwners = new Set(
    options.atlasUsers ??
      (process.env.ATLAS_USERS || '')
        .split(',')
        .map((value) => value.trim())
        .filter(validUsername),
  );
  const allowStreaming = options.allowStreaming ?? process.env.ALLOW_STREAMING_SERVER === 'true';
  const cinema = options.catalogPreset === 'cinema';
  if (options.catalogPreset !== undefined &&
      (!cinema || options.localStandalone !== true || directWeb !== true || options.localOnly ||
       sharedAddonsEnabled || options.privateAddonTransport || privateOrigin || allowStreaming ||
       publicOrigin !== origin || !origin.startsWith('http://127.0.0.1:') || Number(new URL(origin).port) < 1024))
    throw Error('The cinema catalog requires a standalone direct-play loopback gateway.');
  const serverUnavailableMessage = directWeb
    ? 'This player uses direct HTTPS streams.'
    : 'Server playback is available through the private network endpoint.';
  const webTarget = options.webTarget ?? process.env.STREMIO_WEB ?? 'http://127.0.0.1:8081';
  const serverTarget = options.serverTarget ?? process.env.STREMIO_SERVER ?? 'http://127.0.0.1:11470';
  const secureCookie = options.secureCookie ?? true;
  const cookieName = secureCookie ? '__Host-stremio_session' : 'stremio_session';
  const profileCookieName = secureCookie ? '__Host-stremio_profile' : 'stremio_profile';
  const maxAge = options.sessionMs ?? 12 * 60 * 60_000;
  const rememberMs = options.rememberMs ?? 30 * 24 * 60 * 60_000;
  const sessions = new Map();
  const savedSessions = createSessionPersistence({
    filename: options.sessionsFile ?? join(dirname(store.filename), 'sessions.json'),
    sessions,
  });
  const signupRequests = new UserStore(
    options.signupRequestsFile ?? join(dirname(store.filename), 'signup-requests.json'),
  );
  const accountsCookieName = secureCookie ? '__Host-stremio_accounts' : 'stremio_accounts';
  const attempts = new AttemptLimiter(options.rateLimit);
  const connector = options.trustedConnectorIP ?? process.env.TRUSTED_CONNECTOR_IP;
  const trustedConnectorIP = connector ? normalizeIPAddress(connector) : null;
  if (connector && !trustedConnectorIP)
    throw new Error('TRUSTED_CONNECTOR_IP must be a single IP address.');
  let cryptoBusy = 0;
  const app = express();
  const usage = createUsageStore({
    filename: options.usageFile || join(dirname(store.filename), 'usage.json'),
  });
  const monitor = createPlaybackMonitor({
    usage,
    sessions,
    readUsers: () => store.read(),
    owners: atlasOwners,
    readHost:
      options.readHost ||
      createHostReader({ dataDirectory: dirname(store.filename || addonsFile) }),
  });
  if (options.localOnly) app.use(localHeaders);
  app.use(monitor.requestMiddleware);
  app.disable('x-powered-by');
  // Only an exact, isolated connector peer may identify a Cloudflare visitor.
  // Express proxy trust remains disabled; all other peers use their socket IP.
  const cookieSettings = {
    secure: secureCookie,
    httpOnly: true,
    sameSite: 'strict',
    path: '/',
    maxAge,
  };
  function pruneSessions() {
    const now = Date.now();
    for (const [key, value] of sessions) if (value.expires <= now) sessions.delete(key);
  }
  const timer = setInterval(pruneSessions, 60_000);
  timer.unref();
  const loginCelebration = createLoginCelebration({ store, sessions,
    accountIds: options.celebrationAccountIds ?? (process.env.LOGIN_CELEBRATION_ACCOUNT_IDS || '').split(',').map(value => value.trim()).filter(Boolean) });
  const recordAccountEntry = (key, username, user) => loginCelebration.recordEntry({
    key, username, revision: user.revision, accountId: hashSessionToken(user.profileMarker || username),
  }, user);
  function issueSession(res, username, revision, persistent = false) {
    pruneSessions();
    if (sessions.size >= 5000) return false;
    const token = randomBytes(32).toString('base64url');
    const lifetime = persistent ? rememberMs : maxAge;
    sessions.set(hashSessionToken(token), { username, revision, expires: Date.now() + lifetime, persistent });
    res.cookie(cookieName, token, { ...cookieSettings, maxAge: lifetime });
    if (persistent) savedSessions.schedule();
    return token;
  }
  function revokeUser(username) {
    for (const [key, value] of sessions) if (value.username === username) sessions.delete(key);
    savedSessions.schedule();
  }
  // Accounts remembered on this device: usernames, plus that account's kept session token when
  // "Keep me signed in" was chosen. HttpOnly and same-site, like the session cookie itself.
  function readDeviceAccounts(req) {
    try {
      const raw = readCookie(req, accountsCookieName);
      if (!raw || raw.length > 2048) return [];
      const list = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
      const seen = new Set();
      return (Array.isArray(list) ? list : [])
        .filter((item) => validUsername(item?.u) && !seen.has(item.u) && seen.add(item.u))
        .map((item) => ({ u: item.u, t: typeof item.t === 'string' && /^[A-Za-z0-9_-]{43}$/.test(item.t) ? item.t : undefined }))
        .slice(0, 4);
    } catch {
      return [];
    }
  }
  function writeDeviceAccounts(res, list) {
    const value = Buffer.from(JSON.stringify(list.slice(0, 4))).toString('base64url');
    res.cookie(accountsCookieName, value, { ...cookieSettings, maxAge: 180 * 24 * 60 * 60_000 });
  }
  function rememberDeviceAccount(req, res, username, token) {
    const others = readDeviceAccounts(req).filter((item) => item.u !== username);
    writeDeviceAccounts(res, [{ u: username, ...(token ? { t: token } : {}) }, ...others]);
  }
  function liveSavedSession(token, username) {
    if (!token) return null;
    const key = hashSessionToken(token);
    const entry = sessions.get(key);
    return entry && entry.username === username && entry.expires > Date.now() ? { key, entry } : null;
  }
  function clearCookie(res) {
    res.clearCookie(cookieName, {
      secure: secureCookie,
      httpOnly: true,
      sameSite: 'strict',
      path: '/',
    });
  }
  function readCookie(req, name) {
    return req.headers.cookie
      ?.split(';')
      .map((x) => x.trim())
      .find((x) => x.startsWith(`${name}=`))
      ?.slice(name.length + 1);
  }
  function render(res, status, html) {
    res.set({
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      'Cache-Control': 'no-store',
    });
    return res.status(status).type('html').send(html);
  }
  function originCheck(req, res, next) {
    if (req.headers.origin !== req.siteOrigin)
      return res.status(403).type('text').send('Request origin rejected.');
    next();
  }
  function clientOf(req) {
    const peer = normalizeIPAddress(req.socket.remoteAddress) || req.socket.remoteAddress;
    return peer === trustedConnectorIP ? normalizeIPAddress(req.headers['cf-connecting-ip']) || peer : peer;
  }
  const allowAttempt = (req, scope, maximum) => attempts.take(`${scope}:${clientOf(req)}`, maximum);
  function authRetry(req, res, status, seconds, forAccount = false) {
    res.set('Retry-After', String(seconds));
    const message = status === 503
      ? `Sign-in is temporarily busy. Please try again in ${seconds} seconds.`
      : `Too many attempts. Please wait ${seconds} seconds before trying again. Retrying early will not shorten the wait.`;
    if (forAccount && req.path.endsWith('.json'))
      return res.status(status).json({ message });
    if (forAccount)
      return render(res, status, accountPage(req.auth.username, message, req.auth.accountId));
    const prefill = typeof req.body?.username === 'string' ? req.body.username.trim().slice(0, 254) : '';
    return render(res, status, loginPage(message, !secureCookie, loginOptions(req, prefill)));
  }
  const limited =
    (forAccount = false) =>
    (req, res, next) => {
      // Temporary crypto congestion is not a failed sign-in attempt.
      if (cryptoBusy >= 8) return authRetry(req, res, 503, 5, forAccount);
      const submitted =
        typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
      const name = forAccount ? req.auth.username : validUsername(submitted) ? submitted : '';
      const peer = normalizeIPAddress(req.socket.remoteAddress) || req.socket.remoteAddress;
      const client =
        peer === trustedConnectorIP
          ? normalizeIPAddress(req.headers['cf-connecting-ip']) || peer
          : peer;
      const userMaximum = forAccount ? 10 : 20;
      const ipKey = `ip:${client}`;
      const userKey = `user:${JSON.stringify([client, name])}`;
      if (!attempts.take(ipKey, 100) || !attempts.take(userKey, userMaximum)) {
        const seconds = Math.max(1, attempts.retryAfter(ipKey, 100), attempts.retryAfter(userKey, userMaximum));
        return authRetry(req, res, 429, seconds, forAccount);
      }
      next();
    };
  async function runBoundedCrypto(work) {
    if (cryptoBusy >= 8) {
      const error = new Error('Authentication busy');
      error.status = 503;
      error.code = 'AUTH_CRYPTO_BUSY';
      throw error;
    }
    cryptoBusy += 1;
    try {
      return await work();
    } finally {
      cryptoBusy -= 1;
    }
  }
  async function authenticate(req, res, next) {
    await savedSessions.ready;
    const raw = readCookie(req, cookieName);
    if (!raw || !/^[A-Za-z0-9_-]{43}$/.test(raw)) return next();
    const key = hashSessionToken(raw);
    const entry = sessions.get(key);
    if (!entry || entry.expires <= Date.now()) {
      if (sessions.delete(key) && entry?.persistent) savedSessions.schedule();
      return next();
    }
    const user = await store.get(entry.username);
    if (!user || user.revision !== entry.revision) {
      sessions.delete(key);
      if (entry.persistent) savedSessions.schedule();
      clearCookie(res);
      return next();
    }
    // Sliding renewal keeps an active "Keep me signed in" device signed in.
    if (entry.persistent && entry.expires - Date.now() < rememberMs / 2) {
      entry.expires = Date.now() + rememberMs;
      res.cookie(cookieName, raw, { ...cookieSettings, maxAge: rememberMs });
      savedSessions.schedule();
    }
    req.auth = {
      ...entry,
      key,
      accountId: hashSessionToken(user.profileMarker || entry.username),
      avatar: validAvatar(user.avatar) ? user.avatar : defaultAvatar(entry.username),
    };
    next();
  }
  function requireAuth(req, res, next) {
    if (req.auth) return next();
    if (req.method === 'GET' && req.accepts('html') && !serverPathKind(req.path))
      return res.redirect(303, '/login');
    return res.status(401).type('text').send('Sign in required.');
  }

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Cache-Control': 'no-store',
    });
    next();
  });
  app.get('/healthz', (_req, res) => res.type('text').send('ok'));
  app.use((req, res, next) => {
    // Use only the direct Host header. The trusted proxy must preserve/set it;
    // forwarded-host headers never grant access to the private player.
    const requestedHost = req.headers.host?.toLowerCase();
    req.siteOrigin = hostOrigins.get(requestedHost);
    if (!req.siteOrigin) return res.status(421).type('text').send('Unrecognized website host.');
    req.isPrivateSite = privateOrigin !== null && req.siteOrigin === privateOrigin;
    if (!req.isPrivateSite && serverPathKind(req.path)) {
      return res.status(403).type('text').send(serverUnavailableMessage);
    }
    if (!req.isPrivateSite) {
      let normalizedPath;
      try {
        normalizedPath = posix.normalize(decodeURIComponent(req.path).replaceAll('\\', '/'));
      } catch {
        return res.status(400).type('text').send('Invalid request path.');
      }
      if (
        normalizedPath === '/open-movies/media' ||
        normalizedPath.startsWith('/open-movies/media/')
      ) {
        return res.status(404).type('text').send('Not found.');
      }
    }
    next();
  });
  // Install metadata is public only after the exact website Host boundary.
  app.use(createPublicAppMetadata({ webTarget }));
  app.use(authenticate);
  mountPublicReading(app, { requireAuth, originCheck });
  mountReadingSources(app, { requireAuth, originCheck });
  if (options.localReadingWebseeds === true && directWeb && allowStreaming && privateOrigin && new URL(privateOrigin).hostname === '127.0.0.1') mountReadingWebseed(app);
  mountShortlists(app, { requireAuth, originCheck, dataDirectory: dirname(store.filename || addonsFile) });
  const loginOptions = (req, prefill = '') => ({
    prefill,
    passwordRequired: req.query?.another === '1',
    accounts: readDeviceAccounts(req).map((item) => ({
      username: item.u,
      switchable: Boolean(liveSavedSession(item.t, item.u)),
    })),
  });
  const prefillFrom = (value) =>
    typeof value === 'string' && validUsername(value.trim().toLowerCase()) ? value.trim().toLowerCase() : '';
  app.get('/login', (req, res) =>
    req.auth
      ? res.redirect(303, '/')
      : render(res, 200, loginPage('', !secureCookie, loginOptions(req, prefillFrom(req.query?.u)))),
  );
  const parseForm = express.urlencoded({ extended: false, limit: '4kb', parameterLimit: 5 });
  function startProfile(req, res, user) {
    // Preserve a returning user's guest add-ons, but clear a previous user's
    // browser profile. This opaque marker is not an authentication credential.
    const marker = user.profileMarker || hashSessionToken(user.revision);
    if (readCookie(req, profileCookieName) !== marker)
      res.set('Clear-Site-Data', '"cache", "storage"');
    res.cookie(profileCookieName, marker, { ...cookieSettings, maxAge: 365 * 24 * 60 * 60_000 });
  }
  app.post('/login', originCheck, parseForm, limited(), async (req, res) => {
    const identifier =
      typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
    const password = req.body?.password;
    const persistent = req.body?.remember === '1';
    const account = await findSignInAccount(store, identifier);
    const username = account?.username;
    const user = account?.user;
    const ok = await runBoundedCrypto(() => passwordMatches(password, user));
    if (!ok)
      return render(
        res,
        401,
        loginPage('The username, email or password is incorrect.', !secureCookie, loginOptions(req, identifier.slice(0, 254))),
      );
    // A different account's kept session stays available for one-click switching on this device.
    if (req.auth && (!req.auth.persistent || req.auth.username === username)) sessions.delete(req.auth.key);
    const token = issueSession(res, username, user.revision, persistent);
    if (!token) return res.status(503).send('Please try again later.');
    await usage.recordSignIn(username);
    startProfile(req, res, user);
    rememberDeviceAccount(req, res, username, persistent ? token : null);
    const celebrationEntry = recordAccountEntry(hashSessionToken(token), username, user);
    return res.redirect(303, celebrationEntry ? '/#/?loginCelebration=' + celebrationEntry : '/');
  });
  // One-click sign-in for an account this device already keeps signed in.
  app.post('/login/switch', originCheck, parseForm, limited(), async (req, res) => {
    const username = prefillFrom(req.body?.username);
    const accounts = readDeviceAccounts(req);
    const item = accounts.find((account) => account.u === username);
    const saved = item && liveSavedSession(item.t, username);
    const user = saved ? await store.get(username) : null;
    if (!saved || !user || user.revision !== saved.entry.revision) {
      if (saved) {
        sessions.delete(saved.key);
        savedSessions.schedule();
      }
      if (item) writeDeviceAccounts(res, accounts.map((account) => (account.u === username ? { u: username } : account)));
      return res.redirect(303, username ? `/login?u=${encodeURIComponent(username)}` : '/login');
    }
    res.cookie(cookieName, item.t, { ...cookieSettings, maxAge: Math.max(1000, saved.entry.expires - Date.now()) });
    await usage.recordSignIn(username);
    startProfile(req, res, user);
    rememberDeviceAccount(req, res, username, item.t);
    const celebrationEntry = recordAccountEntry(saved.key, username, user);
    return res.redirect(303, celebrationEntry ? '/#/?loginCelebration=' + celebrationEntry : '/');
  });
  app.post('/login/forget', originCheck, parseForm, (req, res) => {
    const username = prefillFrom(req.body?.username);
    const accounts = readDeviceAccounts(req);
    const item = accounts.find((account) => account.u === username);
    const saved = item && liveSavedSession(item.t, username);
    if (saved && saved.key !== req.auth?.key) {
      sessions.delete(saved.key);
      savedSessions.schedule();
    }
    writeDeviceAccounts(res, accounts.filter((account) => account.u !== username));
    return res.redirect(303, '/login');
  });
  mountSignup(app, {
    store,
    requests: signupRequests,
    owners: atlasOwners,
    requireAuth,
    originCheck,
    render,
    page: renderPage,
    escapeHtml,
    allowAttempt,
    runBoundedCrypto,
  });
  const recoveryMailer = options.recoveryMailer ?? createBridgeMailer();
  const recovery = mountRecovery(app, {
    store, requireAuth, originCheck, allowAttempt, runBoundedCrypto,
    render, page: renderPage, escapeHtml, origin, owners: atlasOwners, revokeUser,
    mailer: recoveryMailer,
  });
  mountDeploymentWarning(app, { requireAuth, originCheck, owners: atlasOwners,
    filename: options.deploymentStatusFile ?? join(dirname(store.filename), 'deployment-status.json') });
  app.post('/playback/intro', requireAuth, originCheck, express.json({ limit: '512b' }),
    createIntroMarkerHandler({ logger: options.logger ?? console, ...options.introMarkers }));
  app.get('/neon-announcement.json', requireAuth, createNeonAnnouncementHandler({ enabled: process.env.NEON_ANNOUNCEMENT_ENABLED === 'true' }));
  app.get('/neon-round-state.json', requireAuth, createNeonRoundStateHandler({ enabled: process.env.NEON_ROUND_STATE_ENABLED === 'true' }));
  mountChangelog(app, { requireAuth });
  loginCelebration.mount(app, { requireAuth, originCheck });
  mountAccountProfile(app, { requireAuth, originCheck, store, owners: atlasOwners, readRecoveryStatus: () => recovery.status() });
  mountVotes(app, { requireAuth, originCheck, owners: atlasOwners,
    pollFile: join(dirname(store.filename), 'nominations.json'),
    votesFile: join(dirname(store.filename), 'votes.json') });
  mountAssistant(app, {
    requireAuth,
    originCheck,
    owners: atlasOwners,
    filename: options.assistantFile || join(dirname(store.filename), 'assistant.json'),
    fetchSession: options.assistantFetch,
  });
  mountAccountLibrary(app, {
    requireAuth,
    originCheck,
    filename: join(dirname(store.filename), 'libraries.json'),
    readContributors: async () => Object.entries((await store.read()).users)
      .filter(([, account]) => account?.communitySharing === true)
      .map(([username, account]) => hashSessionToken(account.profileMarker || username)),
  });
  app.get('/account', requireAuth, (req, res) =>
    render(
      res,
      200,
      accountPage(req.auth.username, '', req.auth.accountId).replace(
        '<details>',
        `<a class="button secondary" href="/feeds/">RSS feeds</a><a class="button secondary" href="/manga/">Manga</a>${atlasOwners.has(req.auth.username) ? '<a class="button secondary" href="/atlas/">Open Stream Atlas</a>' : ''}<details>`,
      ),
    ),
  );
  app.post(
    ['/account/password', '/account/password.json'],
    requireAuth,
    originCheck,
    parseForm,
    limited(true),
    async (req, res) => {
      const respond = (status, message, renderedAccountId = req.auth.accountId) =>
        req.path.endsWith('.json')
          ? res.status(status).json({ message })
          : render(res, status, accountPage(req.auth.username, message, renderedAccountId));
      const { accountId, currentPassword, newPassword } = req.body ?? {};
      // The rendered account is an equality precondition, never the mutation target.
      // Old/cached forms fail closed and receive a fresh account-bound form.
      if (typeof accountId !== 'string' || accountId !== req.auth.accountId)
        return respond(409, 'Your account changed or this form is out of date. Reload your account before changing your password.');
      if (!validPassword(newPassword))
        return respond(400, 'Use a new password between 14 and 256 characters.');
      const current = await store.get(req.auth.username);
      const valid = await runBoundedCrypto(() => passwordMatches(currentPassword, current));
      if (!valid) return respond(401, 'The current password is incorrect.');
      if (newPassword === currentPassword) return respond(400, 'Choose a different new password.');
      const encoded = await runBoundedCrypto(() => passwordHash(newPassword));
      let changed;
      try {
        changed = await store.update(req.auth.username, (latest) => {
          if (!latest || latest.revision !== current.revision)
            throw new Error('Concurrent password change');
          return {
            ...latest,
            ...encoded,
            profileMarker: latest.profileMarker || hashSessionToken(latest.revision),
            revision: randomBytes(16).toString('hex'),
            updatedAt: new Date().toISOString(),
          };
        });
      } catch {
        return respond(409, 'Your account changed. Sign in again and retry.');
      }
      revokeUser(req.auth.username);
      const renewed = issueSession(res, req.auth.username, changed.revision, Boolean(req.auth.persistent));
      if (renewed) rememberDeviceAccount(req, res, req.auth.username, req.auth.persistent ? renewed : null);
      return respond(200, 'Your password has been changed. Other sessions are now signed out.',
        hashSessionToken(changed.profileMarker || req.auth.username));
    },
  );
  app.get('/logout', requireAuth, (req, res) =>
    render(
      res,
      200,
      renderPage(
        'Sign out',
        '<p>This will also clear the Stremio account saved in this browser and browser-only reading and listening positions. Your website account library is kept.</p><form method="post" action="/logout"><button type="submit">Sign out</button></form><p><a href="/">Return to Home</a></p>',
      ),
    ),
  );
  app.post('/logout', originCheck, (req, res) => {
    if (req.auth) {
      sessions.delete(req.auth.key);
      savedSessions.schedule();
      // Keep the username for a quick next sign-in, but drop this device's kept session.
      const accounts = readDeviceAccounts(req);
      if (accounts.some((account) => account.u === req.auth.username))
        writeDeviceAccounts(res, accounts.map((account) => (account.u === req.auth.username ? { u: account.u } : account)));
    }
    clearCookie(res);
    res.clearCookie(profileCookieName, {
      secure: secureCookie,
      httpOnly: true,
      sameSite: 'strict',
      path: '/',
    });
    res.set('Clear-Site-Data', '"cache", "storage"');
    return res.redirect(303, '/login');
  });

  app.get('/site-config.json', requireAuth, async (req, res) => {
    let addonDescriptors = [];
    let addonDefaultsRevision = null;
    let addonProfileKey = null;
    if (req.isPrivateSite || directWeb) {
      // Select only the authenticated account, never a query, path, or forwarded
      // identity header. The username validator excludes path separators.
      if (!validUsername(req.auth.username)) throw new Error('Invalid authenticated account.');
      if (cinema) {
        // A preset never reads or merges site, shared or account add-on files.
        addonDescriptors = cinemaDescriptors;
      } else if (sharedAddonsEnabled) {
        // A saved shared bundle is authoritative for every account. Unused
        // legacy account/default files must not prevent a new user loading it.
        addonDescriptors = privateAddons ? await privateAddons.descriptors(req.siteOrigin) : await sharedAddons.read();
      } else {
        const [baseDescriptors, accountDescriptors] = await Promise.all([
          readAddonDescriptors(addonsFile),
          readAddonDescriptors(join(userAddonsDirectory, `${req.auth.username}.json`)),
        ]);
        // Outside shared mode, account entries override the same URL while
        // distinct custom providers remain available.
        addonDescriptors = [
          ...new Map(
            [...baseDescriptors, ...accountDescriptors].map((addon) => [addon.transportUrl, addon]),
          ).values(),
        ];
      }
      addonDefaultsRevision = hashSessionToken(
        `stremio-addon-defaults-v1\0${canonicalJSON(addonDescriptors)}`,
      );
      // This stable nonsecret identifier contains no account password, session
      // token, add-on credentials, or provider URL.
      addonProfileKey = hashSessionToken(
        `stremio-addon-profile-v1\0${req.siteOrigin}\0${req.auth.username}`,
      );
    }
    return res.json({
      streamingServerUrl: req.isPrivateSite && allowStreaming ? `${privateOrigin}/server/` : null,
      addonDescriptors,
      addonDefaultsRevision,
      addonProfileKey,
      ...(directWeb && !req.isPrivateSite ? { directPlayback: true } : {}),
      sharedAddons: sharedAddonsEnabled,
      ...(options.localStandalone === true && directWeb && !req.isPrivateSite && !sharedAddonsEnabled &&
          req.siteOrigin === origin && new URL(origin).protocol === 'http:' && new URL(origin).hostname === '127.0.0.1'
        ? { localStandalone: true, remoteSourcesEnabled: cinema || remoteSourcesEnabled() } : {}),
      ...(cinema ? { catalogPreset: 'cinema' } : {}),
      ...(privateAddons ? { privateAddonTransport: true } : {}),
    });
  });

  app.use(PRIVATE_ADDON_PREFIX.slice(0, -1), (req, res) => {
    if (!privateAddons) return res.status(404).json({ error: 'addon_not_found' });
    // Express mount paths are stripped; validate the original path, without query.
    const originalPath = req.originalUrl.split('?')[0];
    return privateAddons.handle({ auth: req.auth, headers: req.headers, method: req.method,
      siteOrigin: req.siteOrigin, isPrivateSite: req.isPrivateSite, directAddonWeb: directWeb,
      originalUrl: req.originalUrl, path: originalPath, on: req.on.bind(req), off: req.off.bind(req) }, res);
  });

  app.post(
    '/site-addons',
    requireAuth,
    originCheck,
    express.json({ limit: '256kb' }),
    async (req, res) => {
      if (!sharedAddonsEnabled || !atlasOwners.has(req.auth.username))
        return res
          .status(403)
          .json({ message: 'The owner manages the shared add-ons for everyone.' });
      try {
        const submitted = req.body?.addon;
        const stored = privateAddons && typeof submitted?.transportUrl === 'string'
          ? await privateAddons.resolveManagement(submitted.transportUrl, req.siteOrigin) : null;
        const addons = await sharedAddons.change(req.body?.operation, stored ?? submitted);
        return res.json({
          count: addons.length,
          message: 'Shared add-ons updated for every account.',
          ...(privateAddons ? { privateAddonTransport: true, addonDescriptors: await privateAddons.descriptors(req.siteOrigin) } : {}),
        });
      } catch (error) {
        return res.status(error.status === 400 ? 400 : 503).json({
          message:
            error.status === 400 ? error.message : 'Add-ons could not be saved. Retry shortly.',
        });
      }
    },
  );

  app.post(
    '/playback/heartbeat',
    requireAuth,
    originCheck,
    express.json({ limit: '6kb' }),
    (req, res) => {
      const peer = normalizeIPAddress(req.socket.remoteAddress);
      const clientIp =
        peer === trustedConnectorIP
          ? normalizeIPAddress(req.headers['cf-connecting-ip']) || peer
          : peer;
      const status = monitor.record(req.auth, req.body, clientIp);
      if (status === 429) res.set('Retry-After', '10');
      return status === 204
        ? res.status(204).end()
        : res
            .status(status)
            .json({ error: status === 429 ? 'Please retry shortly.' : 'Invalid playback report.' });
    },
  );
  const feedback = mountFeedback(app, { requireAuth, originCheck, owners: atlasOwners, dataDirectory: dirname(store.filename) });
  app.get('/monitor', requireAuth, (req, res) =>
    atlasOwners.has(req.auth.username)
      ? res.redirect(303, '/atlas/#monitor')
      : res.status(403).send('Owner access required.'),
  );
  mountBooks(app, { requireAuth, transport: options.booksTransport, dataDirectory: dirname(store.filename) });
  mountPublisherPreview(app, { requireAuth });
  mountCalendar(app, { requireAuth, calendar: options.releaseCalendar });
  const mangaRuntime = mountManga(app, { requireAuth, originCheck, owners: atlasOwners, dataDirectory: dirname(store.filename), catalog: options.mangaCatalog, reader: options.mangaReader, privateReader: privateMangaReader,
    mangadexReaders: options.mangadexReaders, mangadexFetch: options.mangadexFetch, mangadexDiagnostic: options.mangadexDiagnostic });
  mountFeeds(app, {
    requireAuth,
    originCheck,
    owners: atlasOwners,
    integrationsDirectory:
      options.torboxDirectory ?? join(dirname(addonsFile), 'integrations', 'torbox'),
    newsReader: options.newsReader,
    torboxManager: options.torboxRssManager,
  });
  mountAtlas(app, {
    requireAuth,
    cinema,
    readRecoveryStatus: () => recovery.status(),
    recovery, revokeUser,
    requests: signupRequests,
    allowAttempt,
    runBoundedCrypto,
    store,
    originCheck,
    directoryFile: join(dirname(store.filename), 'user-directory.json'),
    owners: atlasOwners,
    integrationsDirectory:
      options.torboxDirectory ?? join(dirname(addonsFile), 'integrations', 'torbox'),
    readTorbox: options.readTorbox,
    readMonitor: () => monitor.snapshot(),
  });

  const proxy = httpProxy.createProxyServer({ changeOrigin: true, xfwd: false, ws: false });
  proxy.on('proxyReq', (proxyReq, req, res) => {
    const abort = () => proxyReq.destroy();
    req.once('aborted', abort);
    res.once('close', () => {
      if (!res.writableEnded) abort();
    });
  });
  proxy.on('proxyRes', (upstream, req) => {
    delete upstream.headers['set-cookie'];
    const versionedAsset =
      /^\/[a-f0-9]{40}\/(?:scripts|styles|binaries)\/[a-zA-Z0-9_.-]+\.[a-f0-9]{12}\.(?:js|css|wasm)$/.test(
        req.path,
      );
    // Only immutable reader code/resources, never books or account payloads.
    // Reject an HTML fallback even if the requested filename looks versioned.
    const versionedPdfAsset = /^\/books-assets\/pdfjs-[a-f0-9]{64}\/(?:pdf(?:\.worker)?\.mjs|LICENSE|(?:cmaps|standard_fonts|wasm)\/[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*)$/.test(req.path)
      && !/(?:text\/html|application\/json)/i.test(upstream.headers['content-type'] || '');
    upstream.headers['cache-control'] =
      req.auth &&
      upstream.statusCode === 200 &&
      ['GET', 'HEAD'].includes(req.method) &&
      (versionedAsset || versionedPdfAsset)
        ? 'private, max-age=31536000, immutable'
        : 'no-store';
    upstream.headers['x-content-type-options'] = 'nosniff';
    upstream.headers['x-frame-options'] = 'DENY';
    upstream.headers['referrer-policy'] = 'same-origin';
  });
  proxy.on('error', (_error, _req, res) => {
    if (!res.headersSent)
      res.writeHead(502, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
    res.end('The streaming service is temporarily unavailable.');
  });
  app.use(requireAuth, (req, res) => {
    const streaming = serverPathKind(req.path);
    if (streaming && (!allowStreaming || !req.isPrivateSite))
      return res.status(403).type('text').send(serverUnavailableMessage);
    if (!req.isPrivateSite && !directWeb) {
      if (req.method === 'GET' && (req.path === '/' || req.path === '/index.html')) {
        const content = privateOrigin
          ? `<p>Connect your device to the configured private network, then open the player.</p><a class="button" href="${escapeHtml(privateOrigin)}">Open private player</a><p class="small">Use the same website username and password on the private player.</p>`
          : '<p>The private player connection is being configured.</p>';
        return render(
          res,
          200,
          renderPage(
            'Your private player',
            `${content}<a class="button secondary" href="/account">Manage your access</a>`,
          ),
        );
      }
      return res.status(404).type('text').send('Not found.');
    }
    if (streaming && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      // Server settings and torrent operations must originate from this site.
      if (req.headers.origin !== req.siteOrigin)
        return res.status(403).send('Request origin rejected.');
    }
    for (const header of Object.keys(req.headers)) {
      if (
        header === 'cookie' ||
        header === 'authorization' ||
        header === 'forwarded' ||
        ['remote-user', 'x-user', 'x-remote-user', 'x-authenticated-user'].includes(header) ||
        header.startsWith('x-forwarded-') ||
        header.startsWith('x-auth-') ||
        header.startsWith('cf-')
      )
        delete req.headers[header];
    }
    if (streaming === 'prefixed') req.url = req.url.replace(/^\/server(?=\/|\?|$)/, '') || '/';
    proxy.web(req, res, {
      target: streaming ? serverTarget : webTarget,
      proxyTimeout: streaming ? 10 * 60_000 : 30_000,
    });
  });
  app.use((error, req, res, _next) => {
    if (!res.headersSent && error.code === 'AUTH_CRYPTO_BUSY' &&
        ['/login', '/login/switch', '/account/password', '/account/password.json'].includes(req.path))
      return authRetry(req, res, 503, 5, req.path.startsWith('/account/password'));
    if (!res.headersSent)
      res
        .status(
          error.type === 'entity.too.large'
            ? 413
            : [400, 409, 413, 503].includes(error.status)
              ? error.status
              : 500,
        )
        .type('text')
        .send('The request could not be completed.');
  });
  const server = http.createServer({ maxHeaderSize: 16 * 1024 }, app);
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5000;
  let feedbackClosing = Promise.resolve(), sessionsClosing = Promise.resolve();
  server.on('close', () => {
    mangaRuntime.close();
    feedbackClosing = feedback.close();
    clearInterval(timer);
    loginCelebration.clear();
    // Persist remembered sign-ins before clearing the in-memory session map.
    sessionsClosing = savedSessions.settle().finally(() => sessions.clear());
    recoveryMailer.close?.();
    proxy.close();
  });
  return { app, server, store, async settle() {
    await Promise.all([savedSessions.settle(), sessionsClosing, feedbackClosing, mangaRuntime.settle()]);
  } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server, settle } = createGateway();
  const port = Number(process.env.PORT || 8080);
  server.listen(port, '127.0.0.1', () =>
    console.log(`Sahilo gateway listening on loopback port ${port}.`),
  );
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    server.close(() => { void settle().then(() => process.exit(0), () => process.exit(1)); });
    setTimeout(() => process.exit(1), GATEWAY_SHUTDOWN_TIMEOUT_MS).unref();
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
}
