// Fully synthetic provider responses. These tests must never contact a live API.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMangaCatalog, CatalogError, PROVIDERS, validateSearchOptions, CATALOG_API,
  CATALOG_PAGE_SIZE, MAX_TITLE_BATCH, MAX_PROVIDER_BODY_BYTES, BLOCKED_GENRES,
  canonicalSeriesId, canonicalMangaId, normalizeTitle, fromMangaUpdates, officialLink,
  safeImage, plainText, matchedOn, dedupe, mangaUpdatesCover, officialReadingFromDescription,
} from './integrations/manga-catalog.mjs';
import { resolveArabicAlias } from './integrations/manga-aliases.mjs';

const record = (id = 55099564912, extra = {}) => ({
  series_id: id, title: `Work ${id}`, url: `https://www.mangaupdates.com/series/${BigInt(id).toString(36)}/work`,
  associated: [{ title: '原題' }], description: 'A <i>story</i> &amp; more<br>Line two',
  type: 'Manga', year: '1997', bayesian_rating: 8.89, rating_votes: 10,
  genres: [{ genre: 'Action' }], rank: { lists: { reading: 25 } },
  image: { url: { original: 'https://cdn.mangaupdates.com/image/a.jpg' } },
  status: '10 Volumes (Ongoing)', latest_chapter: 123,
  ...extra,
});
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', ...headers },
});
const page = (records, options = {}) => ({
  total_hits: records.length, page: 1, per_page: CATALOG_PAGE_SIZE,
  results: records.map(value => ({ record: value, hit_title: value.title })), ...options,
});
function fake(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const input = init.body === undefined ? undefined : JSON.parse(init.body);
    calls.push({ url, init, input });
    if (handler) return handler(url, input, init, calls);
    if (input) return json(page([record()], { page: input.page }));
    return json(record(url.split('/').at(-1)));
  };
  return { calls, fetchImpl };
}
const catalog = (upstream, options = {}) => createMangaCatalog({ fetchImpl: upstream.fetchImpl, minIntervalMs: 0, ...options });
const errorCode = (code, status) => error => error instanceof CatalogError && error.code === code && (!status || error.status === status);

test('source contract is explicit, immutable and uses only documented available filters', () => {
  assert.deepEqual(Object.keys(PROVIDERS), ['mangaupdates']);
  const source = PROVIDERS.mangaupdates;
  assert.equal(source.covers, true);
  assert.equal(source.readerAllowed, false);
  assert.match(source.attribution, /MangaUpdates/);
  assert.equal(Object.isFrozen(source.filters.sorts[0]), true);
  assert.deepEqual(source.filters.statuses.map(value => value.value), ['', 'completed']);
  assert.deepEqual(validateSearchOptions(), { source: 'mangaupdates', query: '', genre: '', sort: 'auto', kind: '', status: '', page: 1 });
  assert.equal(validateSearchOptions({ query: ' Naruto ', sort: undefined }).query, 'Naruto');
});

test('queries, source, filters and pagination are validated before any upstream calls', async () => {
  const upstream = fake(); const api = catalog(upstream);
  const invalid = [null, [], { source: 'anilist' }, { source: '__proto__' }, { query: ['a'] }, { query: null },
    { query: 'x'.repeat(101) }, { query: '\u0000' }, { query: '\u202e' }, { query: '!!!' },
    { genre: 'Adult' }, { genre: 'Lolicon' }, { genre: ['Action'] }, { genre: 'unknown' },
    { sort: 'TRENDING_DESC' }, { sort: 'rank' }, { sort: '' }, { kind: 'Novel' }, { kind: 'manga' },
    { status: 'ongoing' }, { page: 0 }, { page: 51 }, { page: '1' }, { page: NaN },
    { page: Infinity }, { unsafe: true }];
  for (const options of invalid) await assert.rejects(api.search(options), errorCode('invalid_search', 400));
  assert.equal(upstream.calls.length, 0);
  await api.search({ query: 'ナルト', page: 50 });
  assert.equal(upstream.calls.length, 1);
});

