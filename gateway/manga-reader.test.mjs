// Synthetic metadata and image-byte fixtures only. No real library or chapter downloads.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import { createKomgaReader, mountMangaReader, MangaReaderError, createPinnedReaderTransport } from './integrations/manga-reader.mjs';

const account = (name) => createHash('sha256').update(name).digest('hex');
const A = account('reader-a');
const B = account('reader-b');
const ORIGIN = 'https://sahilo.example';
test('shared reader transport rejects unsafe literal targets before opening a socket', async () => {
  const transport = createPinnedReaderTransport(false);
  for (const url of ['http://public.example/', 'https://127.0.0.1/', 'https://169.254.169.254/',
    'https://[::1]/', 'https://user:password@public.example/', 'https://public.example/#fragment']) {
    await assert.rejects(() => transport(url, { method: 'GET', headers: new Headers() }),
      error => error instanceof MangaReaderError && error.code === 'reader_failed');
  }
});
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jzZkAAAAASUVORK5CYII=', 'base64');
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', ...headers },
});
const page = (content, number = 0, last = true) => ({ content, number, last });
const upstreamBook = (who, extra = {}) => ({
  id: 'book_1', seriesId: 'series_1', name: 'Synthetic book', number: 1,
  metadata: { title: 'Fixture chapter', number: '1' },
  media: { status: 'READY', pagesCount: 3 },
  readProgress: { page: who === B ? 2 : 1, completed: false },
  url: '/PRIVATE/SERVER/PATH', fileHash: 'private-file-hash', libraryId: 'private-library-id',
  ...extra,
});
function fixture(options = {}) {
  const calls = [];
  const saved = new Map();
  const authorizations = [];
  const fetchImpl = async (url, init) => {
    const parsed = new URL(url);
    const credential = init.headers.get('x-api-key');
    const who = credential === 'synthetic-key-a' ? A : B;
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url: parsed, init, who, body });
    if (parsed.pathname === '/komga/api/v1/series/list') {
      return json(page([{ id: 'series_1', metadata: { title: 'Fixture series', summary: 'Only a test.' }, url: '/private' }], Number(parsed.searchParams.get('page'))));
    }
    if (parsed.pathname === '/komga/api/v1/books/list') return json(page([upstreamBook(who)], Number(parsed.searchParams.get('page'))));
    if (parsed.pathname === '/komga/api/v1/books/book_1') return json(upstreamBook(who, saved.has(who) ? { readProgress: saved.get(who) } : {}));
    if (parsed.pathname.startsWith('/komga/api/v1/books/book_1/pages/')) {
      return new Response(PNG, { headers: { 'content-type': 'image/png', 'set-cookie': 'do-not-forward=secret' } });
    }
    if (parsed.pathname === '/komga/api/v1/books/book_1/read-progress' && init.method === 'PATCH') {
      saved.set(who, body);
      return new Response(null, { status: 204 });
    }
    return json({ secret: 'never expose upstream failure' }, 404);
  };
  const reader = createKomgaReader({
    baseUrl: 'https://library.example/komga',
    authorizationFor: (who) => {
      authorizations.push(who);
      return who === A ? { 'X-API-Key': 'synthetic-key-a' } : who === B ? { 'X-API-Key': 'synthetic-key-b' } : null;
    },
    fetchImpl, ...options,
  });
  return { reader, calls, saved, authorizations };
}
const errorCode = (code) => (error) => error instanceof MangaReaderError && error.code === code;
async function listen(server) {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return `http://127.0.0.1:${server.address().port}`;
}
const close = (server) => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
async function routes({ reader, originCheck = (req, res, next) => req.get('origin') === ORIGIN
  ? next() : res.status(403).json({ error: 'Request origin rejected.' }) } = {}) {
  const app = express();
  app.use((req, _res, next) => {
    if (req.get('x-test-account')) req.auth = { accountId: req.get('x-test-account'), username: req.get('x-test-name') || 'renamable' };
    next();
  });
  mountMangaReader(app, { reader, originCheck });
  const server = createServer(app);
  const url = await listen(server);
  return {
    close: () => close(server),
    async call(path, { who = A, method = 'GET', body, rawBody, headers = {}, origin = ORIGIN } = {}) {
      const response = await fetch(url + '/manga/api/reader' + path, {
        method, headers: { ...(who ? { 'x-test-account': who } : {}), ...(origin ? { origin } : {}),
          ...(body !== undefined || rawBody !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
        ...(rawBody != null || body !== undefined ? { body: rawBody ?? JSON.stringify(body) } : {}),
        redirect: 'manual',
      });
      return { status: response.status, headers: response.headers,
        body: response.headers.get('content-type')?.includes('application/json')
          ? await response.json() : Buffer.from(await response.arrayBuffer()) };
    },
  };
}

test('adapter uses the current Komga list API and normalizes one-based pagination', async () => {
  const { reader, calls } = fixture();
  assert.deepEqual(await reader.status(A), { available: true, source: 'komga', name: 'My authorized library' });
  const series = await reader.series(A, { q: 'title & text', page: 2 });
  assert.deepEqual(series, { items: [{ id: 'series_1', title: 'Fixture series', description: 'Only a test.' }], page: 2, hasNextPage: false });
  const books = await reader.books(A, 'series_1', { page: 2 });
  assert.equal(books.page, 2);
  assert.equal(books.items[0].pageCount, 3);
  assert.deepEqual(calls[1].body, { fullTextSearch: 'title & text' });
  assert.equal(calls[1].url.searchParams.get('page'), '1');
  assert.equal(calls[1].url.searchParams.get('size'), '24');
  assert.equal(calls[1].init.method, 'POST');
  assert.deepEqual(calls[2].body, { condition: { seriesId: { operator: 'is', value: 'series_1' } } });
  assert.equal(calls[2].url.pathname, '/komga/api/v1/books/list');
  for (const call of calls) {
    assert.equal(call.init.redirect, 'manual');
    assert.equal(call.init.credentials, 'omit');
    assert.equal(call.init.cache, 'no-store');
    assert.equal(call.init.headers.get('x-api-key'), 'synthetic-key-a');
  }
  assert.ok(!JSON.stringify(books).includes('/PRIVATE'));
  assert.ok(!JSON.stringify(books).includes('fileHash'));
});

test('read progress and every page fetch use only the stable account mapping', async () => {
  const { reader, calls, authorizations } = fixture();
  assert.equal((await reader.book(A, 'book_1')).page, 1);
  assert.equal((await reader.book(B, 'book_1')).page, 2);
  const saved = await reader.progress(A, 'book_1', { page: 3, completed: true });
  assert.equal(saved.page, 3);
  assert.equal(saved.completed, true);
  assert.equal((await reader.book(B, 'book_1')).completed, false);
  assert.equal((await reader.book(B, 'book_1')).page, 2);
  const image = await reader.page(A, 'book_1', 3);
  assert.deepEqual(image.bytes, PNG);
  assert.equal(image.contentType, 'image/png');
  const imageCall = calls.at(-1);
  assert.equal(imageCall.url.pathname, '/komga/api/v1/books/book_1/pages/3');
  assert.equal(imageCall.url.searchParams.get('zero_based'), 'false');
  assert.equal(imageCall.url.searchParams.get('convert'), 'jpeg');
  assert.equal(authorizations.length, calls.length);
  assert.ok(authorizations.every((who) => who === A || who === B));
  assert.ok(!JSON.stringify(saved).includes('synthetic-key'));
});

test('missing mapping is unavailable and never sends upstream requests', async () => {
  const { reader, calls } = fixture();
  assert.deepEqual(await reader.status(account('unconfigured')), {
    available: false, source: 'komga', name: 'My authorized library', code: 'reader_setup_required',
  });
  await assert.rejects(reader.book(account('unconfigured'), 'book_1'), errorCode('reader_setup_required'));
  assert.equal(calls.length, 0);
});

test('trusted deployment URL validation rejects unsafe targets, credentials and path tricks', () => {
  for (const baseUrl of ['http://library.example', 'https://admin:password@library.example', 'https://library.example/?key=secret',
    'https://library.example/#fragment', 'https://127.0.0.1', 'https://[::1]', 'https://10.1.2.3', 'https://169.254.169.254',
    'https://100.64.1.1', 'https://198.18.1.1', 'https://localhost', 'https://internal.lan', 'https://library.example./',
    'https://library.example/%2fother', 'https://library.example/a\\b', 'http://localhost:25600']) {
    assert.throws(() => fixture({ baseUrl }), { name: 'TypeError' }, baseUrl);
  }
  assert.throws(() => fixture({ baseUrl: 'http://10.0.0.1', allowLocalhostHttp: true }), { name: 'TypeError' });
  assert.doesNotThrow(() => fixture({ baseUrl: 'http://127.0.0.1:25600', allowLocalhostHttp: true }));
  assert.throws(() => fixture({ authorizationFor: undefined }), { name: 'TypeError' });
  assert.throws(() => fixture({ maxImageBytes: 100 * 1024 * 1024 }), { name: 'TypeError' });
});

test('rejects invalid IDs, identity, pagination, queries and progress before forwarding', async () => {
  const { reader, calls } = fixture();
  for (const invalid of ['../private', 'http://x', 'a/b', 'a%2fb', 'a?x=1', 'a#b', 'x'.repeat(129), 1])
    await assert.rejects(reader.book(A, invalid), errorCode('reader_invalid_request'));
  for (const invalid of ['username', '', null, 'A'.repeat(64)])
    await assert.rejects(reader.book(invalid, 'book_1'), errorCode('reader_auth_required'));
  for (const invalid of [0, -1, 1.1, 10001, '1e1', '01', ['1'], null])
    await assert.rejects(reader.series(A, { page: invalid }), errorCode('reader_invalid_request'));
  for (const q of [[], {}, 'a'.repeat(101), 'a\nb'])
    await assert.rejects(reader.series(A, { q }), errorCode('reader_invalid_request'));
  for (const progress of [null, [], {}, { page: 1 }, { page: '1', completed: false },
    { page: 1, completed: false, accountId: B }, { page: 1, completed: 'false' }])
    await assert.rejects(reader.progress(A, 'book_1', progress), errorCode('reader_invalid_body'));
  assert.equal(calls.length, 0);
});

test('out-of-range pages and progress never request image bytes or write', async () => {
  const { reader, calls } = fixture();
  await assert.rejects(reader.page(A, 'book_1', 4), errorCode('reader_not_found'));
  await assert.rejects(reader.progress(A, 'book_1', { page: 4, completed: false }), errorCode('reader_invalid_request'));
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.url.pathname.endsWith('/books/book_1') && call.init.method === 'GET'));
});

