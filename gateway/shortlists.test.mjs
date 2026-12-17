import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { normalizeShortlist, sealInvite, openInvite, mountShortlists } from './shortlists.mjs';
const movies = Array.from({ length: 5 }, (_, i) => ({ id: `tt${i + 1}`, name: `Movie ${i + 1}`, poster: 'http://127.0.0.1/private?token=secret' }));
const owner = 'a'.repeat(64), other = 'b'.repeat(64), origin = 'https://example.org';
test('opaque authenticated invitation resists tampering and expiry and includes only five public metadata records', () => {
  const key = randomBytes(32), now = Date.now();
  const normalized = normalizeShortlist(movies);
  assert.ok(normalized.every(movie => movie.poster.startsWith('https://images.metahub.space/')));
  assert.throws(() => normalizeShortlist(movies.slice(1)));
  const token = sealInvite({ v: 1, owner, movies: normalized, yes: ['tt1'], expiresAt: now + 60000 }, key);
  assert.equal(openInvite(token, key, now).yes[0], 'tt1');
  assert.throws(() => openInvite(token, key, now + 60000));
  const bytes = Buffer.from(token, 'base64url'); bytes[35] ^= 1;
  assert.throws(() => openInvite(bytes.toString('base64url'), key, now));
  assert.doesNotMatch(Buffer.from(token, 'base64url').toString(), /Movie 1|aaaaaaa/);
});
test('real guest and paste-back routes enforce scope, origin, owner, expiry and durable key permissions', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'shortlist-test-'));
  let now = Date.now();
  const app = express();
  app.use((req, _res, next) => { if (req.headers['x-test-owner']) req.auth = { accountId: req.headers['x-test-owner'] }; next(); });
  const requireAuth = (req, res, next) => req.auth ? next() : res.sendStatus(401);
  const originCheck = (req, res, next) => req.headers.origin === origin ? next() : res.sendStatus(403);
  mountShortlists(app, { requireAuth, originCheck, dataDirectory: directory, now: () => now });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, account = null, requestOrigin = origin) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: requestOrigin, ...(account ? { 'x-test-owner': account, 'x-streamio-account': account } : {}) }, body: JSON.stringify(body) });
  try {
    assert.equal((await post('/account/shortlists', { movies, yes: ['tt1'] })).status, 401);
    const response = await post('/account/shortlists', { movies, yes: ['tt1', 'tt3'] }, owner);
    assert.equal(response.status, 200); const invite = await response.json();
    assert.match(invite.href, /^\/shortlist#/);
    assert.doesNotMatch(invite.html, /token=secret|127\.0\.0\.1|"yes":|"owner":/);
    const viewed = await (await post('/shortlist/inspect', { token: invite.token })).json();
    assert.deepEqual(Object.keys(viewed).sort(), ['expiresAt', 'movies']);
    const receipt = { token: invite.token, yes: ['tt2', 'tt3'] };
    assert.equal((await post('/shortlist/vote', receipt, null, 'https://evil.example')).status, 403);
    assert.equal((await post('/shortlist/vote', { token: invite.token, yes: ['tt99'] })).status, 400);
    assert.deepEqual((await (await post('/shortlist/vote', receipt)).json()).overlap.map(movie => movie.id), ['tt3']);
    assert.deepEqual((await (await post('/shortlist/vote', { token: invite.token, yes: ['tt2', 'tt4'] })).json()).overlap, [], 'no fabricated overlap');
    assert.deepEqual((await (await post('/account/shortlists/result', { token: invite.token, yes: [] }, owner)).json()).overlap, [], 'host receives the real empty overlap');
    assert.equal((await post('/account/shortlists/result', receipt, other)).status, 403);
    assert.deepEqual((await (await post('/account/shortlists/result', receipt, owner)).json()).overlap.map(movie => movie.id), ['tt3']);
    const guest = await fetch(base + '/shortlist'); assert.equal(guest.status, 200);
    assert.match(guest.headers.get('content-security-policy'), /connect-src 'self'/);
    assert.equal((await stat(join(directory, 'shortlist-key.json'))).mode & 0o777, 0o600);
    now += 24 * 3600000 + 1;
    assert.equal((await post('/shortlist/vote', receipt)).status, 400);
  } finally { await new Promise(resolve => server.close(resolve)); await rm(directory, { recursive: true, force: true }); }
});

test('downloaded ballot executes without a server and returns only scoped guest choices', async () => {
  const { ballotHTML } = await import('./shortlists.mjs');
  const { runInNewContext } = await import('node:vm');
  const elements = new Map();
  const element = () => ({ children: [], append(...items) { this.children.push(...items); }, remove() {}, select() {} });
  const get = id => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); };
  const portable = { token: 'opaque-token', expiresAt: Date.now() + 60000,
    movies: normalizeShortlist(movies.map((movie, index) => ({ ...movie, name: index === 0 ? '</script><script>bad()</script>' : movie.name }))) };
  const html = ballotHTML(portable);
  assert.doesNotMatch(html, /<script>bad\(\)/, 'untrusted movie names cannot escape the script');
  const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
  runInNewContext(script, { document: { getElementById: get, createElement: element,
    querySelectorAll: () => [{ value: 'tt2' }, { value: 'tt4' }] }, navigator: {},
    fetch: () => { throw Error('Portable ballots must never call the local server'); } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(get('movies').children.length, 5);
  assert.equal(get('send').disabled, false);
  await get('ballot').onsubmit({ preventDefault() {} });
  assert.deepEqual(JSON.parse(get('code').value), { v: 1, token: 'opaque-token', yes: ['tt2', 'tt4'] });
  assert.equal(get('reply').hidden, false);
});
