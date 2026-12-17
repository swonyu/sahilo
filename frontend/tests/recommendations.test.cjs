const test = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { rankRecommendations, genresOf, DEFAULT_POLICY, DEFAULT_WEIGHTS } = require('../src/routes/Board/recommendationPolicy');
const { readWatchHistory, MAX_HISTORY } = require('../src/routes/Board/watchHistory');
const { featuredOf } = require('../src/routes/Board/discoveryPolicy');
const NOW = Date.parse('2026-11-11T12:00:00Z');
const movie = (id, genre = 'Drama', overrides = {}) => ({ id, name: id, type: 'movie', genres: [genre], imdbRating: '8.5', releaseInfo: '2020', background: 'https://example.test/background.jpg', ...overrides });
const watch = (id, overrides = {}) => ({ key: `movie:${id}`, type: 'movie', timeWatched: 3600000, duration: 5400000, lastWatched: NOW, flaggedWatched: 0, ...overrides });
const storage = (values = {}) => ({ getItem: (key) => values[key] ?? null });
const record = (id, overrides = {}) => ({ _id: id, type: 'movie', _mtime: new Date(NOW).toISOString(), state: { timeWatched: 3600000, duration: 5400000, lastWatched: new Date(NOW).toISOString() }, ...overrides });
const packed = (rows) => JSON.stringify({ items: Object.fromEntries(rows.map((row) => [row._id, row])) });

