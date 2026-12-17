import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReaderProgress } from './integrations/manga-reader-progress.mjs';
import { createMangaDexReader } from './integrations/manga-mangadex-reader.mjs';
const A = 'a'.repeat(64), B = 'b'.repeat(64);
const M = '11111111-1111-4111-8111-111111111111', C = '22222222-2222-4222-8222-222222222222';
const D = '33333333-3333-4333-8333-333333333333', G = '44444444-4444-4444-8444-444444444444';
const id = (value, language = 'en') => `md-${language}-${value}`;
const PNG = Buffer.from('89504e470d0a1a0a00000000', 'hex');
const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
const manga = { id: M, type: 'manga', attributes: { contentRating: 'safe', title: { en: 'Original fixture' }, description: { en: 'Own test content' } } };
const chapter = (value = C, more = {}) => ({ id: value, type: 'chapter', attributes: { chapter: value === C ? '1' : '2', volume: '1', translatedLanguage: 'en', externalUrl: null, pages: 1, isUnavailable: false, ...more }, relationships: [{ type: 'manga', id: M }, { type: 'scanlation_group', id: G, attributes: { name: 'Original creators' } }] });
function fixture(options = {}) {
  const calls = []; let time = 100000, blocked = false;
  const fetchImpl = async (url, init) => {
    const u = new URL(url); calls.push({ url, init });
    const override = await options.respond?.(u, init, calls);
    if (override) return override;
    if (u.hostname === 'api.mangadex.network') return json({});
    if (u.hostname !== 'api.mangadex.org') return new Response(PNG, { headers: { 'content-type': 'image/png', 'x-cache': 'HIT' } });
    if (u.pathname.startsWith('/at-home/')) return json({ result: 'ok', baseUrl: 'https://fixture.mangadex.network', chapter: { hash: 'a'.repeat(32), data: ['1-' + 'b'.repeat(64) + '.png'], dataSaver: ['1-' + 'c'.repeat(64) + '.jpg'] } });
    if (u.pathname.endsWith('/aggregate')) return json({ result: 'ok', volumes: { 1: { volume: '1', chapters: { 1: { chapter: '1', id: C, others: [] }, 2: { chapter: '2', id: D, others: [] } } } } });
    if (u.pathname.startsWith('/chapter/')) return json({ result: 'ok', data: chapter(u.pathname.split('/').at(-1)) });
    if (u.pathname.endsWith('/feed')) return json({ result: 'ok', data: [chapter(), chapter(D)], limit: 24, offset: Number(u.searchParams.get('offset')), total: 2 });
    if (u.pathname === '/manga') return json({ result: 'ok', data: [manga], limit: 24, offset: Number(u.searchParams.get('offset')), total: 1 });
    return json({ result: 'ok', data: manga });
  };
  const config = { language: 'en', fetchImpl, now: () => (time += 1000), isBlocked: async () => blocked, logger: { warn() {} }, ...options.config };
  return { reader: createMangaDexReader(config), config, calls, block: () => { blocked = true; } };
}
const code = value => error => error.code === value && error.message === value;
test('anonymous DTO, hosted list, first/next and proxied image credit', async () => {
  const { reader, calls } = fixture();
  assert.equal(reader.source, 'mangadex-en'); assert.equal(reader.localProgressOnly, true);
  assert.equal((await reader.series(A)).items[0].id, id(M));
  assert.equal((await reader.firstBook(A, id(M))).id, id(C));
  const book = await reader.book(B, id(C));
  assert.equal(book.page, 1); assert.equal(book.downloadable, false); assert.match(book.attribution, /Original creators/);
  assert.equal((await reader.neighbors(A, id(C))).next.id, id(D));
  assert.deepEqual((await reader.page(A, id(C), 1)).bytes, PNG);
  await reader.settle();
  const report = calls.find(x => x.url === 'https://api.mangadex.network/report');
  assert.equal(JSON.parse(report.init.body).success, true);
  for (const { init } of calls) { assert.equal(init.redirect, 'manual'); for (const name of ['authorization', 'cookie', 'via']) assert.equal(init.headers.has(name), false); assert.match(init.headers.get('user-agent'), /Streamio/); }
});
test('rejects malformed accounts and cross-language IDs before transport', async () => {
  const { reader, calls } = fixture();
  await assert.rejects(reader.book('', id(C)), code('reader_auth_required'));
  await assert.rejects(reader.book(A, id(C, 'ar')), code('reader_not_found'));
  assert.equal(calls.length, 0);
});
test('external entries with positive pages and unavailable chapters never become Read', async () => {
  const { reader } = fixture({ respond: u => u.pathname.endsWith('/feed') && json({ result: 'ok', data: [chapter(C, { externalUrl: 'https://publisher.example/read', pages: 1 }), chapter(D, { isUnavailable: true })], limit: 24, offset: 0, total: 30 }) });
  const result = await reader.books(A, id(M));
  assert.equal(result.items.length, 0); assert.equal(result.hasNextPage, true); assert.equal(result.incomplete, true);
  assert.equal(await reader.firstBook(A, id(M)), null);
});
test('owner removal applies after chapter and image metadata caches are warm', async () => {
  const { reader, calls, block } = fixture();
  await reader.page(A, id(C), 1); await reader.settle(); block(); const count = calls.length;
  await assert.rejects(reader.book(A, id(C)), code('reader_not_found'));
  await assert.rejects(reader.page(A, id(C), 1), code('reader_not_found'));
  assert.equal(calls.length, count);
});

