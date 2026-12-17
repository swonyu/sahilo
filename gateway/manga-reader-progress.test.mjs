// Synthetic account-owned metadata only. These checks never connect to a real library.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, writeFile, rename, unlink, mkdir, symlink, link, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { createServer } from 'node:http';
import { createReaderProgress } from './integrations/manga-reader-progress.mjs';
import { MangaReaderError, mountMangaReader, createKomgaReader } from './integrations/manga-reader.mjs';
import { createOpenComicReader } from './integrations/open-comic-reader.mjs';
import { mountManga } from './manga.mjs';
const A = 'a'.repeat(64), B = 'b'.repeat(64);
const position = { offset: 0.6432187654321, mode: 'webtoon', direction: 'rtl', fit: 'width' };
const errorCode = code => error => error instanceof MangaReaderError && error.code === code;
const entry = (id, seriesId = 'series1', extra = {}) => ({ id, seriesId, page: 1, pageCount: 10, title: `Fixture ${id}`, completed: false, ...extra });
async function fixture() {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'streamio-resume-'));
  const library = new Map([['chapter1', entry('chapter1')], ['chapter2', entry('chapter2')], ['chapter3', entry('chapter3', 'series2')]]);
  const progress = new Map(), revoked = new Set(), saves = [], lookups = [];
  let failing = false;
  const reader = {
    async status() { return { available: true, source: 'fixture' }; },
    async book(who, id) {
      lookups.push({ who, id });
      if (revoked.has(`${who}:${id}`) || !library.has(id)) throw new MangaReaderError('reader_not_found');
      return { ...library.get(id), ...progress.get(`${who}:${id}`) };
    },
    async books(who, seriesId, { page = 1 } = {}) {
      return { items: page === 1 ? await Promise.all([...library.values()].filter(book => book.seriesId === seriesId && !revoked.has(`${who}:${book.id}`)).map(book => this.book(who, book.id))) : [], page, hasNextPage: false };
    },
    async series() { return { items: [{ id: 'series1' }, { id: 'series2' }], page: 1, hasNextPage: false }; },
    async progress(who, id, value) {
      saves.push({ who, id, value });
      const book = await this.book(who, id);
      if (value.page > book.pageCount) throw new MangaReaderError('reader_invalid_request');
      if (failing) throw new MangaReaderError('reader_failed');
      progress.set(`${who}:${id}`, value);
      return this.book(who, id);
    },
  };
  const recreate = options => createReaderProgress({ reader, dataDirectory, ...options });
  return { dataDirectory, library, progress, revoked, saves, lookups, reader, recreate, wrapped: recreate(), setFailing(value) { failing = value; } };
}

test('exact page, fractional position, completion and last chapter persist across wrapper recreation', async () => {
  const f = await fixture();
  await f.wrapped.progress(A, 'chapter1', { page: 8, completed: false, position });
  await f.wrapped.progress(A, 'chapter2', { page: 10, completed: false, position: { ...position, offset: 1 } });
  const recreated = f.recreate();
  const { book } = await recreated.resume(A, 'series1');
  assert.equal(book.id, 'chapter2'); assert.equal(book.page, 10); assert.equal(book.completed, false);
  assert.equal(book.started, true); assert.deepEqual(book.position, { ...position, offset: 1 });
  assert.ok(Number.isFinite(Date.parse(book.updatedAt)));
  assert.deepEqual((await recreated.book(A, 'chapter1')).position, position);
  assert.deepEqual(f.saves[0].value, { page: 8, completed: false });
});

test('GET book and resume do not mark a book read or write a file', async () => {
  const f = await fixture();
  assert.equal((await f.wrapped.book(A, 'chapter1')).started, false);
  assert.equal((await f.wrapped.resume(A, 'series1')).book.id, 'chapter1');
  await assert.rejects(readdir(join(f.dataDirectory, 'manga')), { code: 'ENOENT' });
  await f.wrapped.progress(A, 'chapter1', { page: 2, completed: false });
  const before = (await f.wrapped.book(A, 'chapter1')).updatedAt;
  await f.wrapped.book(A, 'chapter2');
  assert.equal((await f.wrapped.resume(A, 'series1')).book.id, 'chapter1');
  assert.equal((await f.wrapped.book(A, 'chapter1')).updatedAt, before);
});

