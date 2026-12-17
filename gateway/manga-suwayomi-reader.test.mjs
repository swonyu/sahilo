// Synthetic provider responses. Real pinned-runtime acceptance is a separate fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { syncBuiltinESMExports } from 'node:module';
import { createSuwayomiReader } from './integrations/manga-suwayomi-reader.mjs';
import { createReaderProgress } from './integrations/manga-reader-progress.mjs';
import { createConnectedMangaReader } from './integrations/manga-connected-readers.mjs';
import { MangaReaderError } from './integrations/manga-reader.mjs';

const withProgress = options => { const raw = createSuwayomiReader(options); return createReaderProgress({ reader: raw, dataDirectory: options.dataDirectory, localOnly: true }); };
const A = 'a'.repeat(64), B = 'b'.repeat(64);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jzZkAAAAASUVORK5CYII=', 'base64');
const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const chapter = (id = 1, more = {}) => ({ id, mangaId: 1, name: 'Original test chapter', sourceOrder: id,
  pageCount: 3, chapterNumber: id, lastPageRead: 2, isRead: true, ...more });
const connection = nodes => ({ nodes, pageInfo: { hasNextPage: false } });
const error = code => e => e instanceof MangaReaderError && e.code === code && e.message === code;
async function fixture(t, overrides = {}) {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'streamio-suwayomi-'));
  t.after(() => rm(dataDirectory, { recursive: true, force: true }));
  const calls = [], logs = [];
  let credential = { Authorization: 'Basic Zml4dHVyZTpmaXh0dXJl' };
  const options = { baseUrl: 'https://library.example/suwayomi', accountId: A, approvedMangaIds: [1],
    pagePreparationApproved: true, dataDirectory, authorizationFor: () => credential,
    logger: { info: value => logs.push(value), warn: value => logs.push(value) },
    fetchImpl: async (url, init) => {
      const body = init.body && JSON.parse(init.body);
      calls.push({ url, body, init });
      if (!body) return new Response(PNG, { headers: { 'content-type': 'image/png', 'set-cookie': 'private-cookie' } });
      const q = body.query;
      if (q.includes('query ReaderSeries')) return json({ data: { mangas: connection([{ id: 1, title: 'Original comic', description: '<b>عربي</b>', inLibrary: true }]) } });
      if (q.includes('query ReaderManga')) return json({ data: { manga: connection([{ id: 1, title: 'Original comic', inLibrary: true }]) } });
      if (q.includes('query ReaderChapter(')) return json({ data: { chapter: connection([chapter(body.variables.id)]) } });
      if (q.includes('query ReaderChapters(')) return json({ data: { chapters: connection([chapter(1, { pageCount: -1 }), chapter(2)]) } });
      if (q.includes('mutation ReaderPages')) return json({ data: { fetchChapterPages: {
        chapter: chapter(body.variables.id), pages: [0, 1, 2].map(n => `/api/v1/manga/1/chapter/${body.variables.id}/page/${n}`),
      } } });
      if (q.includes('query ReaderFirstChapter')) return json({ data: { chapters: connection([chapter(1, { pageCount: -1 })]) } });
      if (q.includes('query ReaderNeighbors')) return json({ data: { previous: connection([]), next: connection([chapter(2)]) } });
      throw new Error('Unexpected fixture request');
    }, ...overrides };
  return { options, reader: withProgress(options), calls, logs, revoke: () => { credential = null; } };
}

