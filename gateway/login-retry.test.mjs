import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import { APP_INSTALL_HEAD } from './app-branding.mjs';
const source = readFileSync(new URL('./server.mjs', import.meta.url), 'utf8');
function fixture(options = {}) {
  const context = vm.createContext({ options, now: 1000, URL, APP_INSTALL_HEAD });
  vm.runInContext(`
    const Date = { now: () => now };
    const appRelease = { label: 'synthetic test' };
    ${source.slice(source.indexOf('const escapeHtml'), source.indexOf('const hashSessionToken'))}
    ${source.slice(source.indexOf('function renderPage'), source.indexOf('function normalizeIPAddress'))}
    ${source.slice(source.indexOf('class AttemptLimiter'), source.indexOf('export function createGateway'))}
    const attempts = new AttemptLimiter(options);
    const secureCookie = true, trustedConnectorIP = 'trusted';
    let cryptoBusy = 0;
    const normalizeIPAddress = value => typeof value === 'string' ? value : null;
    const validUsername = value => /^[a-z0-9_]{3,32}$/.test(value);
    const loginOptions = (_req, prefill) => ({ prefill, accounts: [] });
    const render = (res, status, html) => { res.status = status; res.html = html; return res; };
    ${source.slice(source.indexOf('  function authRetry'), source.indexOf('  async function authenticate'))}
    globalThis.api = {
      attempts, limited, runBoundedCrypto,
      busy: value => cryptoBusy = value,
      request: (username = 'synthetic', path = '/login') => ({ body: { username, password: 'NEVER_ECHO_SECRET', remember: '1' }, socket: { remoteAddress: 'test-client' }, headers: {}, path, auth: { username: 'synthetic' } }),
      response: () => ({ headers: {}, set(k, v) { this.headers[k] = v; return this; } }),
    };
  `, context);
  return { ...context.api, advance(ms) { context.now += ms; } };
}
function attempt(f, username, forAccount = false) {
  const req = f.request(username), res = f.response();
  f.limited(forAccount)(req, res, () => { res.passed = true; });
  return res;
}
test('approved per-user threshold allows 20th and blocks 21st; rejection is accessible and secret-free', () => {
  const f = fixture();
  for (let i = 0; i < 20; i++) assert.equal(attempt(f).passed, true);
  const result = attempt(f);
  assert.equal(result.status, 429);
  assert.ok(result.html.includes(APP_INSTALL_HEAD), 'The actual retry page retains the real install metadata');
  assert.equal(result.headers['Retry-After'], '900');
  assert.match(result.html, /role="alert"/);
  assert.match(result.html, /name="username"[^>]*value="synthetic"/);
  assert.match(result.html, /action="\/login"/);
  assert.doesNotMatch(result.html, /NEVER_ECHO_SECRET/);
  assert.doesNotMatch(result.html, /id="password"[^>]*value=/);
});
test('retry seconds decrease, ceil partial seconds, and early retries do not extend window', () => {
  const f = fixture();
  for (let i = 0; i < 21; i++) attempt(f);
  f.advance(125001);
  const result = attempt(f);
  assert.equal(result.headers['Retry-After'], '775');
  assert.match(result.html, /wait 775 seconds/);
  f.advance(774998);
  assert.equal(attempt(f).headers['Retry-After'], '1');
  f.advance(1);
  assert.equal(attempt(f).passed, true);
});
test('configured windows are honored rather than hardcoded 900', () => {
  const f = fixture({ windowMs: 2300 });
  for (let i = 0; i < 20; i++) attempt(f);
  assert.equal(attempt(f).headers['Retry-After'], '3');
  f.advance(1301);
  assert.equal(attempt(f).headers['Retry-After'], '1');
});
test('busy returns 503 with short retry without creating or consuming budgets', () => {
  const f = fixture();
  f.busy(8);
  for (let i = 0; i < 20; i++) {
    const result = attempt(f);
    assert.equal(result.status, 503);
    assert.equal(result.headers['Retry-After'], '5');
    assert.match(result.html, /temporarily busy/);
    assert.doesNotMatch(result.html, /Too many attempts|NEVER_ECHO_SECRET/);
  }
  assert.equal(f.attempts.entries.size, 0);
  f.busy(0);
  for (let i = 0; i < 20; i++) assert.equal(attempt(f).passed, true);
  assert.equal(attempt(f).status, 429);
});
test('busy does not change existing counters or their expiry', () => {
  const f = fixture();
  attempt(f);
  const before = JSON.stringify([...f.attempts.entries]);
  f.busy(8);
  attempt(f);
  assert.equal(JSON.stringify([...f.attempts.entries]), before);
});
test('IP cap remains 100 and governs independent usernames', () => {
  const f = fixture();
  for (let i = 0; i < 100; i++) assert.equal(attempt(f, `user${i}`).passed, true);
  f.advance(1500);
  assert.equal(attempt(f, 'another').status, 429);
  assert.equal(attempt(f, 'another').headers['Retry-After'], '899');
});
test('full map fails closed and uses earliest expiry for a new key', () => {
  const f = fixture({ maxEntries: 2, windowMs: 4000 });
  f.attempts.take('other', 1);
  f.advance(1000);
  f.attempts.take('second', 1);
  assert.equal(attempt(f).status, 429);
  assert.equal(attempt(f).headers['Retry-After'], '3');
  f.advance(3000);
  // Only one slot expires: the two-key operation still fails closed.
  assert.equal(attempt(f).status, 429);
  assert.equal(attempt(f).headers['Retry-After'], '1');
});
test('HTML username is escaped, bounded, and no submitted password/unknown fields are echoed', () => {
  const f = fixture(); f.busy(8);
  const result = attempt(f, '\"><script>alert(1)</script>');
  assert.match(result.html, /&quot;&gt;&lt;script&gt;/);
  assert.doesNotMatch(result.html, /<script>|NEVER_ECHO_SECRET/);
  const long = attempt(f, 'x'.repeat(300));
  assert.match(long.html, new RegExp(`value="${'x'.repeat(254)}"`));
  assert.doesNotMatch(long.html, /x{255}/);
});
test('account password limit preserves account form and never shows login form', () => {
  const f = fixture(); f.busy(8);
  const result = attempt(f, undefined, true);
  assert.equal(result.status, 503);
  assert.match(result.html, /role="status"/);
  assert.match(result.html, /action="\/account\/password"/);
  assert.doesNotMatch(result.html, /action="\/login"|NEVER_ECHO_SECRET/);
});
test('crypto concurrency guard remains eight and labels late congestion', async () => {
  const f = fixture(); f.busy(8);
  await assert.rejects(f.runBoundedCrypto(() => assert.fail('must not execute')), e => e.status === 503 && e.code === 'AUTH_CRYPTO_BUSY');
  f.busy(0);
  assert.equal(await f.runBoundedCrypto(async () => 'ok'), 'ok');
});
test('retry renderer keeps the existing no-store and restrictive CSP wrapper', () => {
  const render = source.slice(source.indexOf('  function render(res'), source.indexOf('  function originCheck'));
  assert.match(render, /'Cache-Control': 'no-store'/);
  assert.match(render, /form-action 'self'/);
  assert.match(source, /error.code === 'AUTH_CRYPTO_BUSY'/);
  assert.match(source, /req.path.startsWith\('\/account\/password'\)/);
});