test('accounts and configured sources have independent additive resume', async () => {
  const f = await fixture();
  await f.wrapped.progress(A, 'chapter2', { page: 5, completed: true, position });
  assert.deepEqual(await f.wrapped.continue(B), { items: [] });
  assert.equal((await f.wrapped.book(B, 'chapter2')).position, undefined);
  assert.equal((await f.recreate({ source: 'different-authorized-library' }).continue(A)).items.length, 0);
  assert.equal((await f.wrapped.series(B)).items[0].hasResume, false);
  assert.equal((await f.wrapped.series(A)).items[0].hasResume, true);
});

test('backward compatible page saves retain position on same page and clear it on page change', async () => {
  const f = await fixture();
  await f.wrapped.progress(A, 'chapter1', { page: 5, completed: false, position });
  assert.deepEqual((await f.wrapped.progress(A, 'chapter1', { page: 5, completed: true })).position, position);
  assert.equal((await f.wrapped.progress(A, 'chapter1', { page: 6, completed: false })).position, undefined);
  assert.equal((await f.recreate().book(A, 'chapter1')).position, undefined);
});

test('conflicting source progress is not guessed newer or overwritten by the exact overlay', async () => {
  const f = await fixture();
  await f.wrapped.progress(A, 'chapter1', { page: 10, completed: false, position });
  f.progress.delete(`${A}:chapter1`);
  const book = await f.wrapped.book(A, 'chapter1');
  assert.equal(book.page, 1); assert.equal(book.completed, false); assert.equal(book.position, undefined);
  assert.equal(book.resumeConflict.reason, 'different_progress');
  assert.equal(book.resumeConflict.local.page, 10); assert.deepEqual(book.resumeConflict.local.position, position);
  f.library.set('chapter1', entry('chapter1', 'series1', { pageCount: 2 }));
  assert.equal((await f.wrapped.book(A, 'chapter1')).position, undefined);
});

test('unconfirmed upstream save preserves earlier state and exposes a pending attempt rather than success', async () => {
  const f = await fixture();
  await f.wrapped.progress(A, 'chapter1', { page: 3, completed: false, position });
  f.setFailing(true);
  await assert.rejects(f.wrapped.progress(A, 'chapter2', { page: 4, completed: false, position }), errorCode('reader_save_uncertain'));
  await assert.rejects(f.wrapped.progress(A, 'chapter1', { page: 9, completed: true }), errorCode('reader_save_uncertain'));
  assert.equal((await f.recreate().resume(A, 'series1')).book.id, 'chapter1');
  const old = await f.wrapped.book(A, 'chapter1');
  assert.equal(old.page, 3); assert.equal(old.resumeConflict.reason, 'save_uncertain');
  assert.equal(old.resumeConflict.local.page, 9); assert.equal(old.position, undefined);
});

test('revoked books and books moved to other series never leak through resume or continue', async () => {
  const f = await fixture();
  await f.wrapped.progress(A, 'chapter1', { page: 3, completed: false, position });
  await f.wrapped.progress(A, 'chapter2', { page: 5, completed: false, position });
  f.revoked.add(`${A}:chapter2`);
  assert.equal((await f.wrapped.resume(A, 'series1')).book.id, 'chapter1');
  assert.deepEqual(await f.wrapped.continue(A), { items: [] });
  f.library.set('chapter1', entry('chapter1', 'series2'));
  assert.deepEqual(await f.wrapped.resume(A, 'series1'), { book: null });
  assert.deepEqual(await f.wrapped.continue(A), { items: [] });
  await assert.rejects(f.wrapped.book(A, 'chapter2'), errorCode('reader_not_found'));
});

test('legacy page progress chooses the started chapter and is never rewritten by a read', async () => {
  const f = await fixture();
  f.progress.set(`${A}:chapter2`, { page: 7, completed: true });
  const book = (await f.wrapped.resume(A, 'series1')).book;
  assert.equal(book.id, 'chapter2'); assert.equal(book.page, 7); assert.equal(book.completed, true);
  assert.equal(book.started, true); assert.equal(f.saves.length, 0);
});

test('series listing uses one authorized listing without N chapter lookups', async () => {
  const f = await fixture();
  await f.wrapped.progress(A, 'chapter2', { page: 7, completed: false });
  f.lookups.length = 0;
  assert.deepEqual((await f.wrapped.series(A)).items, [{ id: 'series1', hasResume: true }, { id: 'series2', hasResume: false }]);
  assert.equal(f.lookups.length, 0);
  const list = await f.wrapped.books(A, 'series1', {});
  assert.equal(list.items[1].started, true); assert.equal(list.items[1].page, 7);
});