test('upstream errors, redirects and credential errors are sanitized', async () => {
  for (const [status, code] of [[401, 'reader_forbidden'], [403, 'reader_forbidden'], [404, 'reader_not_found'],
    [429, 'reader_busy'], [500, 'reader_failed'], [302, 'reader_failed']]) {
    const { reader } = fixture({ fetchImpl: async () => json({ secret: 'upstream-private-secret' }, status,
      { location: 'http://169.254.169.254', 'set-cookie': 'session=secret' }) });
    await assert.rejects(reader.book(A, 'book_1'), (error) => errorCode(code)(error) && !String(error).includes('private'));
  }
  for (const authorization of [{ 'X-API-Key': 'key', host: 'other.example' }, { cookie: 'session=secret' },
    { Authorization: 'Bearer secret' }, { 'X-API-Key': 'x'.repeat(4097) }, {}]) {
    const { reader, calls } = fixture({ authorizationFor: () => authorization });
    await assert.rejects(reader.book(A, 'book_1'), errorCode('reader_failed'));
    assert.equal(calls.length, 0);
  }
  const { reader } = fixture({ authorizationFor: () => { throw Error('credential-store-secret'); } });
  await assert.rejects(reader.book(A, 'book_1'), errorCode('reader_failed'));
});

test('Basic credentials are request-scoped and never returned', async () => {
  let seen;
  const { reader } = fixture({ authorizationFor: () => ({ Authorization: 'Basic dGVzdDpmaXh0dXJl' }),
    fetchImpl: async (_url, init) => { seen = init.headers; return json(upstreamBook(A)); } });
  const result = await reader.book(A, 'book_1');
  assert.equal(seen.get('authorization'), 'Basic dGVzdDpmaXh0dXJl');
  assert.ok(!JSON.stringify(result).includes('Basic'));
});