test('language, manga identity and malformed group relationships fail closed', async () => {
  for (const alter of [x => { x.attributes.translatedLanguage = 'ar'; }, x => { x.relationships[0].id = D; }, x => { x.relationships.push(x.relationships[0]); }, x => { x.relationships[1].id = '../bad'; }]) {
    const value = chapter(); alter(value);
    const { reader } = fixture({ respond: u => u.pathname.endsWith('/feed') && json({ result: 'ok', data: [value], limit: 24, offset: 0, total: 1 }) });
    await assert.rejects(reader.books(A, id(M)), code('reader_public_unavailable'));
  }
});
test('warm caches enforce chapter, group and source-wide removals independently', async () => {
  for (const mode of ['chapter', 'group', 'source']) {
    let removed = false; const scopes = [];
    const { reader, calls } = fixture({ config: { isBlocked: async scope => { scopes.push(scope); return removed && (mode === 'source' || mode === 'chapter' && scope.chapterId === C || mode === 'group' && scope.groupIds.includes(G)); } } });
    await reader.page(A, id(C), 1); removed = true;
    const atHomeBefore = calls.filter(x => x.url.includes('/at-home/')).length;
    await assert.rejects(reader.page(B, id(C), 1), code('reader_not_found'));
    assert.equal(calls.filter(x => x.url.includes('/at-home/')).length, atHomeBefore);
    assert.ok(scopes.some(x => x.mangaId === M && x.chapterId === C && x.groupIds.includes(G) && x.language === 'en'));
  }
});
test('removal during image fetch prevents bytes from escaping', async () => {
  let removed = false;
  const { reader } = fixture({ config: { isBlocked: async () => removed }, respond: u => { if (u.hostname === 'fixture.mangadex.network') { removed = true; return new Response(PNG, { headers: { 'content-type': 'image/png' } }); } } });
  await assert.rejects(reader.page(A, id(C), 1), code('reader_not_found'));
});
test('removal store exceptions and nonboolean results fail closed', async () => {
  for (const isBlocked of [async () => { throw new Error('secret'); }, async () => undefined]) {
    const { reader, calls } = fixture({ config: { isBlocked } });
    await assert.rejects(reader.book(A, id(C)), code('reader_public_unavailable')); assert.equal(calls.length, 0);
  }
});
test('CDN base, page mappings and counts reject unsafe provider payloads before sockets', async () => {
  const invalid = ['http://fixture.mangadex.network', 'https://127.0.0.1', 'https://169.254.169.254', 'https://[::1]', 'https://mangadex.network.evil.example', 'https://fixture.mangadex.network@evil.example', 'https://x:y@fixture.mangadex.network', 'https://fixture.mangadex.network/?q=secret', 'https://fixture.mangadex.network/#x', 'https://fixture.mangadex.network/%2e%2e', 'https://uploads.mangadex.org.evil.example'];
  for (const baseUrl of invalid) {
    const { reader, calls } = fixture({ respond: u => u.pathname.startsWith('/at-home/') && json({ result: 'ok', baseUrl, chapter: { hash: 'a'.repeat(32), data: ['1-' + 'b'.repeat(64) + '.png'], dataSaver: ['1-' + 'b'.repeat(64) + '.jpg'] } }) });
    await assert.rejects(reader.page(A, id(C), 1), code('reader_public_unavailable'));
    assert.equal(calls.some(x => new URL(x.url).hostname !== 'api.mangadex.org'), false);
  }
  for (const override of [{ hash: '../bad' }, { data: ['https://evil.example/page.png'] }, { data: ['../page.png'] }, { data: [] }, { dataSaver: [] }]) {
    const { reader } = fixture({ respond: u => u.pathname.startsWith('/at-home/') && json({ result: 'ok', baseUrl: 'https://fixture.mangadex.network', chapter: { hash: 'a'.repeat(32), data: ['1-' + 'b'.repeat(64) + '.png'], dataSaver: ['1-' + 'b'.repeat(64) + '.jpg'], ...override } }) });
    await assert.rejects(reader.page(A, id(C), 1), code('reader_public_unavailable'));
  }
});
test('page failure reports failure and next explicit attempt refreshes returned CDN', async () => {
  let failed = false, homes = 0;
  const { reader, calls } = fixture({ respond: u => {
    if (u.pathname.startsWith('/at-home/')) return json({ result: 'ok', baseUrl: `https://node${++homes}.mangadex.network/path`, chapter: { hash: 'a'.repeat(32), data: ['1-' + 'b'.repeat(64) + '.png'], dataSaver: ['1-' + 'c'.repeat(64) + '.jpg'] } });
    if (u.hostname === 'node1.mangadex.network' && !failed) { failed = true; return new Response('', { status: 502 }); }
  } });
  await assert.rejects(reader.page(A, id(C), 1), code('reader_public_unavailable'));
  await reader.settle();
  assert.equal(JSON.parse(calls.at(-1).init.body).success, false);
  assert.deepEqual((await reader.page(A, id(C), 1)).bytes, PNG); assert.equal(homes, 2);
  assert.ok(calls.some(x => x.url.startsWith('https://node2.mangadex.network/path/data/')));
});
test('failed image reports preserve received bytes and cache headers without serving rejected content', async () => {
  const cases = [
    { bytes: 7, response: () => new Response('not png', { headers: { 'content-type': 'image/png', 'x-cache': 'HIT' } }) },
    { bytes: 4, response: () => {
      let chunks = 0;
      return new Response(new ReadableStream({ pull(controller) {
        if (chunks++ === 0) controller.enqueue(new Uint8Array([1, 2, 3, 4]));
        else controller.error(new Error('provider body failed'));
      } }), { headers: { 'content-type': 'image/png', 'x-cache': 'HIT' } });
    } },
    { bytes: 0, response: () => new Response(PNG, { headers: { 'content-type': 'image/png', 'x-cache': 'HIT', 'content-length': String(8 * 1024 * 1024 + 1) } }) },
  ];
  for (const entry of cases) {
    const { reader, calls } = fixture({ respond: u => u.hostname === 'fixture.mangadex.network' && entry.response() });
    await assert.rejects(reader.page(A, id(C), 1), code('reader_public_unavailable'));
    await reader.settle();
    const reports = calls.filter(call => call.url === 'https://api.mangadex.network/report');
    assert.equal(reports.length, 1);
    const report = JSON.parse(reports[0].init.body);
    assert.equal(report.success, false);
    assert.equal(report.bytes, entry.bytes);
    assert.equal(report.cached, true);
  }
});
test('expired AtHome metadata refreshes without hardcoded fallback', async () => {
  let clock = 100000;
  const { reader, calls } = fixture({ config: { now: () => (clock += 1000) } });
  await reader.page(A, id(C), 1); clock += 61000; await reader.page(A, id(C), 1);
  assert.equal(calls.filter(x => x.url.includes('/at-home/')).length, 2);
});
test('429 cooldown is shared across language instances and honors Retry-After', async () => {
  let clock = 100000;
  const { reader, config, calls } = fixture({ config: { now: () => clock }, respond: () => new Response('', { status: 429, headers: { 'retry-after': '120' } }) });
  const arabic = createMangaDexReader({ ...config, language: 'ar' });
  await assert.rejects(reader.series(A), code('reader_busy'));
  clock += 61000; await assert.rejects(arabic.series(A), code('reader_busy')); assert.equal(calls.length, 1);
  clock += 60000; await assert.rejects(arabic.series(A), code('reader_busy')); assert.equal(calls.length, 2);
});
test('shared pacing does not grant each language an independent request budget', async () => {
  const started = []; const fetchImpl = async () => { started.push(performance.now()); return json({ result: 'ok', data: [], limit: 24, offset: 0, total: 0 }); };
  const en = createMangaDexReader({ fetchImpl, language: 'en' }), ar = createMangaDexReader({ fetchImpl, language: 'ar' });
  await Promise.all([en.series(A), ar.series(A), en.series(B), ar.series(B)]);
  assert.equal(started.length, 4); assert.ok(started[3] - started[0] >= 700);
});
test('timeouts reject noncooperative transport and body stalls', async () => {
  for (const respond of [() => new Promise(() => {}), () => new Response(new ReadableStream({ start() {} }), { headers: { 'content-type': 'application/json' } })]) {
    const { reader } = fixture({ respond, config: { timeoutMs: 15 } });
    await assert.rejects(reader.series(A), code('reader_public_unavailable'));
  }
});
test('rejects oversized JSON/image, unsupported MIME and redirect without following', async () => {
  for (const response of [() => new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': String(2 * 1024 * 1024 + 1) } }), () => new Response('', { status: 302, headers: { location: 'https://evil.example' } }), () => new Response('{}', { headers: { 'content-type': 'text/html' } })]) {
    const { reader, calls } = fixture({ respond: response }); await assert.rejects(reader.series(A), code('reader_public_unavailable')); assert.equal(calls.length, 1);
  }
  for (const response of [() => new Response(PNG, { headers: { 'content-type': 'image/png', 'content-length': String(8 * 1024 * 1024 + 1) } }), () => new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }), () => new Response('not png', { headers: { 'content-type': 'image/png' } })]) {
    const { reader } = fixture({ respond: u => u.hostname === 'fixture.mangadex.network' && response() }); await assert.rejects(reader.page(A, id(C), 1), code('reader_public_unavailable'));
  }
});
test('healthy image survives report failure with sanitized bounded diagnostic', async () => {
  const logs = [];
  const { reader } = fixture({ config: { logger: { warn: value => logs.push(value) } }, respond: u => u.hostname === 'api.mangadex.network' && new Response('secret', { status: 502 }) });
  assert.deepEqual((await reader.page(A, id(C), 1)).bytes, PNG);
  await reader.settle();
  assert.deepEqual(logs.map(JSON.parse), [{ surface: 'manga', event: 'mangadex_report_failed', code: 'reader_public_unavailable', timeout: false, status: 502 }]);
});
test('page bounds, invalid queries and configuration fail before image work', async () => {
  for (const options of [{ language: 'fr' }, { timeoutMs: 9000 }, { isBlocked: null }]) assert.throws(() => createMangaDexReader(options));
  const { reader, calls } = fixture();
  await assert.rejects(reader.series(A, { page: 418 }), code('reader_invalid_request'));
  await assert.rejects(reader.series(A, { q: '\0' }), code('reader_invalid_request'));
  await assert.rejects(reader.page(A, id(C), 2), code('reader_not_found'));
  assert.equal(calls.some(x => x.url.includes('/at-home/')), false);
});
test('neighbor aggregate validates IDs and exact manga/group membership', async () => {
  for (const altered of [() => ({ ...chapter(D), relationships: [{ type: 'manga', id: D }] }), () => ({ ...chapter(D), relationships: [{ type: 'manga', id: M }, { type: 'scanlation_group', id: D }] })]) {
    const { reader } = fixture({ respond: u => u.pathname === '/chapter/' + D && json({ result: 'ok', data: altered() }) });
    await assert.rejects(reader.neighbors(A, id(C)), code('reader_public_unavailable'));
  }
});