test('concurrent saves serialize per account, continue is newest first and capped at eight', async () => {
  const f = await fixture();
  for (let i = 0; i < 12; i++) f.library.set(`more${i}`, entry(`more${i}`, `moreSeries${i}`));
  await Promise.all(Array.from({ length: 12 }, (_, i) => f.wrapped.progress(A, `more${i}`, { page: i % 9 + 1, completed: false })));
  const items = (await f.recreate().continue(A)).items;
  assert.equal(items.length, 8); assert.equal(items[0].id, 'more11');
  assert.equal((await f.wrapped.resume(A, 'moreSeries11')).book.id, 'more11');
});

test('invalid positions and identity cannot reach the upstream reader', async () => {
  const f = await fixture();
  for (const invalid of [null, [], {}, { ...position, offset: -0.1 }, { ...position, offset: 1.01 },
    { ...position, offset: NaN }, { ...position, offset: Infinity }, { ...position, offset: '0.5' },
    { ...position, mode: 'other' }, { ...position, direction: 'auto' }, { ...position, fit: 'stretch' }, { ...position, extra: true }]) {
    await assert.rejects(f.wrapped.progress(A, 'chapter1', { page: 1, completed: false, position: invalid }), errorCode('reader_invalid_body'));
  }
  await assert.rejects(f.wrapped.progress('username', 'chapter1', { page: 1, completed: false }), errorCode('reader_auth_required'));
  await assert.rejects(f.wrapped.resume(A, '../private'), errorCode('reader_invalid_request'));
  assert.equal(f.saves.length, 0);
  for (const offset of [0, 1]) assert.equal((await f.wrapped.progress(A, 'chapter1', { page: 1, completed: false, position: { ...position, offset } })).position.offset, offset);
});

test('old open-comic progress remains intact and additive overlay survives recreation', async () => {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'streamio-resume-legacy-'));
  const reader = createOpenComicReader({ dataDirectory });
  const series = (await reader.series(A)).items[0];
  const book = (await reader.books(A, series.id)).items[0];
  await reader.progress(A, book.id, { page: 2, completed: false });
  const legacyFile = join(dataDirectory, 'manga', 'reading-progress', `${A}.json`);
  const legacy = await readFile(legacyFile, 'utf8');
  const wrapped = createReaderProgress({ reader, dataDirectory });
  assert.equal((await wrapped.resume(A, series.id)).book.page, 2);
  assert.equal(await readFile(legacyFile, 'utf8'), legacy);
  await wrapped.progress(A, book.id, { page: 2, completed: false, position });
  assert.equal(await readFile(legacyFile, 'utf8'), legacy);
  assert.deepEqual((await createReaderProgress({ reader: createOpenComicReader({ dataDirectory }), dataDirectory }).book(A, book.id)).position, position);
});

test('oversized or corrupt overlay fails closed and is not overwritten', async () => {
  const f = await fixture();
  await f.wrapped.progress(A, 'chapter1', { page: 1, completed: false });
  const base = join(f.dataDirectory, 'manga', 'reader-resume-v1');
  const scope = (await readdir(base))[0];
  const file = join(base, scope, `${A}.json`);
  await writeFile(file, 'x'.repeat(256 * 1024 + 1));
  await assert.rejects(f.wrapped.book(A, 'chapter1'), errorCode('reader_failed'));
  const count = f.saves.length;
  await assert.rejects(f.wrapped.progress(A, 'chapter1', { page: 2, completed: false }), errorCode('reader_failed'));
  assert.equal(f.saves.length, count);
});