test('search sends bounded filters and deterministic options to MangaUpdates only', async () => {
  const upstream = fake((_url, input) => json(page([record(1, { type: 'Manhwa', genres: [{ genre: 'Romance' }] })], { page: input.page, total_hits: 60 })));
  const result = await catalog(upstream).search({ query: 'Hello', genre: 'Romance', sort: 'title', kind: 'Manhwa', status: 'completed', page: 2 });
  const call = upstream.calls[0];
  assert.equal(call.url, `${CATALOG_API}/series/search`);
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.redirect, 'error');
  assert.equal(call.init.headers.Authorization, undefined);
  assert.deepEqual(call.input, { search: 'Hello', stype: 'title', page: 2, perpage: 25, type: ['Manhwa'],
    orderby: 'title', genre: ['Romance'], exclude_genre: [...BLOCKED_GENRES], include_rank_metadata: true, filters: ['completed'] });
  assert.equal(result.page, 2); assert.equal(result.hasNextPage, true); assert.equal(result.source, 'mangaupdates');
});

test('cache keys separate every filter and do not normalize distinct provider queries', async () => {
  const upstream = fake(); const api = catalog(upstream);
  for (const options of [{}, { query: 'a' }, { query: 'A' }, { query: 'á' }, { genre: 'Action' }, { sort: 'title' },
    { kind: 'Manga' }, { status: 'completed' }, { page: 2 }]) {
    await api.search(options); await api.search(options);
  }
  assert.equal(upstream.calls.length, 9);
  await assert.rejects(api.search({ source: 'anilist' }), errorCode('invalid_search'));
  assert.equal(upstream.calls.length, 9, 'invalid source cannot receive a cached result');
});

test('identical concurrent requests coalesce, detail cache is separate, and token budget is bounded', async () => {
  const upstream = fake(); const api = catalog(upstream, { perMinute: 3, now: () => 0 });
  await Promise.all([api.search({ query: 'x' }), api.search({ query: 'x' })]);
  await api.title('mu-1'); await api.search({ query: 'y' });
  await assert.rejects(api.search({ query: 'z' }), errorCode('provider_busy', 429));
  await api.search({ query: 'x' });
  assert.equal(upstream.calls.length, 3);
});

test('normalization preserves honest metadata; no artwork, chapter totals or reader links are invented', () => {
  const item = fromMangaUpdates(record(55099564912, { title: 'One Piece', externalLinks: [{ url: 'https://scan.example/a' }] }));
  assert.equal(item.id, 'mu-55099564912'); assert.equal(item.title, 'One Piece');
  assert.equal(item.sourceUrl, 'https://www.mangaupdates.com/series/pb8uwds/work');
  assert.equal(item.country, null); assert.equal(item.titles.english, null);
  assert.equal(item.score, 89); assert.equal(item.popularity, 25);
  assert.equal(item.chapters, null); assert.equal(item.volumes, null);
  assert.deepEqual([item.cover, item.banner, item.color], [null, null, null]);
  assert.equal(item.reading[0].url, 'https://mangaplus.shueisha.co.jp/titles/100020'); assert.equal(item.reading[0].mode, 'external'); assert.equal(item.readerAllowed, false);
  assert.equal(item.description, 'A story & more\nLine two');
  assert.equal(fromMangaUpdates(record(1, { year: '1997-1998', bayesian_rating: 11, status: null })).year, null);
  assert.equal(fromMangaUpdates(record(1, { year: 'Unknown', bayesian_rating: 11 })).score, null);
});

test('adult filtering is enforced independently of upstream exclusions, including late genre positions', async () => {
  const records = BLOCKED_GENRES.map((genre, index) => record(index + 1, { genres: [{ genre }] }));
  records.push(record(20, { isAdult: true }), record(21, { adult: true }), record(22, { nsfw: true }),
    record(23, { genres: [...Array.from({ length: 50 }, () => ({ genre: 'Action' })), { genre: 'Adult' }] }),
    record(24, { type: 'Novel' }), record(25), record(25));
  const api = catalog(fake(() => json(page(records))));
  assert.deepEqual((await api.search()).items.map(item => item.id), ['mu-25']);
  await assert.rejects(catalog(fake(() => json(record(1, { genres: [{ genre: 'Smut' }] })))).title('mu-1'), errorCode('not_found', 404));
  assert.ok(fromMangaUpdates(record(2, { genres: [{ genre: 'Shounen Ai' }] })), 'romance demographic alone is not an adult flag');
});