test('requires reviewed single-account configuration and explicit page preparation', async t => {
  const { options } = await fixture(t);
  for (const override of [{ accountId: '' }, { approvedMangaIds: [] }, { approvedMangaIds: [1, 1] },
    { pagePreparationApproved: false }, { maxInFlight: 10 }, { requestsPerMinute: 0 },
    { authorizationFor: null }]) assert.throws(() => createSuwayomiReader({ ...options, ...override }));
  for (const baseUrl of ['http://library.example', 'https://127.0.0.1', 'https://169.254.169.254',
    'https://library.local', 'https://user:pass@library.example', 'https://library.example/?key=x'])
    assert.throws(() => createSuwayomiReader({ ...options, baseUrl }));
});
test('rejects wrong accounts before transport and hides private upstream progress', async t => {
  const { reader, calls } = await fixture(t);
  for (const run of [() => reader.status(B), () => reader.series(B), () => reader.book(B, '1'),
    () => reader.page(B, '1', 1), () => reader.progress(B, '1', { page: 2, completed: false })])
    await assert.rejects(run, error('reader_forbidden'));
  assert.equal(calls.length, 0);
  const item = await reader.book(A, '1');
  assert.equal(item.page, 1); assert.equal(item.completed, false);
  assert.equal(item.lastPageRead, undefined); assert.equal(item.isRead, undefined);
});
test('filters approved library IDs, paginates and preserves Arabic text', async t => {
  const { reader, calls } = await fixture(t);
  const result = await reader.series(A, { q: 'عربي', page: 2 });
  assert.equal(result.items[0].description, 'عربي');
  assert.deepEqual(calls[0].body.variables, { filter: { id: { in: [1] }, title: { includesInsensitive: 'عربي' } }, offset: 24 });
  await assert.rejects(() => reader.books(A, '999'), error('reader_not_found'));
  assert.equal(calls.length, 1);
});
test('prepares unknown chapters without inventing counts; navigates neighboring chapters', async t => {
  const { reader, calls } = await fixture(t);
  const result = await reader.books(A, '1');
  assert.deepEqual(result.items.map(x => x.pageCount), [3, 3]);
  assert.equal(calls.filter(x => x.body?.query.includes('mutation ReaderPages')).length, 1);
  assert.equal((await reader.neighbors(A, '1')).next.id, '2');
  const variables = calls.find(x => x.body?.query.includes('query ReaderNeighbors')).body.variables;
  assert.deepEqual(variables.after.or[1], { sourceOrder: { equalTo: 1 }, id: { greaterThan: 1 } });
});
test('returns bounded page bytes with upstream progress explicitly disabled', async t => {
  const { reader, calls } = await fixture(t);
  const result = await reader.page(A, '1', 2);
  assert.equal(result.contentType, 'image/png'); assert.deepEqual(result.bytes, PNG);
  assert.equal(calls.at(-1).url, 'https://library.example/suwayomi/api/v1/manga/1/chapter/1/page/1?updateProgress=false');
  assert.equal(Object.hasOwn(result, 'headers'), false);
  assert.equal(calls.at(-1).init.redirect, 'manual');
  await assert.rejects(() => reader.page(A, '1', 4), error('reader_not_found'));
});
test('saves exact local position, resumes after recreation and makes no upstream progress mutation', async t => {
  const { reader, options, calls } = await fixture(t);
  const position = { offset: 0.42, mode: 'webtoon', direction: 'rtl', fit: 'width' };
  const saved = await reader.progress(A, '1', { page: 2, completed: false, position });
  assert.deepEqual(saved.position, position);
  const reopened = withProgress(options);
  const resume = await reopened.resume(A, '1');
  assert.equal(resume.book.page, 2); assert.deepEqual(resume.book.position, position);
  assert.equal((await reopened.continue(A)).items[0].id, '1');
  assert.equal(calls.some(x => x.body?.query.includes('mutation')), false);
  const separate = withProgress({ ...options, baseUrl: 'https://different.example' });
  assert.equal((await separate.book(A, '1')).page, 1);
});
test('revoked credentials reject even after warming page-list and resume caches', async t => {
  const { reader, calls, revoke } = await fixture(t);
  await reader.page(A, '1', 1);
  await reader.progress(A, '1', { page: 2, completed: false });
  const count = calls.length; revoke();
  await assert.rejects(() => reader.page(A, '1', 2), error('reader_setup_required'));
  await assert.rejects(() => reader.resume(A, '1'), error('reader_setup_required'));
  assert.equal(calls.length, count);
});
test('a removed allowlist title or deleted chapter does not poison Continue reading', async t => {
  const f = await fixture(t);
  await f.reader.progress(A, '1', { page: 2, completed: false });
  const removed = withProgress({ ...f.options, approvedMangaIds: [2] });
  assert.deepEqual((await removed.continue(A)).items, []);
  const deleted = withProgress({ ...f.options, fetchImpl: (url, init) =>
    JSON.parse(init.body).query.includes('query ReaderChapter(')
      ? json({ data: { chapter: connection([]) } }) : f.options.fetchImpl(url, init) });
  assert.deepEqual((await deleted.continue(A)).items, []);
  await assert.rejects(() => deleted.book(A, '1'), error('reader_not_found'));
});
test('first Read prepares one chapter only, even for a long series', async t => {
  const { reader, calls } = await fixture(t);
  assert.equal((await reader.resume(A, '1')).book.id, '1');
  assert.equal(calls.length, 3);
  assert.equal(calls.filter(call => call.body.query.includes('mutation ReaderPages')).length, 1);
  assert.equal(calls.some(call => call.body.query.includes('query ReaderChapters(')), false);
});
test('unavailable preparation preserves healthy chapters, pagination and the other neighbor', async t => {
  const f = await fixture(t);
  const reader = withProgress({ ...f.options, fetchImpl: (url, init) => {
    const { query, variables } = JSON.parse(init.body);
    if (query.includes('query ReaderChapters(')) {
      const nodes = Array.from({ length: Math.min(6, 1002 - variables.offset) }, (_, n) =>
        chapter(variables.offset + n + 1, variables.offset + n + 1 === 2 ? { pageCount: -1 } : {}));
      return json({ data: { chapters: { nodes, pageInfo: { hasNextPage: variables.offset + 6 < 1002 } } } });
    }
    if (query.includes('query ReaderNeighbors')) return json({ data: {
      previous: connection([chapter(2, { pageCount: -1 })]), next: connection([chapter(4)]),
    } });
    if (query.includes('mutation ReaderPages') && variables.id === 2)
      return json({ errors: [{ message: 'private upstream preparation failed' }] });
    return f.options.fetchImpl(url, init);
  } });
  const first = await reader.books(A, '1');
  assert.deepEqual(first.items.map(item => item.id), ['1', '3', '4', '5', '6']);
  assert.equal(first.incomplete, true); assert.equal(first.hasNextPage, true);
  assert.equal((await reader.books(A, '1', { page: 2 })).items[0].id, '7');
  const last = await reader.books(A, '1', { page: 167 });
  assert.deepEqual(last.items.map(item => item.id), ['997', '998', '999', '1000', '1001', '1002']);
  assert.equal(last.hasNextPage, false);
  const neighbors = await reader.neighbors(A, '3');
  assert.equal(neighbors.previous, null); assert.equal(neighbors.next.id, '4');
});
test('unavailable first chapter leaves later authorized chapters discoverable', async t => {
  const f = await fixture(t);
  const reader = withProgress({ ...f.options, fetchImpl: (url, init) => {
    const body = JSON.parse(init.body);
    return body.query.includes('mutation ReaderPages')
      ? json({ errors: [{ message: 'private upstream preparation failed' }] })
      : f.options.fetchImpl(url, init);
  } });
  assert.equal((await reader.resume(A, '1')).book, null);
  assert.deepEqual((await reader.books(A, '1')).items.map(item => item.id), ['2']);
});
test('a prepared chapter with no pages does not block healthy chapters', async t => {
  const f = await fixture(t);
  const reader = withProgress({ ...f.options, fetchImpl: (url, init) =>
    JSON.parse(init.body).query.includes('mutation ReaderPages')
      ? json({ data: { fetchChapterPages: { chapter: chapter(1, { pageCount: 0 }), pages: [] } } })
      : f.options.fetchImpl(url, init) });
  const result = await reader.books(A, '1');
  assert.deepEqual(result.items.map(item => item.id), ['2']); assert.equal(result.incomplete, true);
});
test('partial chapter handling still rejects revoked access and mismatched preparation identities', async t => {
  const f = await fixture(t);
  for (const response of [() => new Response(null, { status: 403 }),
    () => json({ data: { fetchChapterPages: { chapter: chapter(1, { mangaId: 2 }), pages: [] } } })]) {
    const reader = withProgress({ ...f.options, fetchImpl: (url, init) =>
      JSON.parse(init.body).query.includes('mutation ReaderPages') ? response() : f.options.fetchImpl(url, init) });
    await assert.rejects(() => reader.books(A, '1'), error(response().status === 403 ? 'reader_forbidden' : 'reader_failed'));
  }
});
test('native connected reader stores exact position once and keeps account access scoped', async t => {
  const f = await fixture(t);
  const raw = createSuwayomiReader(f.options);
  const connected = createConnectedMangaReader({ privateReader: raw,
    local: { book: async () => { throw new Error('Local provider must not run.'); }, continue: async () => ({ items: [] }) },
    registry: { list: async () => [] }, dataDirectory: f.options.dataDirectory });
  const seriesId = (await connected.series(A, { source: 'private' })).items[0].id;
  const first = await connected.resume(A, seriesId);
  assert.equal(first.book.id.endsWith('-1'), true);
  const position = { offset: 0.63, mode: 'webtoon', direction: 'rtl', fit: 'width' };
  await connected.progress(A, first.book.id, { page: 2, completed: false, position });
  assert.deepEqual((await connected.resume(A, seriesId)).book.position, position);
  assert.equal((await readdir(join(f.options.dataDirectory, 'manga/reader-resume-v1'))).length, 1);
  assert.equal(typeof raw.progress, 'undefined');
  assert.equal(connected.hasPrivate(B), false);
  assert.throws(() => connected.book(B, first.book.id), error('reader_not_found'));
});
test('rejects malformed identifiers and page bounds', async t => {
  const { reader, calls } = await fixture(t);
  for (const id of ['0', '-1', '1/2', '01', '2147483648', '1\n', 'https://example.com'])
    await assert.rejects(() => reader.book(A, id), error('reader_invalid_request'));
  for (const number of [0, -1, 1.5, 10001]) await assert.rejects(() => reader.page(A, '1', number), error('reader_invalid_request'));
  assert.equal(calls.length, 0);
});
test('rejects all off-route page paths before image transport', async t => {
  const f = await fixture(t);
  for (const path of ['https://evil.example/page', '//evil.example/a', '/api/v1/manga/2/chapter/1/page/0',
    '/api/v1/manga/1/chapter/1/page/0?updateProgress=true', '/api/v1/manga/1/chapter/1/page/%30',
    '/api/v1/manga/1/chapter/1/page/../0']) {
    const r = createSuwayomiReader({ ...f.options, fetchImpl: async (url, init) => {
      if (!init.body) return f.options.fetchImpl(url, init);
      const body = JSON.parse(init.body);
      if (body.query.includes('mutation ReaderPages')) return json({ data: { fetchChapterPages: {
        chapter: chapter(1, { pageCount: 1 }), pages: [path] } } });
      return f.options.fetchImpl(url, init);
    } });
    await assert.rejects(() => r.page(A, '1', 1), error('reader_failed'));
  }
  assert.equal(f.calls.some(x => !x.body), false);
});
for (const [name, response] of [
  ['GraphQL private errors', () => json({ data: {}, errors: [{ message: 'private-password and internal path' }] })],
  ['redirects', () => new Response(null, { status: 302, headers: { location: 'https://evil.example' } })],
  ['HTML responses', () => new Response('private password', { headers: { 'content-type': 'text/html' } })],
  ['large JSON', () => json({ data: { text: 'x'.repeat(2000) } })],
]) test(`fails closed for ${name} with redacted logs`, async t => {
  const { reader, logs } = await fixture(t, { maxJsonBytes: 1024, fetchImpl: async () => response() });
  await assert.rejects(() => reader.status(A), error('reader_failed'));
  assert.doesNotMatch(logs.join(' '), /private-password|internal path|evil\.example/);
});
test('enforces timeouts even if injected transport ignores cancellation, then releases capacity', async t => {
  let hanging = true;
  const f = await fixture(t, { timeoutMs: 20, maxInFlight: 1, fetchImpl: async () => {
    if (hanging) return new Promise(() => {});
    return json({ data: { mangas: connection([]) } });
  } });
  const first = f.reader.status(A);
  await assert.rejects(first, error('reader_failed')); hanging = false;
  assert.equal((await f.reader.status(A)).available, true);
});
test('queues a bounded webtoon burst instead of rejecting the third simultaneous page', async t => {
  const f = await fixture(t);
  let active = 0, peak = 0;
  const reader = createSuwayomiReader({ ...f.options, maxInFlight: 2, fetchImpl: async (url, init) => {
    active++; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    try { return await f.options.fetchImpl(url, init); } finally { active--; }
  } });
  const pages = await Promise.all([1, 2, 3, 1].map(n => reader.page(A, '1', n)));
  assert.equal(pages.length, 4); assert.equal(peak, 2);
  assert.ok(pages.every(page => page.bytes.equals(PNG)));
});
test('rejects unsupported image signatures and enforces response byte limits', async t => {
  const f = await fixture(t);
  for (const bytes of [Buffer.from('<svg>unsafe</svg>'), Buffer.concat([PNG, Buffer.alloc(1000)])]) {
    const reader = createSuwayomiReader({ ...f.options, maxImageBytes: 100, fetchImpl: (url, init) =>
      init.body ? f.options.fetchImpl(url, init) : new Response(bytes, { headers: { 'content-type': 'image/png' } }) });
    await assert.rejects(() => reader.page(A, '1', 1), error('reader_failed'));
  }
});
test('rejects rate excess and keeps source scope account-specific', async t => {
  const f = await fixture(t, { requestsPerMinute: 1 });
  await f.reader.status(A);
  await assert.rejects(() => f.reader.status(A), error('reader_busy'));
  assert.notEqual(f.reader.progressScope, createSuwayomiReader({ ...f.options, accountId: B }).progressScope);
});

