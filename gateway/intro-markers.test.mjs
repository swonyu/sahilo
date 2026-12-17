import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGateway } from './server.mjs';
import { UserStore, passwordHash } from './store.mjs';
import { createIntroMarkerHandler } from './intro-markers.mjs';

const ID = 'tt9999901';
const coordinates = (episode = 1) => ({ imdbId: ID, season: 1, episode });
const data = (episode, intro = { start_ms: 8000, end_ms: 18000, confidence: 1, submission_count: 3 }) =>
  ({ imdb_id: ID, media_type: 'tv', is_movie: false, season: 1, episode, intro, no_intro: intro === null });
const password = 'Synthetic fixture password 2026';

async function handlerQuery(handler, episode, accountId = 'fixture') {
  let status = 200, body;
  const headers = {};
  const res = { status(value) { status = value; return this; },
    set(name, value) { headers[name] = value; return this; },
    json(value) { body = value; return this; } };
  await handler({ body: coordinates(episode), auth: { accountId } }, res);
  return { status, body, headers };
}

test('a full account limiter denies new identities while existing accounts and expired slots remain usable', async () => {
  let now = 1000, calls = 0;
  const handler = createIntroMarkerHandler({ now: () => now, logger: {}, fetchImpl: async () => {
    calls++;
    return Response.json(data(1));
  } });
  for (let index = 0; index < 1024; index++)
    assert.equal((await handlerQuery(handler, 1, `account-${index}`)).status, 200);
  assert.equal(calls, 1, 'all accounts share only the public marker cache');
  const denied = await handlerQuery(handler, 1, 'overflow');
  assert.equal(denied.status, 429);
  assert.equal(denied.headers['Retry-After'], '60');
  assert.equal((await handlerQuery(handler, 1, 'account-0')).status, 200);
  now += 60_000;
  assert.equal((await handlerQuery(handler, 1, 'overflow')).status, 200);
  assert.equal((await handlerQuery(handler, 1, 'account-0')).status, 200);
  assert.equal(calls, 1, 'expired rate entries do not invalidate a fresh marker');
});

test('marker and miss caches expire separately and the 257th episode evicts the oldest entry', async () => {
  let now = 1000;
  const calls = [];
  const handler = createIntroMarkerHandler({ now: () => now, logger: {}, fetchImpl: async url => {
    const episode = Number(url.searchParams.get('episode'));
    calls.push(episode);
    return Response.json(data(episode, episode === 999 ? null : undefined));
  } });
  await handlerQuery(handler, 1);
  await handlerQuery(handler, 999);
  now += 10 * 60_000 - 1;
  await handlerQuery(handler, 999);
  assert.deepEqual(calls, [1, 999]);
  now++;
  await handlerQuery(handler, 999);
  await handlerQuery(handler, 1);
  assert.deepEqual(calls, [1, 999, 999]);
  now += 50 * 60_000;
  await handlerQuery(handler, 1);
  assert.deepEqual(calls, [1, 999, 999, 1]);

  let requests = 0;
  const bounded = createIntroMarkerHandler({ logger: {}, fetchImpl: async url => {
    requests++;
    return Response.json(data(Number(url.searchParams.get('episode'))));
  } });
  for (let episode = 1; episode <= 256; episode++)
    assert.equal((await handlerQuery(bounded, episode, `cache-${episode}`)).status, 200);
  await handlerQuery(bounded, 1);
  assert.equal(requests, 256);
  await handlerQuery(bounded, 257);
  await handlerQuery(bounded, 2);
  assert.equal(requests, 257);
  await handlerQuery(bounded, 1);
  assert.equal(requests, 258);
});