test('malformed responses and oversized bodies fail clearly rather than return empty success', async () => {
  const bodies = [null, {}, { results: [] }, page([], { results: {} }), page([], { total_hits: '2' }),
    page([], { page: 2 }), page([], { per_page: 0 }), page([], { results: [null] }),
    page([], { results: [{ record: null }] }), page([record(1, { genres: {} })]),
    page([{}]), page([record(0)]), page([record(1, { title: '' })]), page([record(1, { type: null })]),
    page([record(1)], { total_hits: 0 }), page([], { per_page: 100 }),
    page([record(1, { genres: ['Action'] })]), page([], { results: Array.from({ length: 101 }, () => ({ record: record() })), per_page: 100 })];
  for (const body of bodies) await assert.rejects(catalog(fake(() => json(body))).search(), errorCode('provider_failed', 503));
  for (const response of [new Response('not json', { headers: { 'content-type': 'application/json' } }),
    new Response('<html>Blocked</html>', { headers: { 'content-type': 'text/html' } }),
    new Response('x'.repeat(MAX_PROVIDER_BODY_BYTES + 1), { headers: { 'content-type': 'application/json' } }),
    json({}, 200, { 'content-length': String(MAX_PROVIDER_BODY_BYTES + 1) })]) {
    await assert.rejects(catalog(fake(() => response)).search(), errorCode('provider_failed', 503));
  }
});

test('successful empty searches are distinct from network, status and timeout failures', async () => {
  const empty = await catalog(fake(() => json(page([])))).search({ query: 'missing' });
  assert.deepEqual(empty.items, []); assert.equal(empty.hasNextPage, false);
  for (const handler of [() => { throw new TypeError('offline'); }, () => json({}, 503), () => json({}, 404),
    () => { throw new DOMException('timed out', 'TimeoutError'); }]) {
    await assert.rejects(catalog(fake(handler)).search(), errorCode('provider_failed', 503));
  }
});

test('429 integer Retry-After blocks later requests and does not perform hidden retries', async () => {
  let time = 0; let busy = true;
  const upstream = fake(() => busy ? json({}, 429, { 'retry-after': '30' }) : json(page([])));
  const api = catalog(upstream, { now: () => time });
  await assert.rejects(api.search(), errorCode('provider_busy', 429));
  time = 29999; await assert.rejects(api.search({ query: 'next' }), errorCode('provider_busy', 429));
  assert.equal(upstream.calls.length, 1);
  busy = false; time = 30000; await api.search({ query: 'next' });
  assert.equal(upstream.calls.length, 2);
});

test('429 HTTP-date and malformed Retry-After get safe backoff', async () => {
  for (const [header, interval] of [['Thu, 01 Jan 1970 00:02:00 GMT', 120000], ['-20', 60000], ['invalid', 60000]]) {
    let time = 0; const upstream = fake(() => json({}, 429, { 'retry-after': header }));
    const api = catalog(upstream, { now: () => time });
    await assert.rejects(api.search(), errorCode('provider_busy'));
    time = interval - 1; await assert.rejects(api.search({ query: 'x' }), errorCode('provider_busy'));
    assert.equal(upstream.calls.length, 1);
    time = interval; await assert.rejects(api.search({ query: 'x' }), errorCode('provider_busy'));
    assert.equal(upstream.calls.length, 2);
  }
});

test('provider request queue spaces calls and bounds parallel work', async () => {
  let time = 0; const delays = []; const started = [];
  const upstream = fake((_url, input) => { started.push(time); return json(page([], { page: input.page })); });
  const api = catalog(upstream, { now: () => time, minIntervalMs: 1000, sleep: async ms => { delays.push(ms); time += ms; } });
  await Promise.all(['a', 'b', 'c'].map(query => api.search({ query })));
  assert.deepEqual(started, [0, 1000, 2000]); assert.deepEqual(delays, [1000, 1000]);
  const results = await Promise.allSettled(Array.from({ length: 40 }, (_value, index) => api.search({ query: `q${index}` })));
  assert.ok(results.some(result => result.status === 'rejected' && result.reason.code === 'provider_busy'));
});

test('stale cache is visibly marked, expires after grace, and cannot resurrect a removed title', async () => {
  let time = 0, mode = 'ok';
  const upstream = fake(() => mode === 'ok' ? json(record(1)) : json({}, mode === 'gone' ? 404 : 503));
  const api = catalog(upstream, { now: () => time });
  await api.title('mu-1'); mode = 'failed'; time = 2 * 60 * 60_000;
  const stale = await api.title('mu-1'); assert.equal(stale.stale, true); assert.equal(stale.warning, 'provider_failed');
  mode = 'gone'; await assert.rejects(api.title('mu-1'), errorCode('not_found', 404));
  mode = 'failed'; await assert.rejects(api.title('mu-1'), errorCode('provider_failed'));
  time = 26 * 60 * 60_000;
  await assert.rejects(api.title('mu-1'), errorCode('provider_failed'));
});