test('recent substantial viewing changes the next suggestion and excludes the watched seed', () => {
    const candidates = [movie('tt1', 'Crime'), movie('tt2', 'Crime'), movie('tt3', 'Comedy'), movie('tt4', 'Comedy')];
    const crime = rankRecommendations(candidates, [watch('tt1')], { now: NOW });
    const comedy = rankRecommendations(candidates, [watch('tt3')], { now: NOW });
    assert.equal(crime.items[0].id, 'tt2');
    assert.equal(comedy.items[0].id, 'tt4');
    assert.equal(crime.personalized, true);
    assert.ok(crime.items.every((item) => item.id !== 'tt1'));
    assert.match(crime.items[0].recommendationReason, /crime/);
    assert.equal(candidates[0].recommendationReason, undefined);
});
test('library membership, seek offset and a tiny start never count as positive viewing', () => {
    const values = [movie('tt1'), movie('tt2', 'Comedy')];
    const baseline = rankRecommendations(values, [], { now: NOW });
    for (const event of [watch('tt1', { timeWatched: 0, timeOffset: 5399999 }), watch('tt1', { timeWatched: 10000 })]) {
        const result = rankRecommendations(values, [event], { now: NOW });
        assert.deepEqual(result.items, baseline.items); assert.equal(result.personalized, false);
    }
});
test('recency decay favors current tastes over a year-old equally strong watch', () => {
    const values = [movie('tt1', 'Crime'), movie('tt2', 'Crime'), movie('tt3', 'Comedy'), movie('tt4', 'Comedy')];
    const result = rankRecommendations(values, [watch('tt1'), watch('tt3', { lastWatched: NOW - 365 * 86400000 })], { now: NOW });
    assert.equal(result.items[0].id, 'tt2');
});
test('completed movies and explicitly watched titles remain suppressed; all seen gives an honest empty queue', () => {
    const values = [movie('tt1'), movie('tt2')];
    const result = rankRecommendations(values, [watch('tt1', { timeWatched: 5400000, lastWatched: NOW - 365 * 86400000 }), watch('tt2', { timeWatched: 0, flaggedWatched: 1 })], { now: NOW });
    assert.equal(result.items.length, 0); assert.equal(result.suppressedCount, 2);
});
test('an unmatched watched title learns only its type and never invents a genre', () => {
    const result = rankRecommendations([movie('tt1'), movie('tt2', 'Comedy', { type: 'series' })], [watch('tt999', { type: 'series', key: 'series:tt999' })], { now: NOW });
    assert.equal(result.items[0].type, 'series');
    assert.match(result.items[0].recommendationReason, /recent TV/);
});
test('cold start is deterministic, diverse and does not require history or a paid service', () => {
    const values = [...Array.from({ length: 6 }, (_, i) => movie(`tt${i}`, 'Drama')),
        movie('tt20', 'Comedy', { type: 'series' }), movie('tt21', 'Animation', { type: 'series', streamioAnime: true })];
    const a = rankRecommendations(values, [], { now: NOW }), b = rankRecommendations(values, [], { now: NOW });
    assert.deepEqual(a.items, b.items); assert.equal(a.personalized, false);
    assert.ok(a.items.slice(0, 5).some((item) => item.type === 'series'));
    assert.ok(a.items.slice(0, 5).some((item) => item.streamioAnime));
    assert.deepEqual(featuredOf(a.items, 'all', { preserveOrder: true }), a.items.slice(0, 5));
});
test('weights are explicit, configurable and bounded; ranking never invents availability', () => {
    const values = [movie('tt1', 'Crime', { imdbRating: '8.1' }), movie('tt2', 'Comedy', { imdbRating: '9.8' })];
    const result = rankRecommendations(values, [], { now: NOW, weights: { quality: 1, genre: 0, kind: 0, era: 0, exploration: 0, diversity: 0 } });
    assert.equal(result.items[0].id, 'tt2'); assert.equal(result.weights.quality, 1);
    assert.equal(rankRecommendations(values, [], { weights: { quality: 99 } }).weights.quality, 1);
    assert.equal(result.items[0].available, undefined); assert.equal(result.items[0].streams, undefined);
    assert.equal(Object.isFrozen(DEFAULT_WEIGHTS), true);
});
test('genres accept bounded arrays and existing provider links, ignoring malformed metadata', () => {
    assert.deepEqual(genresOf({ genres: ['Crime', 'crime', null, 'x'.repeat(100)], links: [{ category: 'Genres', name: 'Drama' }] }), ['crime', 'drama']);
    assert.deepEqual(genresOf(null), []);
    assert.deepEqual(rankRecommendations([null, {}, movie('tt1'), movie('tt1')], [], { now: NOW }).items.map((item) => item.id), ['tt1']);
});
test('history is bounded and recent records win; a removal tombstone clears the signal', () => {
    const latest = record('tt1', { state: { timeWatched: 600000, duration: 7200000, lastWatched: new Date(NOW).toISOString() } });
    const old = record('tt1', { _mtime: new Date(NOW - 1000).toISOString() });
    const data = { 'streamio-account': 'owner', library_recent: packed([latest]), library: packed([old]) };
    assert.equal(readWatchHistory(storage(data), 'owner').items[0].timeWatched, 600000);
    data.library = packed([record('tt1', { removed: true })]);
    assert.equal(readWatchHistory(storage(data), 'owner').items.length, 0);
    data.library = packed(Array.from({ length: 250 }, (_, i) => record(`tt${i}`)));
    assert.equal(readWatchHistory(storage(data), 'owner').items.length, MAX_HISTORY);
});
test('wrong, absent and removed account ownership fail closed without using another profile', () => {
    const data = { 'streamio-account': 'alice', library_recent: packed([record('tt1')]) };
    assert.equal(readWatchHistory(storage(data), 'bob').items.length, 0);
    assert.equal(readWatchHistory(storage(data), null).items.length, 0);
    delete data['streamio-account'];
    assert.equal(readWatchHistory(storage(data), 'alice').items.length, 0);
});
test('malformed/unavailable/oversize storage falls back safely and retains no user metadata', () => {
    assert.equal(readWatchHistory({ getItem() { throw Error('blocked'); } }, 'owner').items.length, 0);
    assert.equal(readWatchHistory(storage({ library_recent: '{bad', library: 'x'.repeat(4 * 1024 * 1024 + 1) }), null).items.length, 0);
    const result = readWatchHistory(storage({ library_recent: packed([record('tt1', { name: 'Private name', state: { duration: -4, timeWatched: Infinity } })]) }), null);
    assert.equal(result.items[0].name, undefined); assert.equal(result.items[0].duration, 0); assert.equal(result.items[0].timeWatched, 0);
});
test('ranker is bounded at 600 candidates and 200 signals without unbounded reranking', (t) => {
    const values = Array.from({ length: 800 }, (_, i) => movie(`tt${i}`, `Genre${i % 10}`, { type: i % 3 ? 'movie' : 'series' }));
    const history = Array.from({ length: 200 }, (_, i) => watch(`tt${i}`));
    const start = performance.now(), result = rankRecommendations(values, history, { now: NOW });
    const elapsed = performance.now() - start;
    assert.ok(result.items.length <= DEFAULT_POLICY.maxCandidates);
    assert.ok(elapsed < 1000, `bounded rank unexpectedly exceeded one second: ${elapsed}`);
    t.diagnostic(`600-candidate / 200-history evaluation: ${elapsed.toFixed(2)} ms`);
});

