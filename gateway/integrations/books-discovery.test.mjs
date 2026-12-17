import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { pdfFixture } from '../test-support/pdf-fixture.mjs';
import { createBooksDiscovery, rankBooks, safeProviderUrl, normalizeSearchWeights, mountBooksDiscovery, parseBooksSearchWeights } from './books-discovery.mjs';
import { BOOKS } from './books-catalog.mjs';
const json = value => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
const lv = { books: [{ id: '17', title: 'Alice', authors: [{ first_name: 'Lewis', last_name: 'Carroll' }], language: 'English', url_librivox: 'https://librivox.org/alice-book-17/' }, { id: '18', title: 'Alice narration two', language: 'English', url_librivox: 'https://librivox.org/alice-book-18/' }] };
const ia = { response: { docs: [{ identifier: 'alice-item', title: 'Alice in Archive', creator: ['Lewis Carroll'], language: ['eng'], format: ['Text'] }] } };
test('curated discovery preserves reviewed archive attribution without exposing transport metadata', async () => {
  let requests = 0;
  const service = createBooksDiscovery({ fetchImpl: async () => { requests++; throw new Error('unexpected request'); } });
  const reviewed = BOOKS.filter(book => book.pdfSource);
  assert.equal(reviewed.length, 6);
  for (const original of reviewed) {
    const result = await service.search({ query: original.title.split(/\s+/).slice(0, 5).join(' '), source: 'obp' });
    const book = result.results.find(item => item.id === original.id);
    assert.ok(book, original.id);
    assert.deepEqual(book.pdfSource, original.pdfSource);
    assert.equal(book.sourceUrl, original.sourceUrl);
    assert.equal(book.readUrl, `/books/api/pdf/${original.id}`);
    assert.equal(book.downloadUrl, `${book.readUrl}?download=1`);
    for (const field of ['pdfUrl', 'pdfBytes', 'pdfSha256']) assert.equal(Object.hasOwn(book, field), false);
  }
  assert.equal(requests, 0);
});
for (const install of [false, true]) {
  test(`discovery and browsing agree when the local edition is ${install ? 'verified' : 'missing'}`, async t => {
    const original = BOOKS.find(book => book.id === 'obp-0109');
    const fixture = await pdfFixture(t, original, { install });
    // Use the same isolated module tree and synthetic digest as the catalogue.
    const discovery = await import(new URL('../../books-discovery.mjs', pathToFileURL(fixture.path)));
    let requests = 0;
    const service = discovery.createBooksDiscovery({ fetchImpl: async () => { requests++; throw new Error('unexpected request'); } });
    const query = 'What Works in Conservation';
    const result = await service.search({ query, source: 'obp' });
    const book = result.results.find(item => item.id === original.id);
    const listed = fixture.createBookCatalogue().browse({ q: query, source: 'obp' }).books.find(item => item.id === original.id);
    assert.ok(book && listed);
    assert.equal(book.accessType, install ? 'verified_pdf' : 'metadata_only');
    assert.equal(book.availability, install ? 'verified_pdf' : 'source_unverified');
    assert.equal(book.availabilityScore, install ? 1 : 0.1);
    assert.equal(book.readUrl, install ? '/books/api/pdf/obp-0109' : null);
    assert.equal(book.downloadUrl, install ? '/books/api/pdf/obp-0109?download=1' : null);
    for (const field of ['title', 'authors', 'license', 'rightsNote', 'sourceUrl', 'accessType', 'availability', 'availabilityScore', 'readUrl', 'downloadUrl'])
      assert.deepEqual(book[field], listed[field], field);
    for (const field of ['pdfSource', 'pdfUrl', 'pdfBytes', 'pdfSha256']) assert.equal(Object.hasOwn(book, field), false);
    assert.equal(book.sourceUrl, 'https://www.openbookpublishers.com/books/10.11647/obp.0109');
    assert.equal(requests, 0);
  });
}
function fakeFetch(url, init) {
  assert.equal(init.redirect, 'error');
  assert.equal(init.method, 'GET');
  return Promise.resolve(String(url).includes('librivox.org') ? json(lv) : json(ia));
}
test('bounded provider search yields official-only links and preserves distinct narrations', async () => {
  const service = createBooksDiscovery({ fetchImpl: fakeFetch, librivoxMinIntervalMs: 0, archiveMinIntervalMs: 0 });
  const result = await service.search({ query: 'Alice' });
  assert.equal(result.results.length, 3); // two distinct narrations and one IA metadata record
  assert.deepEqual(new Set(result.results.map(x => x.id)).size, result.results.length);
  const lvRows = result.results.filter(x => x.providerId === 'librivox');
  assert.equal(lvRows.length, 2);
  assert.ok(lvRows.every(x => x.downloadUrl === null && x.sourceUrl.startsWith('https://librivox.org/')));
  assert.ok(result.results.filter(x => x.providerId === 'internetarchive').every(x => x.accessType === 'metadata_only' && x.downloadUrl === null));
});
test('fixed host validation, config weights, and ranking are deterministic', () => {
  assert.equal(safeProviderUrl('https://librivox.org/good', 'librivox'), 'https://librivox.org/good');
  assert.equal(safeProviderUrl('https://librivox.org.evil.example/good', 'librivox'), null);
  assert.equal(safeProviderUrl('http://librivox.org/good', 'librivox'), null);
  assert.ok(normalizeSearchWeights({ title: 1 }).title > 0.5);
  const input = [{ id: 'metadata', accessType: 'metadata_only', title: 'Alice', authors: '' }, { id: 'pdf', accessType: 'verified_pdf', title: 'Alice', authors: '' }];
  assert.equal(rankBooks(input, { query: 'Alice' })[0].id, 'pdf');
});
test('provider body limits and provider failures do not fail the whole search', async () => {
  const service = createBooksDiscovery({ fetchImpl: async () => new Response('x'.repeat(1024), { headers: { 'content-type': 'application/json' } }), timeoutMs: 500, librivoxMinIntervalMs: 0, archiveMinIntervalMs: 0 });
  const result = await service.search({ query: 'Alice' });
  assert.equal(result.sources.librivox, 'unavailable');
  assert.equal(result.sources.internetarchive, 'unavailable');
  assert.equal(result.results.length, 0); // no matching curated titles for this query
});
test('auth middleware is attached to the discovery route', () => {
  const routes = [];
  const auth = () => {};
  mountBooksDiscovery({ get: (...args) => routes.push(args) }, { requireAuth: auth });
  assert.equal(routes[0][0], '/books/api/search');
  assert.equal(routes[0][1], auth);
});