test('canonical IDs preserve int64 precision, reject alternate encodings, and never call AniList', async () => {
  const valid = ['1', '55099564912', '9007199254740993', '9223372036854775807'];
  for (const id of valid) assert.equal(canonicalSeriesId(id), id);
  for (const id of ['0', '01', '-1', '+1', '1e3', '1.0', ' 1', '9223372036854775808', '1/2', 9007199254740992, null]) assert.equal(canonicalSeriesId(id), null);
  assert.equal(canonicalMangaId('al-1'), null); assert.equal(canonicalMangaId('mu-01'), null);
  const upstream = fake(); const api = catalog(upstream);
  for (const id of ['al-30013', 'mu-01', 'mu-0', 'mu-9223372036854775808', 'mu-1/../../a']) await assert.rejects(api.title(id), errorCode('not_found', 404));
  assert.equal(upstream.calls.length, 0);
  const large = '9223372036854775807';
  const raw = JSON.stringify(record(large)).replace(`"series_id":"${large}"`, `"series_id":${large}`);
  const precise = await catalog(fake(() => new Response(raw, { headers: { 'content-type': 'application/json' } }))).title(`mu-${large}`);
  assert.equal(precise.item.id, `mu-${large}`);
  assert.equal(precise.item.title, `Work ${large}`);
});

test('detail must match the requested exact ID and malformed detail is not a missing title', async () => {
  for (const response of [record(2), {}, null, { series_id: 1 }, record(1, { title: [] })])
    await assert.rejects(catalog(fake(() => json(response))).title('mu-1'), errorCode('provider_failed'));
  await assert.rejects(catalog(fake(() => json({}, 404))).title('mu-1'), errorCode('not_found', 404));
});

test('library hydration has a small hard call bound, preserves order, skips unavailable legacy IDs and propagates outages', async () => {
  const upstream = fake((url) => url.endsWith('/2') ? json({}, 404) : json(record(url.split('/').at(-1))));
  const api = catalog(upstream);
  const result = await api.titles(['mu-3', 'al-2', 'mu-1', 'mu-3', 'mu-2']);
  assert.deepEqual(result.items.map(item => item.id), ['mu-3', 'mu-1']);
  assert.deepEqual(result.unavailable, ['al-2', 'mu-2']); assert.equal(upstream.calls.length, 3);
  await api.titles(['mu-3', 'mu-1']); assert.equal(upstream.calls.length, 3);
  await assert.rejects(api.titles(Array.from({ length: MAX_TITLE_BATCH + 1 }, (_, i) => `mu-${i + 10}`)), errorCode('too_many_titles', 400));
  assert.equal(upstream.calls.length, 3);
  const fail = catalog(fake(() => json({}, 503)));
  await assert.rejects(fail.titles(['mu-1']), errorCode('provider_failed'));
  assert.deepEqual((await api.titles(['al-1'])).items, []);
});

test('malicious links cannot enter artwork, provider URLs or reading links', () => {
  for (const url of ['javascript:alert(1)', 'https://evil.test/a', 'http://www.viz.com/a', 'https://www.viz.com.evil.test/a',
    'https://www.viz.com@evil.test/a', 'https://x@www.viz.com/a', 'https://www.viz.com:444/a',
    'https://www.viz.com/\nfoo', 'https://www.viz.com/%0afoo', 'https://www.viz.com\\@evil.test/a']) {
    assert.equal(officialLink({ url }), null, url); assert.equal(safeImage(url), null);
  }
  assert.equal(officialLink({ url: 'https://mangaplus.shueisha.co.jp/titles/100020', language: 'English' }).site, 'MANGA Plus');
  for (const url of ['https://evil.test/a', 'https://www.mangaupdates.com/series/2', 'https://www.mangaupdates.com/groups/1',
    'https://www.mangaupdates.com/series/1?redirect=https://evil.test']) {
    assert.equal(fromMangaUpdates(record(1, { url })).sourceUrl, 'https://www.mangaupdates.com/series/1');
  }
  assert.equal(safeImage('https://cdn.mangaupdates.com/image/1.jpg'), null);
  assert.equal(safeImage('https://s4.anilist.co/file/1.jpg'), null);
  assert.doesNotMatch(plainText('[scan](https://pirate.test/read) https://pirate.test/a'), /pirate|https/);
});