test('direct chapter response cannot substitute a different requested ID', async () => {
  const { reader } = fixture({ respond: u => u.pathname.startsWith('/chapter/') && json({ result: 'ok', data: chapter(D) }) });
  await assert.rejects(reader.book(A, id(C)), code('reader_public_unavailable'));
});
test('AtHome budget is shared across both languages and capped at forty per minute', async () => {
  let clock = 100000, homes = 0;
  const base = fixture();
  const fetchImpl = async (url, init) => {
    clock += 250;
    if (url.includes('/at-home/')) homes++;
    const response = await base.config.fetchImpl(url, init);
    if (url.includes('/chapter/') && !url.includes('/at-home/')) {
      const payload = await response.json(); payload.data.attributes.translatedLanguage = homes % 2 ? 'ar' : 'en'; return json(payload);
    }
    return response;
  };
  const en = createMangaDexReader({ fetchImpl, now: () => clock, language: 'en', logger: { warn() {} } });
  const ar = createMangaDexReader({ fetchImpl, now: () => clock, language: 'ar', logger: { warn() {} } });
  for (let n = 0; n < 40; n++) {
    const uuid = String(n + 1).padStart(8, '0') + '-2222-4222-8222-222222222222';
    await (n % 2 ? ar : en).page(A, id(uuid, n % 2 ? 'ar' : 'en'), 1);
  }
  await assert.rejects(en.page(A, id('99999999-2222-4222-8222-222222222222'), 1), code('reader_busy'));
  assert.equal(homes, 40);
});

