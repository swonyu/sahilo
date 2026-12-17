import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import express from 'express';
import { mountReadingWebseed } from './integrations/reading-webseed.mjs';

const owner = 'a'.repeat(64), other = 'b'.repeat(64);
const origin = 'http://127.0.0.1:18080';
const seed = 'https://downloads.example.org/books/volume.pdf';
const range = { url: seed, start: 1, length: 2, total: 5 };
const response = (code, headers, body = '') => Object.assign(Readable.from([Buffer.from(body)]), { statusCode: code, headers });

async function harness(t, transport) {
  const calls = [];
  const app = express();
  let clock = 1;
  app.use((req, _res, next) => {
    req.siteOrigin = origin;
    req.isPrivateSite = req.headers['x-test-private'] !== 'no';
    if (req.headers.authorization) req.auth = { accountId: req.headers.authorization };
    next();
  });
  mountReadingWebseed(app, { now: () => clock, transport: async (url, options) => {
    calls.push([url, options]); return transport(url, options);
  } });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const post = (body = range, headers = {}, signal) => fetch('http://127.0.0.1:' + server.address().port + '/reading-webseed/range', {
    method: 'POST', headers: { 'content-type': 'application/json', origin, authorization: owner, 'x-streamio-account': owner, ...headers },
    body: JSON.stringify(body), signal,
  });
  return { post, calls, tick: ms => { clock += ms; } };
}

test('requires a private authenticated same-origin request and the expected account', async t => {
  const h = await harness(t, () => assert.fail('Untrusted request reached transport'));
  for (const [headers, status] of [[{ authorization: '' }, 401], [{ origin: 'https://elsewhere.example' }, 403],
    [{ 'x-streamio-account': other }, 409], [{ 'x-test-private': 'no' }, 404]])
    assert.equal((await h.post(range, headers)).status, status);
  for (const url of ['http://example.org/a', 'https://example.org:8443/a', 'https://name:pass@example.org/file',
    'https://127.1/a', 'https://0x7f000001/a', 'https://169.254.169.254/latest', 'https://10.9.8.7/',
    'https://[::ffff:127.0.0.1]/', 'https://router.home.arpa/', 'https://intranet/', 'https://localhost./', seed + '#secret'])
    assert.equal((await h.post({ ...range, url })).status, 400);
  for (const patch of [{ start: -1 }, { length: 0 }, { total: 2 }, { length: 4 * 1024 ** 2 + 1, total: 8 * 1024 ** 2 }])
    assert.equal((await h.post({ ...range, ...patch })).status, 400);
  assert.deepEqual(h.calls, []);
});

test('follows public HTTPS redirects and returns only the exact range without forwarding credentials', async t => {
  const h = await harness(t, url => url.host === 'downloads.example.org'
    ? response(302, { location: 'https://mirror.example.net/volume' })
    : response(206, { 'content-range': 'bytes 1-2/5', 'content-length': '2' }, 'bc'));
  const delivered = await h.post(range, { cookie: 'secret=test-only' });
  assert.equal(delivered.status, 200); assert.equal(await delivered.text(), 'bc');
  assert.equal(delivered.headers.get('content-length'), '2');
  assert.equal(delivered.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(h.calls.map(([url]) => url.hostname), ['downloads.example.org', 'mirror.example.net']);
  for (const [, options] of h.calls) {
    assert.deepEqual(Object.keys(options).sort(), ['accept', 'range', 'signal']);
    assert.equal(options.range.header, 'bytes=1-2'); assert.equal(options.accept, '*/*');
  }
});

test('checks every redirect before dispatch and bounds redirect loops', async t => {
  let location;
  const h = await harness(t, () => response(307, { location }));
  for (location of ['http://mirror.example.net/book', 'https://user:secret@example.org/a', 'https://192.168.1.1/a', 'https://[::1]/x']) {
    const before = h.calls.length, r = await h.post();
    assert.equal(r.status, 502); assert.equal(h.calls.length, before + 1);
    assert.deepEqual(Object.keys(await r.json()), ['message']);
  }
  location = '/again'; const before = h.calls.length;
  assert.equal((await h.post()).status, 502); assert.equal(h.calls.length, before + 4);
});

test('accepts whole-file 200 and safely slices small responses from servers ignoring Range', async t => {
  const h = await harness(t, () => response(200, { 'content-length': '5' }, 'abcde'));
  assert.equal(await (await h.post()).text(), 'bc');
  assert.equal(await (await h.post({ ...range, start: 0, length: 5 })).text(), 'abcde');
  assert.equal((await h.post({ ...range, total: 128 * 1024 })).status, 502);
});

test('rejects malformed responses and incomplete or oversized bodies', async t => {
  let result;
  const h = await harness(t, () => result());
  for (result of [
    () => response(206, { 'content-range': 'bytes 0-1/5' }, 'ab'),
    () => response(206, { 'content-range': 'bytes 1-2/5', 'content-encoding': 'gzip' }, 'bc'),
    () => response(206, { 'content-range': 'bytes 1-2/5', 'content-length': '5' }, 'bc'),
    () => response(206, { 'content-range': 'bytes 1-2/5' }, 'b'),
    () => response(206, { 'content-range': 'bytes 1-2/5' }, 'bcd'),
    () => response(200, { 'content-range': 'bytes 1-2/5' }, 'bc'),
    () => response(200, {}, 'abc'),
    () => response(200, {}, 'abcdef'),
    () => response(404, {}, 'provider response text'),
  ]) {
    const r = await h.post(); assert.equal(r.status, 502);
    assert.deepEqual(await r.json(), { message: 'The webseed did not return the expected file range.' });
  }
});

test('counts upstream bytes on failures, isolates accounts, and reopens the allowance after its window', async t => {
  const h = await harness(t, () => response(404, {}, ''));
  const size = 4 * 1024 ** 2, large = { url: seed, start: 0, length: size, total: size };
  for (let i = 0; i < 96; i++) assert.equal((await h.post(large)).status, 502);
  assert.equal((await h.post(large)).status, 429);
  assert.equal((await h.post(large, { authorization: other, 'x-streamio-account': other })).status, 502);
  h.tick(10 * 60_000);
  assert.equal((await h.post(large)).status, 502);
});

test('bounds concurrent requests and aborts pending upstream requests when the caller disconnects', async t => {
  let ready, cancelled, pending = 0, aborted = 0;
  const allStarted = new Promise(resolve => { ready = resolve; }), allCancelled = new Promise(resolve => { cancelled = resolve; });
  const h = await harness(t, (_url, { signal }) => new Promise((_resolve, reject) => {
    if (++pending === 4) ready();
    signal.addEventListener('abort', () => { if (++aborted === 4) cancelled(); reject(new Error('Cancelled')); }, { once: true });
  }));
  const controllers = Array.from({ length: 4 }, () => new AbortController());
  const requests = controllers.map(c => h.post(range, {}, c.signal).catch(() => null));
  await allStarted;
  assert.equal((await h.post()).status, 429);
  controllers.forEach(c => c.abort());
  await Promise.all(requests); await allCancelled;
});