test('native HTTP fixture transport keeps credentials on the exact origin and refuses redirects', async t => {
  const calls = [];
  let redirect = false;
  const server = http.createServer((req, res) => {
    calls.push({ path: req.url, authorization: req.headers.authorization });
    req.resume();
    if (redirect) { res.writeHead(302, { Location: '/must-not-follow', 'Set-Cookie': 'private-cookie' }); res.end(); }
    else { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data: { mangas: connection([]) } })); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const f = await fixture(t);
  const reader = createSuwayomiReader({ ...f.options, fetchImpl: undefined, allowLocalhostHttp: true,
    baseUrl: `http://127.0.0.1:${server.address().port}/fixture` });
  assert.equal((await reader.status(A)).available, true);
  redirect = true;
  await assert.rejects(reader.status(A), error('reader_failed'));
  assert.deepEqual(calls.map(call => call.path), ['/fixture/api/graphql', '/fixture/api/graphql']);
  assert(calls.every(call => call.authorization === 'Basic Zml4dHVyZTpmaXh0dXJl'));
  assert.doesNotMatch(f.logs.join(' '), /private-cookie|Zml4dHVyZTpmaXh0dXJl|must-not-follow/);
});

test('native transport aborts oversized and stalled response streams', async t => {
  let mode = 'oversized';
  const closed = [];
  const server = http.createServer((req, res) => {
    req.resume();
    res.on('close', () => closed.push(mode));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write(mode === 'oversized' ? 'x'.repeat(2048) : '{');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const f = await fixture(t);
  const reader = createSuwayomiReader({ ...f.options, fetchImpl: undefined, allowLocalhostHttp: true,
    baseUrl: `http://127.0.0.1:${server.address().port}`, maxJsonBytes: 1024, timeoutMs: 100 });
  await assert.rejects(reader.status(A), error('reader_failed'));
  for (let i = 0; i < 20 && closed.length < 1; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(closed.length, 1, 'oversized stream socket must close');
  mode = 'stalled';
  await assert.rejects(reader.status(A), error('reader_failed'));
  for (let i = 0; i < 20 && closed.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(closed.length, 2, 'timeout must close the stalled socket');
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
      response.end(JSON.stringify({ data: { mangas: connection([]) }, privateDetail: 'upstream-secret' }));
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
  const f = await fixture(t);
  const reader = createSuwayomiReader({ ...f.options, fetchImpl: undefined, maxInFlight: 1, timeoutMs: 200 });
  await assert.rejects(reader.status(A), error('reader_failed'));
  assert.equal(incoming[0].destroyed, true);
  assert.equal((await reader.status(A)).available, true);
  assert.equal(incoming.length, 2);
  assert.doesNotMatch(f.logs.join(' '), /upstream-secret|RangeError|600/);
});

test('controlled production lookup pins one public answer and rejects mixed private DNS before sending', async t => {
  // Controlled DNS/request callbacks verify the transport contract. They do not
  // establish public-network TLS or actual resolver/socket behavior.
  let addresses = [{ address: '93.184.215.14', family: 4 }], sent = 0;
  const chosen = [], lookupOptions = [];
  t.mock.method(dns, 'lookup', (_host, options, callback) => {
    lookupOptions.push(options); callback(null, addresses);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  t.mock.method(https, 'request', (url, options, response) => {
    assert.equal(url.hostname, 'library.example');
    assert.equal(options.agent, false);
    const req = new EventEmitter();
    req.end = () => options.lookup(url.hostname, { all: true }, (error, result) => {
      if (error) { req.emit('error', error); return; }
      chosen.push(result); sent++;
      const incoming = new PassThrough();
      incoming.statusCode = 200; incoming.headers = { 'content-type': 'application/json' };
      response(incoming);
      incoming.end(JSON.stringify({ data: { mangas: connection([]) } }));
    });
    return req;
  });
  // Only enable the provider adapter after its native transport has been mocked.
  const savedAccess = process.env.SAHILO_ALLOW_REMOTE;
  process.env.SAHILO_ALLOW_REMOTE = '1';
  t.after(() => {
    if (savedAccess === undefined) delete process.env.SAHILO_ALLOW_REMOTE;
    else process.env.SAHILO_ALLOW_REMOTE = savedAccess;
  });
  const f = await fixture(t);
  const reader = createSuwayomiReader({ ...f.options, fetchImpl: undefined });
  assert.equal((await reader.status(A)).available, true);
  assert.deepEqual(chosen, [[{ address: '93.184.215.14', family: 4 }]]);
  for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '192.168.1.1', '::1']) {
    addresses = [{ address: '93.184.215.14', family: 4 }, { address, family: address.includes(':') ? 6 : 4 }];
    await assert.rejects(reader.status(A), error('reader_failed'));
  }
  assert.equal(sent, 1);
  assert(lookupOptions.every(options => options.family === 4 && options.all === true));
});