test('final collection page uses sixteen entries and never advertises an invalid next page', async () => {
  const { reader, calls } = fixture({ respond: u => (u.pathname === '/manga' || u.pathname.endsWith('/feed')) && json({ result: 'ok', data: [], limit: 16, offset: 9984, total: 11000 }) });
  assert.equal((await reader.series(A, { page: 417 })).hasNextPage, false);
  assert.equal((await reader.books(A, id(M), { page: 417 })).hasNextPage, false);
  for (const call of calls.filter(x => new URL(x.url).searchParams.has('limit'))) assert.equal(new URL(call.url).searchParams.get('limit'), '16');
});
test('safe raster basenames preserve provider spelling without assuming a hash length', async () => {
  for (const name of ['1-' + 'a'.repeat(32) + '.png', 'original_page-01.png', 'page.1.png']) {
    const { reader, calls } = fixture({ respond: u => u.pathname.startsWith('/at-home/') && json({ result: 'ok', baseUrl: 'https://fixture.mangadex.network', chapter: { hash: 'a'.repeat(32), data: [name], dataSaver: ['small.jpg'] } }) });
    await reader.page(A, id(C), 1); assert.ok(calls.some(x => x.url.endsWith('/' + name)));
  }
});
test('unsupported or unknown ratings cannot bypass catalogue filtering through direct chapter IDs', async () => {
  for (const contentRating of ['erotica', 'pornographic', undefined]) {
    const item = { ...manga, attributes: { ...manga.attributes, contentRating } };
    const { reader, calls } = fixture({ respond: u => u.pathname === '/manga' ? json({ result: 'ok', data: [item], limit: 24, offset: 0, total: 1 }) : u.pathname === '/manga/' + M && json({ result: 'ok', data: item }) });
    assert.equal((await reader.series(A)).items.length, 0);
    await assert.rejects(reader.book(A, id(C)), code('reader_not_found'));
    await assert.rejects(reader.page(A, id(C), 1), code('reader_not_found'));
    assert.equal(calls.some(x => x.url.includes('/at-home/')), false);
  }
});