test('HTTP contracts validate positions, preserve origin checks and expose private resume routes', async t => {
  const f = await fixture(), app = express();
  app.use((req, res, next) => { req.auth = { accountId: req.get('x-test-account') || A }; next(); });
  mountMangaReader(app, { reader: f.wrapped, originCheck(req, res, next) { if (req.get('origin') === 'https://sahilo.example') next(); else res.sendStatus(403); } });
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const call = async (path, body, headers = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/manga/api/reader${path}`, { method: body ? 'POST' : 'GET', headers: { origin: 'https://sahilo.example', 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, cache: response.headers.get('cache-control'), body: await response.json() };
  };
  assert.equal((await call('/books/chapter2/progress', { page: 4, completed: false, position })).status, 200);
  assert.deepEqual((await call('/series/series1/resume')).body.book.position, position);
  assert.equal((await call('/continue')).body.items[0].id, 'chapter2');
  assert.match((await call('/continue')).cache, /no-store/);
  assert.deepEqual((await call('/continue', undefined, { 'x-test-account': B })).body, { items: [] });
  assert.equal((await call('/books/chapter2/progress', { page: 4, completed: false, position: { ...position, offset: 2 } })).status, 400);
});

test('Komga strips optional position from its PATCH and derives namespace from deployment URL', async () => {
  const calls = [];
  const reader = createKomgaReader({ baseUrl: 'https://library.example/komga', authorizationFor: () => ({ 'X-API-Key': 'synthetic' }), fetchImpl: async (url, init) => {
    calls.push({ url, method: init.method, body: init.body && JSON.parse(init.body) });
    if (init.method === 'PATCH') return new Response(null, { status: 204 });
    return Response.json({ id: 'chapter1', seriesId: 'series1', media: { status: 'READY', pagesCount: 10 }, readProgress: { page: 3, completed: false } });
  } });
  await reader.progress(A, 'chapter1', { page: 3, completed: false, position });
  assert.deepEqual(calls.find(call => call.method === 'PATCH').body, { page: 3, completed: false });
  assert.match(reader.progressScope, /^komga:[a-f0-9]{64}$/);
});


test('an acknowledged save with stale returned upstream progress still preserves the exact request', async () => {
  const f = await fixture();
  const reader = { ...f.reader, async progress() { return entry('chapter1'); } };
  const wrapped = createReaderProgress({ reader, dataDirectory: f.dataDirectory });
  const saved = await wrapped.progress(A, 'chapter1', { page: 9, completed: true, position });
  assert.equal(saved.page, 9); assert.equal(saved.completed, true); assert.deepEqual(saved.position, position);
  const later = (await wrapped.resume(A, 'series1')).book;
  assert.equal(later.page, 1); assert.equal(later.position, undefined);
  assert.equal(later.resumeConflict.local.page, 9); assert.deepEqual(later.resumeConflict.local.position, position);
});


test('mountManga wires durable exact resume around its default reader without a new service', async t => {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'streamio-resume-mounted-'));
  const reader = createOpenComicReader({ dataDirectory });
  const series = (await reader.series(A)).items[0];
  const book = (await reader.books(A, series.id)).items[0];
  async function mounted() {
    const app = express();
    mountManga(app, { dataDirectory, owners: new Set(), catalog: {},
      requireAuth(req, _res, next) { req.auth = { accountId: A, username: 'fixture' }; next(); },
      originCheck(req, res, next) { if (req.get('origin') === 'https://sahilo.example') next(); else res.sendStatus(403); } });
    const server = createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
    return `http://127.0.0.1:${server.address().port}/manga/api/reader`;
  }
  const first = await mounted();
  const saved = await fetch(`${first}/books/${book.id}/progress`, { method: 'POST',
    headers: { origin: 'https://sahilo.example', 'content-type': 'application/json' },
    body: JSON.stringify({ page: 2, completed: false, position }) });
  assert.equal(saved.status, 200);
  const second = await mounted();
  const resumed = await (await fetch(`${second}/series/${series.id}/resume`)).json();
  assert.equal(resumed.book.id, book.id); assert.equal(resumed.book.page, 2);
  assert.deepEqual(resumed.book.position, position);
});


test('resume and continue probe at most eight stored chapter permissions per request', async () => {
  const f = await fixture();
  for (let i = 0; i < 12; i++) {
    const id = `private${i}`;
    f.library.set(id, entry(id));
    await f.wrapped.progress(A, id, { page: 3, completed: false });
    f.revoked.add(`${A}:${id}`);
  }
  const distinct = await fixture();
  for (let i = 0; i < 12; i++) {
    const id = `private${i}`;
    distinct.library.set(id, entry(id, `privateSeries${i}`));
    await distinct.wrapped.progress(A, id, { page: 3, completed: false });
    distinct.revoked.add(`${A}:${id}`);
  }
  distinct.lookups.length = 0;
  assert.deepEqual(await distinct.wrapped.continue(A), { items: [] });
  assert.equal(distinct.lookups.length, 8);
  f.lookups.length = 0;
  // Eight stored permission checks plus the authorized first-page listing fallback.
  assert.equal((await f.wrapped.resume(A, 'series1')).book.id, 'chapter1');
  assert.equal(f.lookups.length, 10);
});


