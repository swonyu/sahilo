import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateCommunityPopularity, COMMUNITY_MIN_ACCOUNTS, COMMUNITY_WINDOW_DAYS,
} from '../gateway/community-popularity.mjs';
import community from '../frontend/src/routes/Board/communityClient.js';
import remote from '../frontend/src/common/remoteSources.js';

// Each viewer watched one film and three episodes of the same series.
// A second film is still one viewer short of the threshold.
const now = Date.parse('2026-05-10T12:00:00Z');
const accounts = ['a', 'b', 'c'].map(letter => letter.repeat(64));
const movie = { type: 'movie', id: 'tt101' };
const show = { type: 'series', id: 'tt202' };
const watched = (type, id) => ({
  type, _id: id, _mtime: new Date(now).toISOString(),
  state: { lastWatched: new Date(now).toISOString(), duration: 3600000, timeWatched: 600000 },
});
const libraries = Object.fromEntries(accounts.map((account, i) => [account, {
  items: {
    feature: watched('movie', movie.id),
    premiere: watched('series', show.id + ':1:1'),
    middle: watched('series', show.id + ':1:2'),
    finale: watched('series', show.id + ':2:8'),
    ...(i < 2 ? { other: watched('movie', 'tt303') } : {}),
  },
}]));

function ranking(contributors) {
  return {
    items: aggregateCommunityPopularity(libraries, contributors, now),
    windowDays: COMMUNITY_WINDOW_DAYS,
    minimumAccounts: COMMUNITY_MIN_ACCOUNTS,
  };
}

test('watching three episodes does not count as three viewers', () => {
  assert.deepEqual(ranking(accounts.slice(0, 1)).items, []);
  assert.deepEqual(ranking(accounts.slice(0, 2)).items, []);
  assert.deepEqual(ranking([accounts[0], accounts[0], accounts[1]]).items, []);
  assert.deepEqual(ranking(accounts).items, [movie, show]);
});

// Pass the real gateway result to the Home client. This adapter handles every
// request in memory. No sign-in, installed providers or network are involved.
function localTransport(picks, respond) {
  return async (url, options) => {
    if (url === '/account/community-popular') {
      assert.equal(options.credentials, 'same-origin');
      assert.equal(options.cache, 'no-store');
      return Response.json(picks);
    }
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    return respond(url);
  };
}

function withFixtureMetadata(t) {
  // Only this test process sees the simulated gateway setting.
  const origin = 'http://127.0.0.1:8080';
  remote.configureRemoteSources({
    localStandalone: true, sharedAddons: false, directPlayback: true,
    streamingServerUrl: null, addonDescriptors: [], remoteSourcesEnabled: true,
  }, origin);
  t.after(() => remote.configureRemoteSources(null, origin));
}

test('when remote sources are disabled, Home makes no metadata requests', async () => {
  const calls = [];
  const fetchImpl = localTransport(ranking(accounts), url => calls.push(url));
  const result = await community.loadCommunity({ fetchImpl });
  assert.equal(result.total, 2);
  assert.deepEqual(result.items, []);
  assert.deepEqual(calls, []);
});

test('Home preserves the ranking when TV details arrive before the film', async t => {
  withFixtureMetadata(t);
  const pending = Promise.withResolvers();
  const arrivals = [];
  const calls = [];
  const fetchImpl = localTransport(ranking(accounts), url => {
    calls.push(url);
    if (url.endsWith('/movie/tt101.json')) return pending.promise;
    return {
      ok: true,
      async json() {
        arrivals.push('series');
        return { meta: { ...show, name: 'Fictional series' } };
      },
    };
  });
  const result = community.loadCommunity({ fetchImpl });
  await new Promise(resolve => setImmediate(resolve));
  arrivals.push('movie');
  pending.resolve(Response.json({ meta: { ...movie, name: 'Fictional film' } }));
  const { items, total, failures } = await result;
  assert.deepEqual(arrivals, ['series', 'movie']);
  assert.deepEqual(calls.sort(), [
    'https://v3-cinemeta.strem.io/meta/movie/tt101.json',
    'https://v3-cinemeta.strem.io/meta/series/tt202.json',
  ]);
  assert.equal(total, 2);
  assert.equal(failures, 0);
  assert.deepEqual(items.map(item => item.deepLinks.metaDetailsVideos), [
    '#/detail/movie/tt101', '#/detail/series/tt202',
  ]);
});

test('a mismatched series response leaves the correct movie available', async t => {
  withFixtureMetadata(t);
  const fetchImpl = localTransport(ranking(accounts), () =>
    Response.json({ meta: { ...movie, name: 'Fictional film' } }));
  const result = await community.loadCommunity({ fetchImpl });
  assert.equal(result.total, 2);
  assert.equal(result.failures, 1);
  assert.deepEqual(result.items.map(item => item.id), [movie.id]);
});

test('opting out removes the third vote before any title lookup', async t => {
  withFixtureMetadata(t);
  const lookups = [];
  const fetchImpl = localTransport(ranking(accounts.slice(0, 2)), url => lookups.push(url));
  const result = await community.loadCommunity({ fetchImpl });
  assert.deepEqual(result, { items: [], failures: 0, total: 0 });
  assert.deepEqual(lookups, []);
});