test('local progress remains account and language scoped without upstream writes', async t => {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'streamio-mangadex-'));
  t.after(() => rm(dataDirectory, { recursive: true, force: true }));
  const { reader, calls } = fixture();
  const wrapped = createReaderProgress({ reader, dataDirectory, localOnly: true });
  await wrapped.progress(A, id(C), { page: 1, completed: true });
  assert.equal((await wrapped.book(A, id(C))).completed, true);
  assert.equal((await wrapped.book(B, id(C))).completed, false);
  const arabic = fixture({ config: { language: 'ar' }, respond: u => u.pathname.startsWith('/chapter/') && json({ result: 'ok', data: chapter(C, { translatedLanguage: 'ar' }) }) });
  const arProgress = createReaderProgress({ reader: arabic.reader, dataDirectory, localOnly: true });
  const arBook = await arProgress.book(A, id(C, 'ar'));
  assert.equal(arBook.completed, false); assert.equal(arBook.direction, 'rtl');
  assert.equal(calls.some(x => x.init.method !== 'GET'), false);
  assert.equal(arabic.calls.some(x => x.init.method !== 'GET'), false);
});
test('1002 chapter navigation uses one bounded aggregate and exact neighbor metadata', async () => {
  const chapterId = n => String(n).padStart(8, '0') + '-2222-4222-8222-222222222222';
  const rows = Object.fromEntries(Array.from({ length: 1002 }, (_, n) => [n + 1, { chapter: String(n + 1), id: chapterId(n + 1), others: [] }]));
  const { reader, calls } = fixture({ respond: u => {
    if (u.pathname.endsWith('/aggregate')) return json({ result: 'ok', volumes: { 1: { volume: '1', chapters: rows } } });
    if (u.pathname.startsWith('/chapter/')) return json({ result: 'ok', data: chapter(u.pathname.split('/').at(-1)) });
  } });
  const result = await reader.neighbors(A, id(chapterId(500)));
  assert.equal(result.previous.id, id(chapterId(499))); assert.equal(result.next.id, id(chapterId(501)));
  assert.equal(calls.filter(x => x.url.includes('/aggregate')).length, 1);
  assert.equal(calls.some(x => x.url.includes('/feed')), false);
  const aggregate = new URL(calls.find(x => x.url.includes('/aggregate')).url);
  assert.equal(aggregate.searchParams.get('translatedLanguage[]'), 'en'); assert.equal(aggregate.searchParams.get('groups[]'), G);
});
test('missing previous chapter does not suppress independently verified next chapter', async () => {
  const P = '55555555-5555-4555-8555-555555555555';
  const { reader } = fixture({ config: { isBlocked: async ({ chapterId }) => chapterId === P }, respond: u => u.pathname.endsWith('/aggregate') && json({ result: 'ok', volumes: { 1: { volume: '1', chapters: { 0: { chapter: '0', id: P, others: [] }, 1: { chapter: '1', id: C, others: [] }, 2: { chapter: '2', id: D, others: [] } } } } }) });
  const result = await reader.neighbors(A, id(C)); assert.equal(result.previous, null); assert.equal(result.next.id, id(D));
});
test('response stream exceeding byte limit is cancelled even without content length', async () => {
  let cancelled = false;
  const { reader } = fixture({ respond: () => new Response(new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); }, cancel() { cancelled = true; } }), { headers: { 'content-type': 'application/json' } }) });
  await assert.rejects(reader.series(A), code('reader_public_unavailable')); assert.equal(cancelled, true);
});
test('queue and in-flight requests remain bounded when provider stalls', async () => {
  let requests = 0;
  const { reader } = fixture({ config: { timeoutMs: 20 }, respond: () => { requests++; return new Promise(() => {}); } });
  const results = await Promise.allSettled(Array.from({ length: 30 }, () => reader.series(A)));
  assert.equal(results.every(x => x.status === 'rejected'), true);
  assert.ok(results.some(x => x.reason.code === 'reader_busy')); assert.ok(requests <= 4);
});