test('native fetch aborts a stalled body after valid response headers', async t => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.flushHeaders();
    res.write('{"imdb_id":');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  let headersReceived = false, guard;
  const warnings = [];
  const handler = createIntroMarkerHandler({ timeoutMs: 250, logger: { warn: value => warnings.push(value) },
    fetchImpl: async (_url, options) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/segments`, options);
      headersReceived = true;
      return response;
    } });
  try {
    const result = await Promise.race([handlerQuery(handler, 1), new Promise((_, reject) => {
      guard = setTimeout(() => reject(Error('stalled body exceeded the 2 second test deadline')), 2000);
    })]);
    assert.equal(headersReceived, true);
    assert.equal(result.status, 503);
    assert.deepEqual(result.body, { marker: null });
    assert.deepEqual(warnings, ['Intro marker lookup unavailable']);
  } finally {
    clearTimeout(guard);
  }
});

async function fixture(t, options) {
  const dir = await mkdtemp(join(tmpdir(), 'streamio-intro-markers-'));
  const usersFile = join(dir, 'users.json');
  const store = new UserStore(usersFile);
  const hash = await passwordHash(password);
  for (const name of ['owner', 'viewer']) await store.update(name, () => ({ ...hash, revision: name }));
  const origin = 'https://fixture.invalid';
  const { server, settle } = createGateway({ publicOrigin: origin, usersFile, introMarkers: options, directWeb: true });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await settle();
    await rm(dir, { recursive: true, force: true });
  });
  const request = (path, body, cookie, from = origin) => new Promise((resolve, reject) => {
    const form = body instanceof URLSearchParams;
    const payload = form ? body.toString() : JSON.stringify(body);
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path, method: 'POST', headers: {
      Host: 'fixture.invalid', Origin: from, Accept: 'application/json', 'Content-Length': Buffer.byteLength(payload),
      'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        const headers = new Headers();
        for (let index = 0; index < response.rawHeaders.length; index += 2)
          headers.append(response.rawHeaders[index], response.rawHeaders[index + 1]);
        resolve(new Response(Buffer.concat(chunks), { status: response.statusCode, headers }));
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
  const login = async (username) => {
    const response = await request('/login', new URLSearchParams({ username, password }));
    assert.equal(response.status, 303);
    return response.headers.getSetCookie().find(value => value.startsWith('__Host-stremio_session=')).split(';')[0];
  };
  return { login, query: (body, cookie, from) => request('/playback/intro', body, cookie, from) };
}

test('authenticated gateway validates coordinates and origin, coalesces anonymous upstream traffic and caches markers and misses', async (t) => {
  const calls = [];
  let resolveUpstream;
  const blocked = new Promise(resolve => { resolveUpstream = resolve; });
  const f = await fixture(t, { fetchImpl: async (url, options) => {
    calls.push(url.href);
    assert.equal(url.origin, 'https://api.introdb.app');
    assert.equal(url.pathname, '/segments');
    assert.deepEqual([...url.searchParams.keys()], ['imdb_id', 'season', 'episode']);
    assert.deepEqual(options.headers, { Accept: 'application/json' });
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    const episode = Number(url.searchParams.get('episode'));
    if (episode === 1) await blocked;
    return Response.json(data(episode, episode === 2 ? null : undefined));
  } });
  const owner = await f.login('owner');
  const viewer = await f.login('viewer');
  assert.equal((await f.query(coordinates())).status, 401);
  assert.equal((await f.query(coordinates(), owner, 'https://elsewhere.invalid')).status, 403);
  for (const bad of [{ ...coordinates(), url: 'https://elsewhere.invalid' }, { ...coordinates(), episode: '1' },
    { ...coordinates(), imdbId: 'tt9999901/elsewhere' }, { ...coordinates(), season: 0 }]) {
    assert.equal((await f.query(bad, owner)).status, 400);
  }
  assert.equal(calls.length, 0);
  const first = f.query(coordinates(), owner);
  const second = f.query(coordinates(), viewer);
  await new Promise(resolve => setImmediate(resolve));
  resolveUpstream();
  const expected = { marker: { ...coordinates(), startMs: 8000, endMs: 18000, confidence: 1, submissions: 3 } };
  assert.deepEqual(await (await first).json(), expected);
  assert.deepEqual(await (await second).json(), expected);
  assert.equal(calls.length, 1);
  for (const cookie of [owner, viewer]) {
    const response = await f.query(coordinates(2), cookie);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { marker: null });
  }
  assert.equal(calls.length, 2);
});

test('upstream failures cool down fresh requests but serve cached markers and misses; rate limits are per account', async (t) => {
  let now = 1000;
  let calls = 0;
  const logs = [];
  const f = await fixture(t, { now: () => now, logger: { warn: (message) => logs.push(message) },
    fetchImpl: async url => {
      calls++;
      const episode = Number(url.searchParams.get('episode'));
      if (episode === 3) return Response.json(data(4));
      if (episode === 4) return new Response(null, { status: 429 });
      if (episode === 5) return Response.json(data(5, { start_ms: 1000, end_ms: 900000, confidence: 1, submission_count: 3 }));
      return Response.json(data(episode, episode === 2 ? null : undefined));
    } });
  const owner = await f.login('owner');
  const viewer = await f.login('viewer');
  assert.equal((await f.query(coordinates(1), owner)).status, 200);
  assert.equal((await f.query(coordinates(2), owner)).status, 200);
  assert.equal((await f.query(coordinates(3), owner)).status, 503);
  assert.equal((await f.query(coordinates(4), viewer)).status, 503);
  assert.equal((await f.query(coordinates(1), viewer)).status, 200);
  assert.equal((await f.query(coordinates(2), viewer)).status, 200);
  assert.equal(calls, 3);
  now += 5001;
  assert.equal((await f.query(coordinates(5), owner)).status, 503);
  assert.equal(calls, 4);
  now += 5001;
  assert.equal((await f.query(coordinates(4), owner)).status, 503);
  assert.equal(calls, 5);
  now += 6000;
  assert.equal((await f.query(coordinates(6), viewer)).status, 503);
  assert.equal(calls, 5);
  for (let count = 5; count < 30; count++) assert.equal((await f.query(coordinates(1), owner)).status, 200);
  assert.equal((await f.query(coordinates(1), owner)).status, 429);
  assert.equal((await f.query(coordinates(1), viewer)).status, 200);
  assert.equal(calls, 5);
  assert.deepEqual(logs, Array(3).fill('Intro marker lookup unavailable'));
});

test('transport is bounded by body limits, a deadline and global in-flight capacity', async (t) => {
  let now = 1000;
  let active = 0;
  let startedFour;
  const full = new Promise(resolve => { startedFour = resolve; });
  const f = await fixture(t, { now: () => now, timeoutMs: 400, logger: {},
    fetchImpl: async (url, { signal }) => {
      const episode = Number(url.searchParams.get('episode'));
      if (episode === 7) return new Response('x'.repeat(8200), { headers: { 'Content-Type': 'application/json' } });
      if (episode === 8) return new Response(JSON.stringify(data(8)), { headers: { 'Content-Type': 'text/html' } });
      if (++active === 4) startedFour();
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    } });
  const owner = await f.login('owner');
  assert.equal((await f.query(coordinates(7), owner)).status, 503);
  now += 5001;
  assert.equal((await f.query(coordinates(8), owner)).status, 503);
  now += 5001;
  const requests = [11, 12, 13, 14].map(episode => f.query(coordinates(episode), owner));
  await full;
  assert.equal((await f.query(coordinates(15), owner)).status, 503);
  assert.equal(active, 4);
  for (const response of await Promise.all(requests)) assert.equal(response.status, 503);
});