test('meaningful unsaved movie, series and native anime viewing informs recommendations', () => {
    for (const type of ['movie', 'series', 'anime']) {
        const viewed = record('qa-history:watched-' + type, { type, removed: true, temp: true });
        const data = { 'streamio-account': 'owner', library_recent: packed([viewed]) };
        const history = readWatchHistory(storage(data), 'owner');
        assert.equal(history.items.length, 1, 'An unsaved playback record is not an explicit removal: ' + type);
        const candidates = [movie(viewed._id, 'Drama', { type }), movie('qa-history:new-' + type, 'Drama', { type })];
        const result = rankRecommendations(candidates, history.items, { now: NOW });
        assert.equal(result.personalized, true, type);
        assert.equal(result.items.some(item => item.id === viewed._id), false, 'Recent viewing suppresses its exact seed: ' + type);
        assert.equal(result.items[0].id, 'qa-history:new-' + type);
    }
});

test('saved native anime retains its declared identity and contributes viewing history', () => {
    const viewed = record('kitsu:15119', { type: 'anime', removed: false, temp: false });
    const history = readWatchHistory(storage({ 'streamio-account': 'owner', library: packed([viewed]) }), 'owner');
    assert.equal(history.items.length, 1);
    assert.equal(history.items[0].key, 'anime:kitsu:15119');
    assert.equal(history.items[0].type, 'anime', 'Native anime must not be silently relabeled as series');
    const result = rankRecommendations([
        movie('kitsu:15119', 'Drama', { type: 'anime' }),
        movie('kitsu:15120', 'Drama', { type: 'anime' }),
    ], history.items, { now: NOW });
    assert.equal(result.personalized, true);
    assert.deepEqual(result.items.map(item => item.id), ['kitsu:15120']);
});

test('a newer explicit removal wins over unsaved playback and truthy malformed temp flags cannot undo it', () => {
    const oldPlayback = record('qa-history:removed', { removed: true, temp: true });
    for (const temp of [false, undefined, null, 'true', 1]) {
        const tombstone = record(oldPlayback._id, { removed: true, temp, _mtime: new Date(NOW + 1000).toISOString() });
        const data = { 'streamio-account': 'owner', library_recent: packed([oldPlayback]), library: packed([tombstone]) };
        assert.equal(readWatchHistory(storage(data), 'owner').items.length, 0, String(temp));
    }
    // A later actual playback is distinct from replaying the stale temporary record.
    // Core TimeChanged sets temp=true for a removed item only when it is played again.
    const tombstone = record(oldPlayback._id, { removed: true, temp: false, _mtime: new Date(NOW + 1000).toISOString() });
    const replay = record(oldPlayback._id, { removed: true, temp: true, _mtime: new Date(NOW + 2000).toISOString() });
    const replayed = readWatchHistory(storage({ 'streamio-account': 'owner', library: packed([tombstone]),
        library_recent: packed([replay]) }), 'owner');
    assert.equal(replayed.items.length, 1, 'Only the newer playback supersedes the explicit-removal tombstone');
});

test('temporary membership and seek offset alone still do not count as meaningful viewing', () => {
    for (const timeWatched of [0, 10000]) {
        const viewed = record('qa-history:tiny', { type: 'anime', removed: true, temp: true,
            state: { timeWatched, timeOffset: 5399999, duration: 5400000, lastWatched: new Date(NOW).toISOString() } });
        const history = readWatchHistory(storage({ 'streamio-account': 'owner', library_recent: packed([viewed]) }), 'owner');
        assert.equal(history.items.length, 1, 'Eligibility and sufficient viewing are separate boundaries');
        const candidates = [movie(viewed._id, 'Drama', { type: 'anime' }), movie('qa-history:new', 'Drama', { type: 'anime' })];
        const result = rankRecommendations(candidates, history.items, { now: NOW });
        assert.equal(result.personalized, false);
        assert.equal(result.items.some(item => item.id === viewed._id), true);
    }
});