test('stalled report does not delay image or other-language content and settle drains acknowledgements', async () => {
  let release, started; const reportStarted = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const { reader, config, calls } = fixture({ respond: async u => {
    if (u.hostname === 'api.mangadex.network') { started(); await gate; return json({}); }
  } });
  const arabic = createMangaDexReader({ ...config, language: 'ar' });
  const page = reader.page(A, id(C), 1);
  await reportStarted;
  try {
    const outcome = await Promise.race([page.then(() => 'image'), new Promise(resolve => setTimeout(() => resolve('blocked'), 75))]);
    assert.equal(outcome, 'image');
    assert.equal((await arabic.series(B)).items.length, 1);
    let settled = false; const drain = reader.settle().then(() => { settled = true; });
    await new Promise(resolve => setImmediate(resolve)); assert.equal(settled, false);
    const payload = JSON.parse(calls.find(x => x.url.endsWith('/report')).init.body);
    assert.deepEqual({ success: payload.success, cached: payload.cached, bytes: payload.bytes }, { success: true, cached: true, bytes: PNG.length });
    assert.ok(Number.isInteger(payload.duration) && payload.duration >= 0);
    release(); await drain; assert.equal(settled, true); await reader.settle();
  } finally { release(); await page; await reader.settle?.(); }
});

