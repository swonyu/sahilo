import test from 'node:test';
import assert from 'node:assert/strict';
import { createMangaCovers, matchCover } from './integrations/manga-covers.mjs';
import { createMangaCatalog } from './integrations/manga-catalog.mjs';
const item = { id: 'mu-1', title: 'One Piece', titles: { alternatives: ['ワンピース'] }, authors: ['Eiichiro Oda'] };
const book = (extra = {}) => ({ key: '/works/OL123W', title: 'One Piece, Vol. 1', cover_i: 1234, author_name: ['Eiichiro Oda'], subject: ['Manga', 'Adventure'], ...extra });
const response = docs => new Response(JSON.stringify({ docs }), { headers: { 'Content-Type': 'application/json' } });
const options = { minIntervalMs: 0, sleep: async () => {} };
test('verified edition cover uses only Open Library cover id and work links', () => {
  assert.deepEqual(matchCover(item, [book()]), { url: 'https://covers.openlibrary.org/b/id/1234-M.jpg?default=false', sourceUrl: 'https://openlibrary.org/works/OL123W', attribution: 'Edition cover from Open Library', edition: 'One Piece, Vol. 1' });
});
test('matching supports original aliases and reordered author names, not arbitrary image URLs', () => {
  assert(matchCover(item, [book({ title: 'ワンピース', author_name: ['Oda, Eiichiro'], cover_url: 'https://attacker.test/art.jpg' })]));
});
test('wrong works, artbooks, prose, unsafe IDs and ambiguous authors never become covers', () => {
  for (const doc of [book({ title: 'One Piece Fan Guide' }), book({ subject: ['Novel'] }), book({ subject: ['Manga', 'Light novel'] }), book({ key: 'https://attacker.test' }), book({ cover_i: '../123' }), book({ author_name: ['Someone Else'] }), book({ author_name: [] })]) assert.equal(matchCover(item, [doc]), null);
  assert.equal(matchCover({ ...item, authors: [] }, [book(), book({ author_name: ['Someone Else'] })]), null);
});
test('multiple visible titles use one batched fixed-host request and repeat requests are cached', async () => {
  const calls = []; const covers = createMangaCovers({ ...options, fetchImpl: async (...args) => { calls.push(args); return response([book()]); } });
  const result = await covers.lookup([item, { id: 'mu-2', title: 'No match' }]);
  assert.equal(calls.length, 1); assert.equal(new URL(calls[0][0]).origin, 'https://openlibrary.org'); assert.equal(calls[0][1].redirect, 'error');
  assert.match(new URL(calls[0][0]).searchParams.get('q'), /title:"One Piece".*title:"No match"/);
  assert.match(result['mu-1'].url, /covers.openlibrary/); assert.equal(result['mu-2'], null);
  await covers.lookup([item]); assert.equal(calls.length, 1);
});
test('duplicate inflight lookups are shared', async () => {
  let finish, count = 0; const covers = createMangaCovers({ ...options, fetchImpl: () => { count++; return new Promise(resolve => { finish = resolve; }); } });
  const first = covers.lookup([item]); const second = covers.lookup([item]); await new Promise(resolve => setImmediate(resolve)); finish(response([book()]));
  assert.deepEqual(await first, await second); assert.equal(count, 1);
});
test('failures are fail-soft and rate-limit responses enter cooldown', async () => {
  let count = 0; const covers = createMangaCovers({ ...options, fetchImpl: async () => { count++; return new Response('', { status: 429 }); } });
  assert.equal((await covers.lookup([item]))['mu-1'], null); await covers.lookup([item]); assert.equal(count, 1);
});
test('oversized bodies, malformed payloads and network failures return no invented images', async () => {
  for (const fetchImpl of [async () => new Response('x', { headers: { 'content-length': '2000000' } }), async () => new Response('{'), async () => new Response('{}'), async () => { throw Error('offline'); }]) {
    assert.equal((await createMangaCovers({ ...options, fetchImpl }).lookup([item]))['mu-1'], null);
  }
});
test('batch is bounded and unknown IDs never trigger additional catalogue requests', async () => {
  await assert.rejects(createMangaCovers(options).lookup(Array(9).fill(item)));
  let calls = 0; const catalog = createMangaCatalog({ fetchImpl: async () => { throw Error('must not fetch'); }, coverLookup: { lookup: async items => { calls++; assert.deepEqual(items, []); return {}; } } });
  assert.deepEqual(await catalog.covers(['mu-123']), { covers: {} }); assert.equal(calls, 1);
  await assert.rejects(catalog.covers(['https://internal/'])); await assert.rejects(catalog.covers(Array(9).fill('mu-1')));
});