test('Arabic normalization is cautious and aliases remain a reviewed subset', () => {
  assert.equal(normalizeTitle('وَن بِيـس'), normalizeTitle('ون بيس'));
  assert.equal(normalizeTitle('إلى'), normalizeTitle('الي'));
  assert.equal(normalizeTitle('على'), normalizeTitle('علي'));
  assert.notEqual(normalizeTitle('قصة'), normalizeTitle('قصه'));
  assert.notEqual(normalizeTitle('سؤال'), normalizeTitle('سوال'));
  assert.equal(resolveArabicAlias('وَن بِيـس').searchTitle, 'One Piece');
  assert.equal(resolveArabicAlias('ون بيس مغامرات'), null);
  assert.equal(resolveArabicAlias('غير معروف'), null);
});

test('known Arabic alias uses one bounded canonical query and marks match provenance honestly', async () => {
  const upstream = fake(() => json(page([record(1, { title: 'One Piece' }), record(2, { title: 'One Piece Party' })])));
  const result = await catalog(upstream).search({ query: 'وَن بِيـس' });
  assert.equal(upstream.calls.length, 1); assert.equal(upstream.calls[0].input.search, 'One Piece');
  assert.equal(result.items[0].matchedOn, 'Arabic alias (reviewed)');
  assert.equal(result.items[0].matchOrigin, 'reviewed-arabic-alias');
  assert.equal(result.items[1].matchedOn, null, 'a spinoff is not assigned the main title alias');
  assert.deepEqual(result.items[1].arabicAliases, []);
  assert.equal(result.aliasSearch.origin, 'reviewed-arabic-alias');
  assert.equal(matchedOn(result.items[0], 'ون بيس'), 'Arabic alias (reviewed)');
});

test('unknown Arabic titles go to the provider unchanged; provider aliases are distinct from local aliases', async () => {
  const upstream = fake(() => json(page([record(1, { title: 'Unknown Work', associated: [{ title: 'عنوان عربي' }] })])));
  const result = await catalog(upstream).search({ query: 'عنوان عربي' });
  assert.equal(upstream.calls[0].input.search, 'عنوان عربي');
  assert.equal(result.items[0].matchedOn, 'Alternative title');
  assert.equal(result.items[0].matchOrigin, 'provider-title');
  assert.equal(result.aliasSearch, undefined);
});

test('home labels distinguish catalogue additions from releases and repeated home calls hit cache', async () => {
  const upstream = fake(); const api = catalog(upstream);
  const home = await api.home({ source: 'mangaupdates', genre: 'Action' });
  assert.deepEqual(upstream.calls.map(call => call.input.orderby), ['week_pos', 'rating', 'date_added']);
  assert.equal(home.shelfLabels.newReleases, 'Recently added'); assert.equal(home.source, 'mangaupdates');
  assert.equal(home.genres.includes('Adult'), false); assert.equal(home.genres.includes('Hentai'), false);
  await api.home({ source: 'mangaupdates', genre: 'Action' }); assert.equal(upstream.calls.length, 3);
});

test('compatibility helpers preserve literal text and deduplicate titles', () => {
  const item = { id: 'mu-1', title: 'X', year: 2020, titles: { english: 'Attack on Titan', romaji: 'Shingeki no Kyojin', native: '進撃の巨人', alternatives: ['SnK'] } };
  assert.equal(matchedOn(item, 'shingeki'), 'Romanized title');
  assert.equal(matchedOn(item, '進撃'), 'Original title'); assert.equal(matchedOn(item, 'snk'), 'Alternative title');
  assert.equal(dedupe([item, { ...item }, { ...item, id: 'mu-2' }]).length, 1);
  assert.equal(plainText('A <i>story</i> &amp; more<br>Line two<script>x</script>'), 'A story & more\nLine twox');
});

test("default provider timeout is bounded at 20 seconds", async () => {
  const original = AbortSignal.timeout; const deadlines = [];
  AbortSignal.timeout = function (ms) { deadlines.push(ms); return original(ms); };
  try {
    await catalog(fake()).search({ query: "timeout-check" });
    assert.deepEqual(deadlines, [20000]);
    assert.throws(() => createMangaCatalog({ timeoutMs: 30001 }), TypeError);
  } finally { AbortSignal.timeout = original; }
});