test('explicit and environment ranking weights are validated, normalized, and returned', async () => {
  const original = process.env.BOOKS_SEARCH_WEIGHTS;
  try {
    process.env.BOOKS_SEARCH_WEIGHTS = JSON.stringify({ availability: 0, title: 1, author: 0, language: 0, source: 0, format: 0 });
    const configured = createBooksDiscovery({ fetchImpl: fakeFetch });
    const result = await configured.search({ query: 'Alice', source: 'obp' });
    assert.equal(result.weights.title, 1);
    assert.ok(parseBooksSearchWeights('{"title":1}').title > 0.5);
    assert.equal(parseBooksSearchWeights('{broken'), undefined);
    assert.equal(parseBooksSearchWeights({ unknown: 1 }), undefined);
    assert.equal(parseBooksSearchWeights({ title: -1 }), undefined);
  } finally {
    if (original === undefined) delete process.env.BOOKS_SEARCH_WEIGHTS; else process.env.BOOKS_SEARCH_WEIGHTS = original;
  }
});

test('an exact title ranks above a companion journal with overlapping author metadata', () => {
  const base = { provider: 'Open Library', providerId: 'openlibrary', accessType: 'metadata_only', availabilityScore: 0.1, format: 'Catalogue', languageCode: '' };
  const ranked = rankBooks([
    { ...base, id: 'journal', title: 'Atomic Habits Journal', authors: 'Atomic Habit Journal' },
    { ...base, id: 'work', title: 'Atomic Habits', authors: 'James Clear' },
    { ...base, id: 'summary', title: 'Summary of Atomic Habits', authors: 'John Cleverly' },
  ], { query: 'Atomic Habits' });
  assert.equal(ranked[0].id, 'work');
});


