import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateCommunityPopularity, COMMUNITY_WINDOW_DAYS, COMMUNITY_MIN_ACCOUNTS, COMMUNITY_MAX_TITLES } from './community-popularity.mjs';

const NOW = Date.parse('2026-11-14T12:00:00Z');
const DAY = 86400000;
const A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64), D = 'd'.repeat(64);
const IDS = [A, B, C];
const watched = (id = 'tt123', extra = {}) => ({ _id: id, type: 'movie', _mtime: new Date(NOW).toISOString(),
  name: 'Private title', poster: 'https://private.invalid/image.png',
  state: { timeWatched: 120000, duration: 1500000, flaggedWatched: 0, lastWatched: new Date(NOW).toISOString(), video_id: id }, ...extra });
const library = items => ({ items: Object.fromEntries(items.map((item, i) => [`record-${i}`, item])) });
const shared = item => Object.fromEntries(IDS.map(id => [id, library([item])]));
const run = (libraries, ids = IDS, now = NOW) => aggregateCommunityPopularity(libraries, ids, now);

test('three distinct eligible accounts are required; empty and sparse snapshots stay empty', () => {
  assert.equal(COMMUNITY_MIN_ACCOUNTS, 3);
  assert.deepEqual(run({}), []);
  const libraries = shared(watched());
  assert.deepEqual(run(libraries, []), []);
  assert.deepEqual(run(libraries, [A, B, A, B]), []);
  assert.deepEqual(run(libraries), [{ id: 'tt123', type: 'movie' }]);
  assert.deepEqual(run(libraries, [A, B]), [], 'opt-out immediately removes participation');
});

test('retained deleted, inactive, opted-out and previous account identities are never inferred eligible', () => {
  const libraries = shared(watched());
  libraries[D] = library([watched()]);
  assert.deepEqual(run(libraries, [A, B]), []);
  assert.deepEqual(run(libraries, [A, B, 'e'.repeat(64)]), [], 'a recreated identity cannot inherit the old library');
  assert.deepEqual(run(libraries, [A, B, D]), [{ id: 'tt123', type: 'movie' }]);
});

test('the rolling window includes its exact boundary and rejects old, invalid and future timestamps', () => {
  assert.equal(COMMUNITY_WINDOW_DAYS, 30);
  const record = watched();
  for (const [delta, expected] of [[-30 * DAY, 1], [-30 * DAY - 1, 0], [0, 1], [1, 0]]) {
    record.state.lastWatched = new Date(NOW + delta).toISOString();
    assert.equal(run(shared(record)).length, expected);
  }
  for (const lastWatched of [null, 42, '', 'yesterday', 'invalid']) {
    record.state.lastWatched = lastWatched;
    assert.deepEqual(run(shared(record)), []);
  }
  for (const _mtime of [null, '', 'invalid', new Date(NOW + 1).toISOString()])
    assert.deepEqual(run(shared(watched('tt123', { _mtime }))), []);
});

test('meaningful viewing matches Home; library saves, seeks and malformed progress do not count', () => {
  const record = watched();
  for (const [timeWatched, duration, flaggedWatched, expected] of [
    [120000, 1500000, 0, 1], [119999, 1000000, 0, 0], [120000, 1500001, 0, 0],
    [120000, 0, 0, 1], [0, 0, 0, 0], [0, 0, 1, 1],
    ['120000', 0, 0, 0], [Infinity, 0, 0, 0], [-1, 0, 1, 0], [120000, NaN, 0, 0],
  ]) {
    Object.assign(record.state, { timeWatched, duration, flaggedWatched, timeOffset: 99999999, timesWatched: 99 });
    assert.equal(run(shared(record)).length, expected, JSON.stringify([timeWatched, duration, flaggedWatched]));
  }
});

test('series episodes and duplicate records contribute one title vote per account', () => {
  const episode = (id, video_id) => watched(id, { type: 'series', state: { ...watched().state, video_id } });
  const items = [episode('tt456', 'tt456:1:1'), episode('tt456:1:2', 'tt456:1:2'), episode('tt456:2:1', 'tt456:2:1')];
  assert.deepEqual(run({ [A]: library(items) }, [A]), []);
  const libraries = Object.fromEntries(IDS.map(id => [id, library(items)]));
  assert.deepEqual(run(libraries), [{ id: 'tt456', type: 'series' }]);
});