test('continue shows one latest chapter per series while retaining every exact chapter position', async () => {
  const f = await fixture();
  await f.wrapped.progress(A, 'chapter1', { page: 3, completed: false, position });
  await f.wrapped.progress(A, 'chapter3', { page: 4, completed: false, position });
  await f.wrapped.progress(A, 'chapter2', { page: 7, completed: false, position: { ...position, offset: 0.8 } });
  f.lookups.length = 0;
  const items = (await f.recreate().continue(A)).items;
  assert.deepEqual(items.map(book => book.id), ['chapter2', 'chapter3']);
  assert.equal(f.lookups.length, 2);
  assert.equal((await f.wrapped.resume(A, 'series1')).book.id, 'chapter2');
  assert.deepEqual((await f.wrapped.book(A, 'chapter1')).position, position);
  // Losing access to the latest chapter omits that manga from Continue without probing older chapters.
  f.revoked.add(`${A}:chapter2`);
  f.lookups.length = 0;
  assert.deepEqual((await f.wrapped.continue(A)).items.map(book => book.id), ['chapter3']);
  assert.deepEqual(f.lookups.map(call => call.id), ['chapter2', 'chapter3']);
  // The series resolver retains its separate authorized older-chapter fallback.
  assert.equal((await f.wrapped.resume(A, 'series1')).book.id, 'chapter1');
});

function legacyPages(f, pages) {
  const calls = [];
  f.reader.books = async (who, seriesId, { page }) => {
    calls.push({ who, seriesId, page });
    return { items: await Promise.all((pages[page - 1] || []).map(id => f.reader.book(who, id))),
      page, hasNextPage: page < pages.length };
  };
  return calls;
}

test('legacy resume prefers an unfinished started chapter over an earlier completed chapter on the same page', async () => {
  const f = await fixture();
  f.progress.set(`${A}:chapter1`, { page: 10, completed: true });
  f.progress.set(`${A}:chapter2`, { page: 6, completed: false });
  const calls = legacyPages(f, [['chapter1', 'chapter2']]);
  const { book } = await f.wrapped.resume(A, 'series1');
  assert.equal(book.id, 'chapter2'); assert.equal(book.page, 6); assert.equal(book.completed, false);
  assert.deepEqual(calls, [{ who: A, seriesId: 'series1', page: 1 }]);
  assert.equal(f.saves.length, 0);
});

test('legacy resume scans later chapter-list pages and keeps account-owned progress isolated', async () => {
  const f = await fixture();
  f.progress.set(`${A}:chapter1`, { page: 10, completed: true });
  f.progress.set(`${A}:chapter2`, { page: 7, completed: false });
  const calls = legacyPages(f, [['chapter1'], ['chapter2']]);
  const resumed = (await f.wrapped.resume(A, 'series1')).book;
  assert.equal(resumed.id, 'chapter2'); assert.equal(resumed.page, 7); assert.equal(resumed.started, true);
  assert.deepEqual(calls, [1, 2].map(page => ({ who: A, seriesId: 'series1', page })));
  calls.length = 0;
  const other = (await f.wrapped.resume(B, 'series1')).book;
  assert.equal(other.id, 'chapter1'); assert.equal(other.page, 1); assert.equal(other.started, false);
  assert.deepEqual(calls, [1, 2].map(page => ({ who: B, seriesId: 'series1', page })));
  await assert.rejects(readdir(join(f.dataDirectory, 'manga')), { code: 'ENOENT' });
});