test('bounds JSON response bytes and rejects wrong content types or invalid schema', async () => {
  for (const response of [
    () => new Response('<html>secret</html>', { headers: { 'content-type': 'text/html' } }),
    () => json({ padding: 'x'.repeat(2000) }),
    () => json(upstreamBook(A), 200, { 'content-length': '99999999' }),
    () => json(upstreamBook(A, { id: 'other_id' })),
    () => json(upstreamBook(A, { media: { status: 'READY', pagesCount: 10001 } })),
    () => json(upstreamBook(A, { media: { status: 'UNKNOWN', pagesCount: 3 } })),
    () => new Response('{invalid', { headers: { 'content-type': 'application/json' } }),
  ]) {
    const { reader } = fixture({ maxJsonBytes: 1024, fetchImpl: async () => response() });
    await assert.rejects(reader.book(A, 'book_1'), errorCode('reader_failed'));
  }
  const { reader } = fixture({ fetchImpl: async () => json(page([upstreamBook(A, { seriesId: 'other-series' })])) });
  await assert.rejects(reader.books(A, 'series_1'), errorCode('reader_failed'));
});

test('rejects SVG, HTML, PDF, MIME spoofing and oversized page streams', async () => {
  for (const [bytes, type, extraHeaders] of [
    [Buffer.from('<svg><script>secret</script></svg>'), 'image/svg+xml'],
    [Buffer.from('<html>secret</html>'), 'text/html'],
    [Buffer.from('%PDF-fixture'), 'application/pdf'],
    [Buffer.from('<html>secret</html>'), 'image/png'],
    [PNG, 'image/png', { 'content-length': '99999999' }],
    [Buffer.concat([PNG, Buffer.alloc(200)]), 'image/png'],
  ]) {
    const { reader } = fixture({ maxImageBytes: 100,
      fetchImpl: async (url) => url.includes('/pages/')
        ? new Response(bytes, { headers: { 'content-type': type, ...extraHeaders } }) : json(upstreamBook(A)),
    });
    await assert.rejects(reader.page(A, 'book_1', 1), errorCode('reader_failed'));
  }
});