test('tied episodes count one qualifying watch in either order, even beside an incomplete update', () => {
  const full = watched('tt456:1:1', { type: 'series' });
  const other = watched('tt456:1:2', { type: 'series' });
  const movie = watched('tt456');
  const expected = [{ id: 'tt456', type: 'movie' }, { id: 'tt456', type: 'series' }];
  const base = library([full, movie]);
  for (const change of [{ timeWatched: 119999 }, { duration: 1500001 }, { lastWatched: null }]) {
    const partial = { ...other, state: { ...other.state, ...change } };
    for (const items of [[full, partial], [partial, full]]) {
      const libraries = { [A]: base, [B]: base, [C]: library([movie, ...items]) };
      assert.deepEqual(run(libraries), expected);
      assert.deepEqual(run(libraries, [C, B, A, C]), expected);
      assert.deepEqual(run(libraries, [A, C, C]), []);
    }
  }
});

test('episode ties respect removals and never revive a vote superseded by a newer update', () => {
  const full = watched('tt456:1:1', { type: 'series' });
  const other = watched('tt456:1:2', { type: 'series' });
  const old = new Date(NOW - 1).toISOString();
  const removed = { ...other, removed: true };
  const partial = { ...other, state: { ...other.state, timeWatched: 1 } };
  const vote = [{ id: 'tt456', type: 'series' }];
  for (const [a, b, expected] of [
    [full, removed, []],
    [{ ...full, _mtime: old }, partial, []],
    [full, { ...removed, _mtime: old }, vote],
    [full, { ...partial, _mtime: null }, vote],
    [{ ...full, _mtime: null }, partial, []],
  ]) {
    for (const items of [[a, b], [b, a]]) {
      assert.deepEqual(run({ ...shared(full), [C]: library(items) }), expected);
    }
  }
});

test('latest title state and removal tombstones win, including equal-time records in either order', () => {
  const old = watched('tt123', { _mtime: new Date(NOW - 1000).toISOString() });
  const removed = watched('tt123', { removed: true });
  for (const items of [[old, removed], [removed, old], [watched(), removed], [removed, watched()]]) {
    const libraries = shared(watched()); libraries[C] = library(items);
    assert.deepEqual(run(libraries), []);
  }
  const libraries = shared(watched());
  libraries[C] = library([watched('tt123', { removed: true, _mtime: new Date(NOW - 1000).toISOString() }), watched()]);
  assert.deepEqual(run(libraries), [{ id: 'tt123', type: 'movie' }], 'a later legitimate watched update can restore participation');
});

test('only canonical IMDb movie/series identities are emitted, without private fields or mutation', () => {
  for (const id of ['tmdb:123', 'https://example.test/title', '__proto__', 'tt123?token=secret', 'tt123/1', 'tt123:1:2', 'tt' + '1'.repeat(13)])
    assert.deepEqual(run(shared(watched(id))), []);
  assert.deepEqual(run(shared(watched('tt123', { type: 'channel' }))), []);
  const libraries = shared(watched());
  const before = JSON.stringify(libraries);
  assert.deepEqual(run(libraries), [{ id: 'tt123', type: 'movie' }]);
  assert.equal(JSON.stringify(libraries), before);
  const inherited = Object.create(libraries);
  assert.deepEqual(run(inherited), [], 'inherited account keys are not participants');
});

test('rank counts internally, keeps types separate, breaks ties deterministically and bounds output', () => {
  const items = Array.from({ length: 15 }, (_, i) => watched(`tt${String(i).padStart(7, '0')}`));
  items.push(watched('tt123', { type: 'series' }), watched('tt123'));
  const libraries = Object.fromEntries(IDS.map(id => [id, library(items)]));
  libraries[D] = library([watched('tt123', { type: 'series' }), watched('tt123')]);
  const result = run(libraries, [...IDS, D]);
  assert.equal(result.length, COMMUNITY_MAX_TITLES);
  assert.deepEqual(result.slice(0, 2), [{ id: 'tt123', type: 'movie' }, { id: 'tt123', type: 'series' }]);
  assert.deepEqual(result, run(libraries, [D, C, B, A]));
  assert.ok(result.every(item => Object.keys(item).sort().join(',') === 'id,type'));
});

test('invalid identities, snapshots and oversized scans fail closed instead of returning partial rankings', () => {
  for (const ids of [null, new Set(IDS), ['__proto__'], ['x'.repeat(64)], [A, 1]])
    assert.throws(() => run({}, ids), TypeError);
  for (const doc of [null, [], 'data']) assert.throws(() => run(doc), TypeError);
  for (const now of [NaN, Infinity, -1, '2026']) assert.throws(() => run({}, IDS, now), TypeError);
  assert.throws(() => run({}, Array(501).fill(A)), RangeError);
  const oversized = library(Array(10001).fill(watched()));
  assert.throws(() => run({ [A]: oversized }, [A]), RangeError);
  const ids = Array.from({ length: 11 }, (_, i) => i.toString(16).padStart(64, '0'));
  const items = library(Array(10000).fill(watched()));
  assert.throws(() => run(Object.fromEntries(ids.map(id => [id, items])), ids), RangeError);
});