test('shared pending report capacity reserves before image fetch and only one report runs', async () => {
  let release, active = 0, maximum = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const { reader, config, calls } = fixture({ respond: async u => {
    if (u.hostname === 'api.mangadex.network') { active++; maximum = Math.max(maximum, active); await gate; active--; return json({}); }
    if (u.pathname === '/chapter/' + D) return json({ result: 'ok', data: chapter(D, { translatedLanguage: 'ar' }) });
  } });
  const arabic = createMangaDexReader({ ...config, language: 'ar' });
  try {
    for (let n = 0; n < 8; n++) await (n % 2 ? arabic : reader).page(A, id(n % 2 ? D : C, n % 2 ? 'ar' : 'en'), 1);
    const imagesBefore = calls.filter(x => new URL(x.url).hostname === 'fixture.mangadex.network').length;
    assert.equal(imagesBefore, 8);
    await assert.rejects(arabic.page(B, id(D, 'ar'), 1), code('reader_busy'));
    assert.equal(calls.filter(x => new URL(x.url).hostname === 'fixture.mangadex.network').length, imagesBefore);
    assert.equal(calls.filter(x => x.url.endsWith('/report')).length, 1);
    assert.equal((await reader.series(B)).items.length, 1);
  } finally { release(); await Promise.all([reader.settle?.(), arabic.settle?.()]); }
  assert.equal(maximum, 1);
  assert.equal(calls.filter(x => x.url.endsWith('/report')).length, 8);
  await reader.page(A, id(C), 1); await reader.settle();
  assert.equal(calls.filter(x => x.url.endsWith('/report')).length, 9);
});

test('settle bounds stalled reports and emits sanitized timeout diagnostics', async () => {
  const logs = [];
  const { reader } = fixture({ config: { timeoutMs: 40, logger: { warn: value => logs.push(JSON.parse(value)) } }, respond: u => u.hostname === 'api.mangadex.network' && new Promise(() => {}) });
  assert.deepEqual((await reader.page(A, id(C), 1)).bytes, PNG);
  await reader.settle();
  assert.deepEqual(logs, [{ surface: 'manga', event: 'mangadex_report_failed', code: 'reader_public_unavailable', timeout: true }]);
  await reader.settle(); assert.equal(logs.length, 1);
});

test('deferred report 429 applies shared cooldown and settle releases reserved capacity', async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const logs = [];
  const { reader, config, calls } = fixture({ config: { logger: { warn: value => logs.push(JSON.parse(value)) } }, respond: async u => {
    if (u.hostname === 'api.mangadex.network') { await gate; return new Response('', { status: 429, headers: { 'retry-after': '120' } }); }
  } });
  const ar = createMangaDexReader({ ...config, language: 'ar' });
  await reader.page(A, id(C), 1);
  release(); await reader.settle();
  const before = calls.length;
  await assert.rejects(ar.series(B), code('reader_busy'));
  assert.equal(calls.length, before);
  assert.deepEqual(logs, [{ surface: 'manga', event: 'mangadex_report_failed', code: 'reader_busy', timeout: false, status: 429 }]);
  await reader.settle();
});

test('deferred report shares real request pacing with other-language content', async () => {
  const starts = [], base = fixture();
  const fetchImpl = async (url, init) => { starts.push({ at: performance.now(), url }); return base.config.fetchImpl(url, init); };
  const en = createMangaDexReader({ fetchImpl, language: 'en' });
  const ar = createMangaDexReader({ fetchImpl, language: 'ar' });
  await en.page(A, id(C), 1);
  await Promise.all([ar.series(B), en.settle()]);
  assert.equal(starts.filter(x => x.url.endsWith('/report')).length, 1);
  for (let n = 1; n < starts.length; n++) assert.ok(starts[n].at - starts[n - 1].at >= 230, 'Report and content requests must share 250ms pacing');
});

test('close prevents late metadata work from admitting an untracked image or report', async () => {
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const { reader, calls } = fixture({ respond: async u => {
    if (u.pathname.startsWith('/at-home/')) { entered(); await gate; }
  } });
  const page = reader.page(A, id(C), 1);
  await started;
  reader.close(); await reader.settle(); release();
  await assert.rejects(page, code('reader_busy'));
  assert.equal(calls.some(x => new URL(x.url).hostname === 'fixture.mangadex.network'), false);
  assert.equal(calls.some(x => x.url.endsWith('/report')), false);
});

test('close keeps an already reserved image report until its attempt finishes', async () => {
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const { reader } = fixture({ respond: async u => {
    if (u.hostname === 'fixture.mangadex.network') { entered(); await gate; }
  } });
  const page = reader.page(A, id(C), 1); await started; reader.close();
  let settled = false; const drain = reader.settle().then(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(settled, false);
  release(); await page; await drain; assert.equal(settled, true);
  await assert.rejects(reader.page(A, id(C), 1), code('reader_busy'));
});