test('combined search keeps The Hobbit exact match ahead of broad matches and excludes unrelated curated titles', async () => {
  const exact = { id: 'ol-hobbit', title: 'The Hobbit', authors: 'J. R. R. Tolkien', provider: 'Open Library', providerId: 'openlibrary', accessType: 'metadata_only', availabilityScore: 0.1, format: 'Catalogue' };
  const broad = { id: 'audio-hobbit', title: 'The Hobbit companion', authors: '', provider: 'LibriVox', providerId: 'librivox', accessType: 'official_audio_page', availabilityScore: 0.8, format: 'Audio' };
  const service = createBooksDiscovery({ fetchImpl: async url => json(String(url).includes('librivox') ? { books: [] } : { response: { docs: [] } }), openLibrary: { search: async () => [broad, exact] } });
  const result = await service.search({ query: 'The Hobbit' });
  assert.deepEqual(result.results.map(x => x.id), ['ol-hobbit', 'audio-hobbit']);
  assert.deepEqual(result.ranking, { mode: 'exact-field-first', field: 'title', weightsWithinBands: true });
  assert.equal(rankBooks([{ ...exact, id: 'low', availabilityScore: 0 }, { ...exact, id: 'high', availabilityScore: 1 }], { query: 'The Hobbit', weights: { availability: 1, title: 0, author: 0, language: 0, source: 0, format: 0 } })[0].id, 'high');
});

test('curated search honors whole terms and selected title or author field', async () => {
  const service = createBooksDiscovery({ fetchImpl: async () => { throw new Error('unexpected upstream'); } });
  for (const query of ['the', 'English', 'Rob', 'The Hobbit']) assert.equal((await service.search({ query, source: 'obp' })).results.length, 0);
  assert.equal((await service.search({ query: 'Robertson', source: 'obp', field: 'title' })).results.length, 0);
  assert.equal((await service.search({ query: 'Robertson', source: 'obp', field: 'author' })).results.length, 1);
  assert.equal((await service.search({ query: 'Computers', source: 'obp', field: 'author' })).results.length, 0);
  assert.equal((await service.search({ query: 'Computers', source: 'obp', field: 'title' })).results.length, 1);
});

test('IA keeps bounded multi-value formats/languages, honors field and reports post-filter status', async () => {
  const requests = [];
  const service = createBooksDiscovery({ archiveMinIntervalMs: 0, fetchImpl: async url => {
    requests.push(new URL(url).searchParams.get('q'));
    return json({ response: { docs: [{ identifier: 'multi', title: 'Matching', creator: 'Named Author', language: ['fre', 'eng', 'ara'], format: ['Text PDF', 'EPUB'] }] } });
  } });
  for (const language of ['en', 'ar']) {
    const result = await service.search({ query: 'Named Author', source: 'internetarchive', field: 'author', language, format: 'pdf' });
    assert.equal(result.results.length, 1);
    assert.deepEqual(result.results[0].languageCodes, ['en', 'ar']);
    assert.deepEqual(result.results[0].formats, ['Text PDF', 'EPUB']);
    assert.equal(result.results[0].accessType, 'metadata_only');
    assert.equal(result.results[0].downloadUrl, null);
    assert.equal(result.sources.internetarchive, 'ok');
  }
  assert.match(requests[0], /creator:named/); assert.doesNotMatch(requests[0], /title:/);
  const empty = await service.search({ query: 'Named Author', source: 'internetarchive', field: 'author', format: 'html' });
  assert.equal(empty.results.length, 0); assert.equal(empty.sources.internetarchive, 'empty');
});


test('IA accepts scalar metadata and bounds arrays without enabling file access', async () => {
  const service = createBooksDiscovery({ fetchImpl: async () => json({ response: { docs: [
    { identifier: 'scalar', title: 'Book', language: 'Arabic', format: 'Text PDF' },
    { identifier: 'bounded', title: 'Book', language: ['eng'], format: [...Array(32).fill('Text'), 'Text PDF'] },
  ] } }) });
  const result = await service.search({ query: 'Book', source: 'internetarchive', language: 'ar', format: 'pdf' });
  assert.deepEqual(result.results.map(book => book.id), ['ia-scalar']);
  assert.equal(result.results[0].languageCode, 'ar');
  assert.equal(result.results[0].downloadUrl, null);
  const all = await service.search({ query: 'Book', source: 'internetarchive' });
  assert.deepEqual(all.results.find(book => book.id === 'ia-bounded').formats, ['Text']);
});

test('disabled Open Library is reported as not enabled without claiming a provider failure', async () => {
  const service = createBooksDiscovery({ openLibrary: { search: async () => { throw new Error('provider_not_enabled'); } } });
  const result = await service.search({ query: 'Book', source: 'openlibrary' });
  assert.equal(result.sources.openlibrary, 'not_enabled');
  assert.deepEqual(result.results, []);
});
