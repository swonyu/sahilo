import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import express from 'express';
import { mountPublicReading, archiveManifest, publicLicense, allowedArchiveUrl, PUBLIC_READING_LIMITS } from './public-reading.mjs';
const owner = 'a'.repeat(64), other = 'b'.repeat(64), id = 'licensed-fixture';
const fixture = () => ({ server: 'ia800100.us.archive.org', dir: '/2/items/' + id, metadata: { identifier: id, title: 'A test book', mediatype: 'texts', licenseurl: 'https://creativecommons.org/licenses/by/4.0/' }, files: [
  { name: 'test.pdf', size: '16', sha1: '0'.repeat(40) }, { name: id + '_archive.torrent', size: '100', sha1: '1'.repeat(40) },
] });
const stream = (bytes, statusCode = 200, headers = {}) => Object.assign(Readable.from([Buffer.from(bytes)]), { statusCode, headers });
async function harness(t, changes = {}) {
  let data = fixture(), clock = 100000;
  const calls = [], app = express();
  const transport = async (url, options) => {
    calls.push({ url, ...options });
    if (changes.transport) return changes.transport(url, options, data);
    if (url.pathname.startsWith('/metadata/')) return stream(JSON.stringify(data));
    if (url.pathname === '/advancedsearch.php') return stream(JSON.stringify({ response: { docs: [data.metadata, { identifier: 'no-license', title: 'No license' }] } }));
    const { range } = options;
    return stream(Buffer.alloc(range.end - range.start + 1, 42), 206, { 'content-length': String(range.end - range.start + 1), 'content-range': `bytes ${range.start}-${range.end}/${range.total}` });
  };
  mountPublicReading(app, { now: () => clock, transport,
    requireAuth(req, res, next) { if (!req.headers.authorization) return res.sendStatus(401); req.auth = { accountId: req.headers.authorization }; next(); },
    originCheck(req, res, next) { if (req.headers.origin !== 'https://site.test') return res.sendStatus(403); next(); },
  });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const post = (action, body, headers = {}) => fetch(`http://127.0.0.1:${server.address().port}/reading-public/${action}`, { method: 'POST', headers: {
    origin: 'https://site.test', authorization: owner, 'x-streamio-account': owner, 'content-type': 'application/json', ...headers,
  }, body: JSON.stringify(body) });
  const inspect = async () => { const r = await post('inspect', { id }); assert.equal(r.status, 200); return r.json(); };
  return { post, inspect, calls, setData(value) { data = value; }, tick(value) { clock += value; } };
}
test('accepts explicit CC/PD declarations and narrow HTTPS hosts; fails closed on restrictions', () => {
  assert.equal(publicLicense('http://creativecommons.org/licenses/by-nc-sa/3.0/').label, 'CC BY-NC-SA 3.0');
  for (const url of ['https://creativecommons.org.evil/licenses/by/4.0/', 'https://creativecommons.org@evil.test/licenses/by/4.0/', 'https://creativecommons.org/licenses/by/4.0/?x=1', 'https://other.test/publicdomain/mark/1.0/', '', null]) assert.equal(publicLicense(url), null);
  assert.ok(allowedArchiveUrl('https://ia800100.us.archive.org/2/items/item/file.pdf'));
  for (const url of ['http://archive.org/a', 'https://archive.org.evil.test/a', 'https://127.0.0.1/a', 'https://u:p@archive.org/a', 'https://archive.org:4433/a', 'https://ia.test.archive.org/a']) assert.equal(allowedArchiveUrl(url), null);
  for (const patch of [{ is_dark: true }, { is_restricted: true }, { server: '169.254.169.254' }, { dir: '/2/items/other' }, { metadata: { ...fixture().metadata, 'access-restricted-item': 'true' } }, { metadata: { ...fixture().metadata, collection: ['texts', 'inlibrary'] } }, { metadata: { ...fixture().metadata, licenseurl: undefined } }]) assert.throws(() => archiveManifest(id, { ...fixture(), ...patch }));
  const data = fixture(); data.files.push({ name: '../secret.pdf', size: '16', sha1: '2'.repeat(40) }, { name: 'hidden.pdf', size: '16', sha1: '2'.repeat(40), private: 'true' });
  assert.equal(archiveManifest(id, data).files.length, 2);
});
test('all public operations authenticate, check origin, and bind the expected account before upstream activity', async t => {
  const h = await harness(t);
  assert.equal((await h.post('inspect', { id }, { authorization: '' })).status, 401);
  assert.equal((await h.post('inspect', { id }, { origin: 'https://other.test' })).status, 403);
  assert.equal((await h.post('inspect', { id }, { 'x-streamio-account': other })).status, 409);
  assert.equal(h.calls.length, 0);
  const entry = await h.inspect();
  assert.equal((await h.post('range', { token: entry.token, name: 'test.pdf', start: 0, length: 8 }, { authorization: other, 'x-streamio-account': other })).status, 410);
  assert.equal(h.calls.length, 1);
});
test('search escapes query syntax, filters licenses, and does not claim file availability', async t => {
  const h = await harness(t);
  const response = await h.post('search', { query: 'title:"Moon" OR *:*', kind: 'manga' });
  assert.equal(response.status, 200);
  const result = await response.json(); assert.equal(result.items.length, 1); assert.equal(result.items[0].files, undefined);
  const q = h.calls[0].url.searchParams.get('q'); assert.ok(q.includes('title:("title" AND "Moon" AND "OR")')); assert.ok(q.includes('subject:manga'));
});
test('ranges are bounded exact bytes from the metadata-declared host, with no caller URL', async t => {
  const h = await harness(t), entry = await h.inspect();
  for (const args of [{ name: '../secret' }, { start: -1 }, { start: 16 }, { length: PUBLIC_READING_LIMITS.range + 1 }, { length: 0 }, { length: 17 }]) {
    assert.equal((await h.post('range', { token: entry.token, name: 'test.pdf', start: 0, length: 8, ...args })).status, 400);
  }
  const response = await h.post('range', { token: entry.token, name: 'test.pdf', start: 4, length: 8, url: 'https://evil.test' });
  assert.equal(response.status, 200); assert.equal((await response.arrayBuffer()).byteLength, 8);
  const call = h.calls.at(-1); assert.equal(call.url.href, 'https://ia800100.us.archive.org/2/items/licensed-fixture/test.pdf'); assert.equal(call.range.header, 'bytes=4-11');
});
test('expired and changed/restricted editions cannot continue downloading', async t => {
  const h = await harness(t), entry = await h.inspect();
  const changed = fixture(); changed.metadata['access-restricted-item'] = 'true'; h.setData(changed); h.tick(61000);
  assert.equal((await h.post('range', { token: entry.token, name: 'test.pdf', start: 0, length: 8 })).status, 422);
  h.setData(fixture()); const fresh = await h.inspect(); const altered = fixture(); altered.files[0].sha1 = 'f'.repeat(40); h.setData(altered);
  assert.equal((await h.post('refresh', { token: fresh.token })).status, 409);
  h.setData(fixture()); const latest = await h.inspect(); h.tick(PUBLIC_READING_LIMITS.lifetime + 1);
  assert.equal((await h.post('range', { token: latest.token, name: 'test.pdf', start: 0, length: 8 })).status, 410);
});
test('redirects, ignored ranges, wrong ranges, and truncated streams are rejected', async t => {
  for (const kind of ['redirect', 'full', 'range', 'truncated', 'oversized']) {
    const h = await harness(t, { transport: async (url, { range }, data) => {
      if (url.pathname.startsWith('/metadata/')) return stream(JSON.stringify(data));
      if (kind === 'redirect') return stream('', 302, { location: 'http://127.0.0.1/private' });
      return stream(Buffer.alloc(kind === 'truncated' ? 4 : kind === 'oversized' ? 9 : 8), kind === 'full' ? 200 : 206,
        { 'content-range': kind === 'range' ? 'bytes 0-7/9999' : `bytes ${range.start}-${range.end}/${range.total}` });
    } });
    const entry = await h.inspect();
    assert.equal((await h.post('range', { token: entry.token, name: 'test.pdf', start: 0, length: 8 })).status, 502, kind);
    assert.equal(h.calls.length, 2, 'no redirect is followed');
  }
});
test('request-body, file, and session bandwidth limits apply before further upstream work', async t => {
  const h = await harness(t);
  assert.equal((await h.post('inspect', { id: '../secret' })).status, 400);
  assert.equal((await h.post('search', { query: 'x'.repeat(5000), kind: 'books' })).status, 413);
  assert.equal(h.calls.length, 0);
  const data = fixture(); data.files[0].size = String(80 * 1024 * 1024); h.setData(data);
  const entry = await h.inspect();
  for (let i = 0; i < 20; i++) {
    const response = await h.post('range', { token: entry.token, name: 'test.pdf', start: 0, length: PUBLIC_READING_LIMITS.range });
    assert.equal(response.status, 200); await response.arrayBuffer();
  }
  const before = h.calls.length;
  assert.equal((await h.post('range', { token: entry.token, name: 'test.pdf', start: 0, length: 1 })).status, 429);
  assert.equal(h.calls.length, before);
});
test('only one upstream operation may run per account', async t => {
  let entered, release;
  const started = new Promise(resolve => { entered = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  const h = await harness(t, { transport: async (_url, _options, data) => { entered(); await wait; return stream(JSON.stringify(data)); } });
  const pending = h.post('inspect', { id }); await started;
  assert.equal((await h.post('inspect', { id })).status, 429); release();
  assert.equal((await pending).status, 200); assert.equal(h.calls.length, 1);
});