test('legacy pagination stops at eight requests and preserves a completed fallback when unfinished progress lies beyond the cap', async () => {
  const f = await fixture();
  const pages = Array.from({ length: 9 }, (_, index) => {
    const id = `legacy${index + 1}`;
    f.library.set(id, entry(id));
    return [id];
  });
  f.progress.set(`${A}:legacy1`, { page: 10, completed: true });
  f.progress.set(`${A}:legacy9`, { page: 5, completed: false });
  const calls = legacyPages(f, pages);
  assert.equal((await f.wrapped.resume(A, 'series1')).book.id, 'legacy1');
  assert.deepEqual(calls.map(call => call.page), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(f.lookups.some(call => call.id === 'legacy9'), false);
  f.progress.set(`${A}:legacy8`, { page: 4, completed: false });
  calls.length = 0;
  assert.equal((await f.wrapped.resume(A, 'series1')).book.id, 'legacy8');
  assert.equal(calls.length, 8);
});

test('explicit exact overlay wins over unfinished legacy progress without scanning chapter lists', async () => {
  const f = await fixture();
  await f.wrapped.progress(A, 'chapter1', { page: 10, completed: true, position });
  f.progress.set(`${A}:chapter2`, { page: 5, completed: false });
  const calls = legacyPages(f, [['chapter1'], ['chapter2']]);
  const { book } = await f.wrapped.resume(A, 'series1');
  assert.equal(book.id, 'chapter1'); assert.equal(book.completed, true); assert.deepEqual(book.position, position);
  assert.equal(calls.length, 0);
});

test('account and chapter path input cannot escape the additive resume namespace', async () => {
  const f = await fixture();
  for (const account of ['../account', 'A'.repeat(64), `${A}/../../outside`, '', null]) {
    await assert.rejects(f.wrapped.book(account, 'chapter1'), errorCode('reader_auth_required'));
    await assert.rejects(f.wrapped.progress(account, 'chapter1', { page: 1, completed: false }), errorCode('reader_auth_required'));
  }
  for (const id of ['../outside', 'chapter1/../../outside', '%2e%2e', '\\private', 'x'.repeat(129)]) {
    await assert.rejects(f.wrapped.book(A, id), errorCode('reader_invalid_request'));
    await assert.rejects(f.wrapped.progress(A, id, { page: 1, completed: false }), errorCode('reader_invalid_request'));
  }
  assert.equal(f.lookups.length, 0); assert.equal(f.saves.length, 0);
  assert.deepEqual(await readdir(f.dataDirectory), []);
  await f.recreate({ source: '../../other-source/private' }).progress(A, 'chapter1', { page: 2, completed: false, position });
  const namespaces = await readdir(join(f.dataDirectory, 'manga', 'reader-resume-v1'));
  assert.equal(namespaces.length, 1); assert.match(namespaces[0], /^[a-f0-9]{64}$/);
  assert.deepEqual(await readdir(join(f.dataDirectory, 'manga', 'reader-resume-v1', namespaces[0])), [`${A}.json`]);
});

test('the additive history is capped at 500 positions without touching sibling state', async () => {
  const f = await fixture();
  const sentinel = join(f.dataDirectory, 'existing-library-and-download-state.json');
  await writeFile(sentinel, '{"untouched":true}');
  for (let i = 0; i < 501; i++) {
    const id = `bounded${i}`; f.library.set(id, entry(id));
    await f.wrapped.progress(A, id, { page: 2, completed: false, position });
  }
  const base = join(f.dataDirectory, 'manga', 'reader-resume-v1');
  const [scope] = await readdir(base);
  const stored = JSON.parse(await readFile(join(base, scope, `${A}.json`), 'utf8'));
  assert.equal(stored.version, 1); assert.equal(stored.items.length, 500);
  assert.equal(stored.items[0].id, 'bounded500');
  assert(!stored.items.some(item => item.id === 'bounded0'));
  assert.equal(await readFile(sentinel, 'utf8'), '{"untouched":true}');
  assert.equal((await f.recreate().resume(A, 'series1')).book.id, 'bounded500');
});

async function overlayPath(f) {
  const base = join(f.dataDirectory, 'manga', 'reader-resume-v1');
  const [scope] = await readdir(base);
  return { base, scope, directory: join(base, scope), file: join(base, scope, `${A}.json`) };
}

test('provider page and completion conflicts preserve both candidates until an explicit new save', async () => {
  const f = await fixture();
  await f.wrapped.progress(A, 'chapter1', { page: 2, completed: false, position });
  f.progress.set(`${A}:chapter1`, { page: 8, completed: false });
  const changed = await f.recreate().book(A, 'chapter1');
  assert.equal(changed.page, 8); assert.equal(changed.position, undefined);
  assert.deepEqual(changed.resumeConflict.source, { page: 8, completed: false });
  assert.deepEqual(changed.resumeConflict.local, { page: 2, completed: false, position });
  const count = f.saves.length;
  await f.recreate().resume(A, 'series1'); assert.equal(f.saves.length, count);
  f.progress.set(`${A}:chapter1`, { page: 2, completed: true });
  assert.equal((await f.wrapped.book(A, 'chapter1')).resumeConflict.reason, 'different_progress');
  await f.wrapped.progress(A, 'chapter1', { page: 8, completed: false, position: { ...position, offset: 0.2 } });
  const resolved = await f.recreate().book(A, 'chapter1');
  assert.equal(resolved.resumeConflict, undefined); assert.equal(resolved.page, 8); assert.equal(resolved.position.offset, 0.2);
});

test('accepted upstream save then local failure survives restart as uncertainty, with old and attempted records intact', async () => {
  const f = await fixture();
  await f.wrapped.progress(A, 'chapter1', { page: 2, completed: false, position });
  const p = await overlayPath(f);
  const save = f.reader.progress;
  f.reader.progress = async function (who, id, value) {
    const result = await save.call(this, who, id, value);
    await rename(p.directory, p.directory + '.held'); await writeFile(p.directory, 'fault');
    return result;
  };
  await assert.rejects(f.wrapped.progress(A, 'chapter1', { page: 9, completed: true, position }), errorCode('reader_save_uncertain'));
  await unlink(p.directory); await rename(p.directory + '.held', p.directory); f.reader.progress = save;
  const stored = JSON.parse(await readFile(p.file, 'utf8')).items[0];
  assert.equal(stored.page, 2); assert.equal(stored.pending.page, 9); assert.deepEqual(stored.pending.position, position);
  const resumed = (await f.recreate().resume(A, 'series1')).book;
  assert.equal(resumed.page, 9); assert.equal(resumed.resumeConflict.reason, 'save_uncertain'); assert.equal(resumed.position, undefined);
  const count = f.saves.length; await f.recreate().book(A, 'chapter1'); assert.equal(f.saves.length, count, 'read must not replay pending intent');
  await f.recreate().progress(A, 'chapter1', { page: 9, completed: true, position });
  assert.equal((await f.recreate().book(A, 'chapter1')).resumeConflict, undefined);
});

test('pre-write storage rejection reaches no upstream mutation, and pending records obey the same schema and byte bound', async () => {
  const f = await fixture(); await f.wrapped.progress(A, 'chapter1', { page: 2, completed: false, position });
  const p = await overlayPath(f), original = await readFile(p.file, 'utf8');
  for (const pending of [{ page: 4, completed: false, extra: 'secret' }, { page: 4, completed: false, position: { ...position, offset: 2 } }, { page: 4 }]) {
    const data = JSON.parse(original); data.items[0].pending = pending;
    await writeFile(p.file, JSON.stringify(data)); const before = f.saves.length;
    await assert.rejects(f.wrapped.progress(A, 'chapter2', { page: 2, completed: false }));
    assert.equal(f.saves.length, before);
  }
  await writeFile(p.file, 'x'.repeat(256 * 1024 + 1)); const before = f.saves.length;
  await assert.rejects(f.wrapped.progress(A, 'chapter1', { page: 2, completed: false }), errorCode('reader_failed'));
  assert.equal(f.saves.length, before); await writeFile(p.file, original);
});

test('multiple wrappers serialize read, upstream mutation and commit without losing another chapter', async () => {
  const f = await fixture(), second = f.recreate();
  let release, entered; const gate = new Promise(resolve => { release = resolve; }); const started = new Promise(resolve => { entered = resolve; });
  const save = f.reader.progress; let concurrent = 0, maximum = 0;
  f.reader.progress = async function (who, id, value) {
    maximum = Math.max(maximum, ++concurrent);
    if (id === 'chapter1') { entered(); await gate; }
    try { return await save.call(this, who, id, value); } finally { concurrent--; }
  };
  const firstJob = f.wrapped.progress(A, 'chapter1', { page: 3, completed: false, position }); await started;
  const secondJob = second.progress(A, 'chapter2', { page: 4, completed: false, position });
  await new Promise(resolve => setTimeout(resolve, 25)); assert.equal(maximum, 1); release();
  await Promise.all([firstJob, secondJob]);
  const { file } = await overlayPath(f), records = JSON.parse(await readFile(file, 'utf8')).items;
  assert.deepEqual(records.map(item => item.id).sort(), ['chapter1', 'chapter2']); assert.equal(maximum, 1);
});

test('an existing filesystem lock fails busy before upstream mutation and is never stolen by age', async () => {
  const f = await fixture(); await f.wrapped.progress(A, 'chapter1', { page: 2, completed: false });
  const { scope } = await overlayPath(f);
  const lock = join(f.dataDirectory, 'manga', 'reader-resume-locks-v1', scope, `${A}.lock`);
  await writeFile(lock, 'orphan-or-other-process', { mode: 0o600 }); const before = f.saves.length;
  await assert.rejects(f.recreate().progress(A, 'chapter2', { page: 3, completed: false }), errorCode('reader_busy'));
  assert.equal(await readFile(lock, 'utf8'), 'orphan-or-other-process'); assert.equal(f.saves.length, before);
  // Test fixture owner removes only its own synthetic lock, not an application auto-recovery path.
  await unlink(lock); await f.wrapped.progress(A, 'chapter2', { page: 3, completed: false });
});

test('unsafe filesystem aliases, account links and permissions fail before any upstream mutation', async () => {
  const f = await fixture(); await f.wrapped.progress(A, 'chapter1', { page: 2, completed: false });
  const p = await overlayPath(f); const before = f.saves.length;
  const legacy = join(f.dataDirectory, 'manga', 'reading-progress'); await mkdir(legacy, { mode: 0o700 });
  const sentinel = join(legacy, `${A}.json`); await writeFile(sentinel, '{"legacy":true}', { mode: 0o600 });
  await rename(p.directory, p.directory + '.held'); await symlink(legacy, p.directory);
  await assert.rejects(f.wrapped.progress(A, 'chapter1', { page: 5, completed: false }), errorCode('reader_failed'));
  assert.equal(await readFile(sentinel, 'utf8'), '{"legacy":true}'); assert.equal(f.saves.length, before);
  await unlink(p.directory); await rename(p.directory + '.held', p.directory);
  await rename(p.file, p.file + '.held'); await symlink(sentinel, p.file);
  await assert.rejects(f.wrapped.progress(A, 'chapter1', { page: 5, completed: false }), errorCode('reader_failed'));
  await unlink(p.file); await link(p.file + '.held', p.file);
  await assert.rejects(f.wrapped.progress(A, 'chapter1', { page: 5, completed: false }), errorCode('reader_failed'));
  await unlink(p.file); await rename(p.file + '.held', p.file);
  await chmod(p.file, 0o644);
  await assert.rejects(f.wrapped.progress(A, 'chapter1', { page: 5, completed: false }), errorCode('reader_failed'));
  assert.equal(f.saves.length, before); await chmod(p.file, 0o600);
});

test('capacity evicts only completed save history, never pending outcomes, and fails before mutation when full', async () => {
  const f = await fixture(); await f.wrapped.progress(A, 'chapter1', { page: 2, completed: false });
  const p = await overlayPath(f), pending = { page: 3, completed: false, position };
  const records = Array.from({ length: 500 }, (_, i) => ({ id: `capacity${i}`, seriesId: 'series1', page: 2, completed: false, updatedAt: 500 - i, pending }));
  await writeFile(p.file, JSON.stringify({ version: 1, items: records })); const before = f.saves.length;
  await assert.rejects(f.wrapped.progress(A, 'chapter2', { page: 4, completed: false }), errorCode('reader_busy'));
  assert.equal(f.saves.length, before); assert.deepEqual(JSON.parse(await readFile(p.file, 'utf8')).items, records);
  delete records[498].pending;
  await writeFile(p.file, JSON.stringify({ version: 1, items: records }));
  await f.wrapped.progress(A, 'chapter2', { page: 4, completed: false });
  const kept = JSON.parse(await readFile(p.file, 'utf8')).items;
  assert.equal(kept.length, 500); assert(kept.some(item => item.id === 'capacity499' && item.pending));
  assert(!kept.some(item => item.id === 'capacity498'));
});

test('explicit new request may supersede same-chapter pending intent while preserving its prior committed place', async () => {
  const f = await fixture(); await f.wrapped.progress(A, 'chapter1', { page: 2, completed: false, position });
  f.setFailing(true);
  await assert.rejects(f.wrapped.progress(A, 'chapter1', { page: 6, completed: false }), errorCode('reader_save_uncertain'));
  await assert.rejects(f.wrapped.progress(A, 'chapter1', { page: 8, completed: false }), errorCode('reader_save_uncertain'));
  const p = await overlayPath(f), stored = JSON.parse(await readFile(p.file, 'utf8')).items[0];
  assert.equal(stored.page, 2); assert.deepEqual(stored.position, position); assert.equal(stored.pending.page, 8);
  const before = f.saves.length; await f.recreate().book(A, 'chapter1'); assert.equal(f.saves.length, before);
});

test('a pending intent that would exceed the account byte limit is rejected before upstream mutation', async () => {
  const f = await fixture(); await f.wrapped.progress(A, 'chapter1', { page: 2, completed: false, position });
  const p = await overlayPath(f), records = [{ id: 'chapter1', seriesId: 'series1', page: 2, completed: false, position, updatedAt: 1 }];
  for (let i = 0; i < 499; i++) records.push({ id: `size${i}`, seriesId: 'series1', page: 2, completed: false, position, pending: { page: 3, completed: false, position }, updatedAt: 1 });
  const encode = () => JSON.stringify({ version: 1, items: records });
  const target = 256 * 1024 - 10;
  for (const item of records.slice(1)) for (const key of ['id', 'seriesId']) {
    const growth = Math.min(128 - item[key].length, target - Buffer.byteLength(encode()));
    if (growth > 0) item[key] += 'x'.repeat(growth);
  }
  const original = encode(); assert.equal(Buffer.byteLength(original), target); await writeFile(p.file, original);
  const before = f.saves.length;
  await assert.rejects(f.wrapped.progress(A, 'chapter1', { page: 4, completed: false, position }), errorCode('reader_busy'));
  assert.equal(f.saves.length, before); assert.equal(await readFile(p.file, 'utf8'), original);
});