test("blank-query browsing omits optional search field rejected by the live API", async () => {
  const upstream = fake((_url, input) => {
    if (input.search === "") return json({ status: "exception", reason: "Field Validation Error", context: { search: [{ index: 0, errors: ["Length must be between 1 and 400"] }] } }, 400);
    return json(page([record()], { page: input.page }));
  });
  const api = catalog(upstream);
  const home = await api.home();
  assert.equal(home.trending.length, 1);
  await api.search({ genre: "Action" });
  assert.equal(upstream.calls.length, 4);
  assert.ok(upstream.calls.every(call => !Object.hasOwn(call.input, "search")));
  await api.search({ query: "One Piece" });
  assert.equal(upstream.calls[4].input.search, "One Piece");
});


test('recommended sort uses relevance for keywords and Arabic aliases, weekly popularity for browsing', async () => {
  const upstream = fake((_url, input) => {
    if (input.orderby === 'rank') return json({ status: 'exception' }, 500);
    if (!input.search && input.orderby === 'score') return json({ status: 'exception' }, 400);
    return json(page([record(1, { title: 'One Piece' })]));
  });
  const api = catalog(upstream);
  const browse = await api.search();
  const keyword = await api.search({ query: 'One Piece' });
  const arabic = await api.search({ query: 'ون بيس' });
  const blankRelevance = await api.search({ sort: 'score' });
  const explicitRelevance = await api.search({ query: 'One Piece', sort: 'score' });
  assert.deepEqual(upstream.calls.map(call => call.input.orderby), ['week_pos', 'score', 'score', 'week_pos', 'score']);
  assert.equal(Object.hasOwn(upstream.calls[0].input, 'search'), false);
  assert.equal(Object.hasOwn(upstream.calls[3].input, 'search'), false);
  assert.equal(upstream.calls[2].input.search, 'One Piece');
  assert.equal(browse.filters.sort, 'auto'); assert.equal(browse.effectiveSort, 'week_pos');
  assert.equal(keyword.filters.sort, 'auto'); assert.equal(keyword.effectiveSort, 'score');
  assert.equal(arabic.effectiveSort, 'score'); assert.equal(arabic.items[0].matchOrigin, 'reviewed-arabic-alias');
  assert.equal(blankRelevance.filters.sort, 'score'); assert.equal(blankRelevance.effectiveSort, 'week_pos');
  assert.equal(explicitRelevance.effectiveSort, 'score');
  assert.equal(PROVIDERS.mangaupdates.filters.sorts.some(option => option.value === 'rank'), false);
  await assert.rejects(api.search({ query: 'One Piece', sort: 'rank' }), errorCode('invalid_search', 400));
  assert.equal(upstream.calls.length, 5);
});

test('provider covers are exact source-linked raster paths only and do not grant reading rights',()=>{
 const url='https://cdn.mangaupdates.com/image/i531056.jpg';
 const item=fromMangaUpdates(record(1,{image:{url:{original:url}}}));assert.equal(item.cover,url);assert.equal(item.readerAllowed,false);
 for(const value of ['http://cdn.mangaupdates.com/image/i1.jpg','https://evil.test/image/i1.jpg','https://cdn.mangaupdates.com.evil.test/image/i1.jpg','https://cdn.mangaupdates.com/image/i1.svg','https://cdn.mangaupdates.com/image/i1.jpg?token=private','https://cdn.mangaupdates.com/image/../secret','data:image/png;base64,x',null])assert.equal(mangaUpdatesCover(value),null);
 assert.equal(fromMangaUpdates(record(2,{image:{url:{original:'https://evil.test/a',thumb:'https://cdn.mangaupdates.com/image/thumb/i2.png'}}})).cover,'https://cdn.mangaupdates.com/image/thumb/i2.png');
});

test('official reading links come only from labeled source sections and approved publisher hosts',()=>{
 const text='[English](https://www.viz.com/unrelated)\n**Official Translations:**\n[English](https://mangaplus.shueisha.co.jp/titles/100020), [Scan](https://scan.example/chapter), [Wrong](https://mangaplus.shueisha.co.jp.evil.test/a)\n\n**Fan works:**\n[English](https://www.viz.com/unrelated)';
 const got=officialReadingFromDescription(text);assert.equal(got.length,1);assert.equal(got[0].language,'English');assert.equal(got[0].mode,'external');assert.equal(got[0].url,'https://mangaplus.shueisha.co.jp/titles/100020');assert.deepEqual(officialReadingFromDescription(null),[]);
});