test('timeouts cover auth, headers and response bodies, with bounded concurrency', async () => {
  const hanging = () => new Promise(() => {});
  for (const options of [
    { authorizationFor: hanging },
    { fetchImpl: hanging },
    { fetchImpl: async () => new Response(new ReadableStream({ start() {} }), { headers: { 'content-type': 'application/json' } }) },
  ]) {
    const { reader } = fixture({ timeoutMs: 15, ...options });
    await assert.rejects(reader.book(A, 'book_1'), errorCode('reader_failed'));
  }
  const { reader } = fixture({ timeoutMs: 25, maxInFlight: 1, fetchImpl: hanging });
  const pending = reader.book(A, 'book_1');
  await assert.rejects(reader.book(B, 'book_1'), errorCode('reader_busy'));
  await assert.rejects(pending, errorCode('reader_failed'));
});

test('default mounting requires stable auth and reports setup honestly', async (t) => {
  const app = await routes(); t.after(app.close);
  for (const who of [null, 'username', 'x'.repeat(64)]) {
    const response = await app.call('/status', { who });
    assert.equal(response.status, 401);
  }
  const status = await app.call('/status');
  assert.equal(status.status, 200);
  assert.deepEqual(status.body, { source: 'komga', name: 'My authorized library', available: false, code: 'reader_setup_required' });
  for (const path of ['/series', '/series/series_1/books', '/books/book_1', '/books/book_1/pages/1']) {
    const response = await app.call(path);
    assert.equal(response.status, 503);
    assert.equal(response.body.code, 'reader_setup_required');
  }
});