test('both blocked windows use the longer retry duration', () => {
  const f = fixture();
  for (let i = 0; i < 20; i++) f.attempts.take('user:["test-client","synthetic"]', 20);
  f.advance(10000);
  for (let i = 0; i < 100; i++) f.attempts.take('ip:test-client', 100);
  assert.equal(attempt(f).headers['Retry-After'], '900');
});
test('account JSON rate-limit feedback stays JSON', () => {
  const f = fixture(); f.busy(8);
  const req = f.request('synthetic', '/account/password.json');
  const res = { headers: {}, set(k, v) { this.headers[k] = v; }, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  f.limited(true)(req, res, () => assert.fail('must block'));
  assert.equal(res.code, 503);
  assert.match(res.body.message, /temporarily busy/);
  assert.equal(res.headers['Retry-After'], '5');
});

test('account HTML and JSON keep original ten-attempt limit and fixed window', () => {
  for (const path of ['/account/password', '/account/password.json']) {
    const f = fixture();
    const send = () => {
      const req = f.request('synthetic', path);
      const res = { headers: {}, set(k, v) { this.headers[k] = v; }, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
      f.limited(true)(req, res, () => { res.passed = true; });
      return res;
    };
    for (let i = 0; i < 10; i++) assert.equal(send().passed, true);
    let result = send();
    assert.equal(result.code ?? result.status, 429);
    assert.equal(result.headers['Retry-After'], '900');
    f.advance(1234);
    result = send();
    assert.equal(result.headers['Retry-After'], '899');
    if (path.endsWith('.json')) assert.match(result.body.message, /Too many attempts/);
    else assert.match(result.html, /action="\/account\/password"/);
    f.advance(900000 - 1234);
    assert.equal(send().passed, true);
  }
});