test('mounted reader serves raster bytes privately and preserves progress ownership across renames', async (t) => {
  const { reader, calls } = fixture();
  const app = await routes({ reader }); t.after(app.close);
  const result = await app.call('/books/book_1/pages/1');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, PNG);
  assert.match(result.headers.get('content-type'), /^image\/png/);
  assert.equal(result.headers.get('cache-control'), 'private, no-store');
  assert.equal(result.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(result.headers.get('set-cookie'), null);
  const saved = await app.call('/books/book_1/progress', { method: 'POST', body: { page: 3, completed: true } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.page, 3);
  const renamed = await app.call('/books/book_1', { headers: { 'x-test-name': 'new-name' } });
  assert.equal(renamed.body.page, 3);
  const other = await app.call('/books/book_1', { who: B, headers: { 'x-test-name': 'new-name' } });
  assert.equal(other.body.page, 2);
  assert.equal(other.body.completed, false);
  const before = calls.length;
  const unauthorized = await app.call('/books/book_1/pages/1', { who: account('no-access') });
  assert.equal(unauthorized.status, 503);
  assert.equal(calls.length, before);
});

test('origin, body and parameter checks precede adapter calls; malformed JSON stays generic', async (t) => {
  const { reader, calls } = fixture();
  const app = await routes({ reader }); t.after(app.close);
  for (const origin of [null, 'https://evil.example']) {
    assert.equal((await app.call('/books/book_1/progress', { method: 'POST', origin, body: { page: 1, completed: false } })).status, 403);
  }
  for (const options of [
    { body: { page: 1, completed: false }, headers: { 'content-type': 'text/plain' } },
    { rawBody: '{"page":1,secret' }, { rawBody: '"primitive"' },
    { body: { page: 1, completed: false, accountId: B } },
    { rawBody: JSON.stringify({ page: 1, completed: false, padding: 'secret'.repeat(1000) }) },
    { body: { page: 1, completed: false }, headers: { 'content-encoding': 'gzip' } },
  ]) {
    const result = await app.call('/books/book_1/progress', { method: 'POST', ...options });
    assert.equal(result.status, 400);
    assert.ok(!JSON.stringify(result.body).includes('secret'));
  }
  for (const path of ['/series?page=1&page=2', '/series?q=a&q=b', '/books/a%2Fb', '/books/book_1/pages/0', '/series/series_1/books?page=01'])
    assert.equal((await app.call(path)).status, 400);
  for (const site of ['cross-site', 'same-site'])
    assert.equal((await app.call('/status', { headers: { 'sec-fetch-site': site } })).status, 403);
  assert.equal(calls.length, 0);
});

test('progress fails closed if deployment omits originCheck', async (t) => {
  const { reader, calls } = fixture();
  const app = await routes({ reader, originCheck: null }); t.after(app.close);
  const result = await app.call('/books/book_1/progress', { method: 'POST', body: { page: 1, completed: false } });
  assert.equal(result.status, 403);
  assert.equal(calls.length, 0);
});

test('asynchronous native response conversion rejects invalid status without crashing or retaining capacity', async t => {
  const incoming = [];
  t.mock.method(https, 'request', (_url, _options, callback) => {
    const request = new EventEmitter();
    request.end = () => setImmediate(() => {
      const response = new PassThrough();
      response.statusCode = incoming.length ? 200 : 600;
      response.headers = { 'content-type': 'application/json' };
      incoming.push(response);
      callback(response);
      response.end(JSON.stringify({ ...page([]), privateDetail: 'upstream-secret' }));
    });
    return request;
  });
  // Only enable the provider adapter after its native transport has been mocked.
  const savedAccess = process.env.SAHILO_ALLOW_REMOTE;
  process.env.SAHILO_ALLOW_REMOTE = '1';
  t.after(() => {
    if (savedAccess === undefined) delete process.env.SAHILO_ALLOW_REMOTE;
    else process.env.SAHILO_ALLOW_REMOTE = savedAccess;
  });
  const { reader } = fixture({ fetchImpl: undefined, maxInFlight: 1, timeoutMs: 200 });
  await assert.rejects(reader.series(A), e => e instanceof MangaReaderError &&
    e.code === 'reader_failed' && e.message === 'reader_failed');
  assert.equal(incoming[0].destroyed, true);
  assert.deepEqual((await reader.series(A)).items, []);
  assert.equal(incoming.length, 2);
});

test('native transport runs only against explicit loopback fixture and never follows redirects', async (t) => {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({ path: req.url, key: req.headers['x-api-key'] });
    if (req.url.includes('redirect')) { res.writeHead(302, { location: '/secret' }); return res.end(); }
    if (req.url.includes('/pages/')) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG); }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(upstreamBook(A)));
  });
  const baseUrl = await listen(server); t.after(() => close(server));
  const reader = createKomgaReader({ baseUrl, allowLocalhostHttp: true, authorizationFor: () => ({ 'X-API-Key': 'synthetic-only' }) });
  assert.deepEqual((await reader.page(A, 'book_1', 1)).bytes, PNG);
  await assert.rejects(reader.book(A, 'redirect'), errorCode('reader_failed'));
  assert.equal(requests.length, 3);
  assert.ok(requests.every((request) => request.key === 'synthetic-only'));
  assert.ok(!requests.some((request) => request.path === '/secret'));
});

test('next and previous books use the current account and must stay in the same series', async () => {
  const seen = [];
  const { reader } = fixture({ fetchImpl: async (url, init) => {
    seen.push({url, key:init.headers.get('x-api-key')});
    if (url.endsWith('/book_1/previous')) return json({}, 404);
    if (url.endsWith('/book_1/next')) return json(upstreamBook(A, { id:'book_2',metadata:{title:'Next chapter'},number:2 }));
    return json(upstreamBook(A));
  } });
  const neighbors = await reader.neighbors(A,'book_1'); assert.equal(neighbors.previous,null); assert.equal(neighbors.next.id,'book_2');
  assert(seen.every(call=>call.key==='synthetic-key-a'));
  const wrong = fixture({fetchImpl: async url=>json(upstreamBook(A,url.endsWith('/previous')?{id:'different',seriesId:'other_series'}:{}))});
  await assert.rejects(wrong.reader.neighbors(A,'book_1'), errorCode('reader_failed'));
});

test('CBZ download concurrency is bounded and slots release after completion', async () => {
  const waiting = [];
  const reader = { download: () => new Promise(resolve => waiting.push(resolve)) };
  const f = await routes({reader});
  const pending1 = f.call('/books/book_1/download');
  const pending2 = f.call('/books/book_1/download');
  try {
    for (let i=0; i<100 && waiting.length<2; i++) await new Promise(r=>setTimeout(r,5));
    assert.equal(waiting.length,2);
    const busy=await f.call('/books/book_1/download');
    assert.equal(busy.status,503); assert.equal(busy.body.code,'reader_busy');
    for (const resolve of waiting.splice(0)) resolve({bytes:Buffer.from('504b0304000000','hex'),filename:'test.cbz'});
    assert.equal((await pending1).status,200); assert.equal((await pending2).status,200);
    const again=f.call('/books/book_1/download');
    for(let i=0;i<100&&!waiting.length;i++)await new Promise(r=>setTimeout(r,5));
    assert.equal(waiting.length,1);waiting[0]({bytes:Buffer.from('504b0304000000','hex'),filename:'test.cbz'});
    assert.equal((await again).status,200);
  } finally {for(const resolve of waiting)resolve({bytes:Buffer.from('504b0304000000','hex'),filename:'test.cbz'});await f.close();}
});
