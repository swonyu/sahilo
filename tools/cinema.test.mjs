import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import test from 'node:test';
import addons from '../frontend/src/common/cinema.json' with { type: 'json' };
import artwork from '../frontend/src/common/artworkFallback.js';
import remote from '../frontend/src/common/remoteSources.js';
import profiles from '../frontend/src/core/cinemaProfile.js';
import discovery from '../frontend/src/routes/Board/discoveryClient.js';

const origin = 'http://127.0.0.1:8082';
const cinema = {
  localStandalone: true, sharedAddons: false, directPlayback: true, streamingServerUrl: null,
  catalogPreset: 'cinema', remoteSourcesEnabled: true, addonDescriptors: addons,
};

test('the 27 reviewed descriptors keep their order, capabilities and public endpoints', () => {
  assert.equal(addons.length, 27);
  assert.equal(new Set(addons.map(addon => addon.transportUrl)).size, 27);
  assert.equal(addons[0].transportUrl, 'https://v3-cinemeta.strem.io/manifest.json');
  assert.deepEqual(addons[0].manifest.catalogs.map(row => row.type), ['movie', 'series']);
  const torrentio = addons.find(addon => addon.manifest.id === 'com.stremio.torrentio.addon');
  assert.equal(torrentio.transportUrl, 'https://torrentio.strem.fun/manifest.json');
  assert.deepEqual(torrentio.manifest.resources.map(resource => resource.name), ['stream']);
  for (const { transportUrl, manifest } of addons) {
    const url = new URL(transportUrl);
    assert.equal(url.protocol, 'https:');
    assert.equal(url.username + url.password + url.hash, '');
    assert.ok(url.pathname.endsWith('/manifest.json'));
    assert.ok(profiles.validManifest(manifest));
    assert.ok(manifest.resources.length > 0);
    for (const resource of manifest.resources) {
      assert.ok(['catalog', 'meta', 'stream', 'subtitles'].includes(resource.name ?? resource));
    }
  }
  // Review every changed endpoint and manifest before updating this fingerprint.
  const fingerprint = createHash('sha256').update(JSON.stringify(addons)).digest('hex');
  assert.equal(fingerprint, '25ed09d2114bd0a59b9c5c3e3d765313fed57bd39d72dfe2f6f42132249e79e8');
});

test('a changed URL, extra account setting or different origin invalidates the preset', () => {
  assert.ok(remote.isStandaloneConfig(cinema, origin));
  const changed = structuredClone(addons);
  changed[0].transportUrl += '?account=fixture';
  assert.equal(remote.isStandaloneConfig({ ...cinema, addonDescriptors: changed }, origin), false);
  assert.equal(remote.isStandaloneConfig({ ...cinema, account: 'fixture' }, origin), false);
  assert.equal(remote.isStandaloneConfig(cinema, 'https://viewer.invalid'), false);
});

test('opening Cinema refuses a signed-in profile or stale provider without overwriting browser data', () => {
  const saved = { auth: null, addons, settings: { streamingServerUrl: origin + '/server/' } };
  const writes = [];
  const read = profile => profiles.readCinemaProfile({
    getItem: key => key === 'profile' ? JSON.stringify(profile) : null,
    setItem: key => writes.push(key), removeItem: key => writes.push(key),
  }, origin);
  assert.equal(read(saved), JSON.stringify(saved));
  const stale = { ...addons[0], transportUrl: 'https://previous.invalid/manifest.json' };
  for (const profile of [{ ...saved, auth: { token: 'fixture' } }, { ...saved, addons: [stale] }]) {
    assert.throws(() => read(profile), error => error instanceof profiles.CinemaProfileError && !error.message.includes('://'));
  }
  assert.deepEqual(writes, []);
});

test('opted-in discovery accepts cover URLs and keeps movie and TV links on the details page', async t => {
  t.after(() => remote.configureRemoteSources(null, origin));
  const seeds = [['movie', 'tt101'], ['series', 'tt202'], ['series', 'tt303', true]];
  const requests = [];
  // All metadata comes from this in-memory transport. No cover or stream is fetched.
  const fetchImpl = async (url, options) => {
    requests.push(url);
    const [type, id] = seeds.find(([kind, key]) => url === `https://v3-cinemeta.strem.io/meta/${kind}/${key}.json`);
    assert.equal(options.credentials, 'omit');
    return Response.json({ meta: {
      id, type, name: 'Fixture ' + id, genres: ['Drama', null, 'Comedy'],
      poster: id === 'tt303' ? ' ' : `https://images.invalid/${id}.jpg`,
      deepLinks: { metaDetailsStreams: '#/player/untrusted' },
    } });
  };
  remote.configureRemoteSources({ ...cinema, remoteSourcesEnabled: false }, origin);
  await discovery.loadDiscovery({ seeds, fetchImpl });
  assert.deepEqual(requests, []);
  remote.configureRemoteSources(cinema, origin);
  assert.equal(remote.remoteSourcesAllowed('reading'), false);
  const { items, failures } = await discovery.loadDiscovery({ seeds, fetchImpl });
  assert.equal(failures, 0);
  assert.equal(requests.length, 3);
  assert.deepEqual(items.map(item => item.poster), ['https://images.invalid/tt101.jpg', 'https://images.invalid/tt202.jpg', null]);
  for (const item of items) {
    assert.deepEqual(item.genres, ['Drama', 'Comedy']);
    assert.deepEqual(item.deepLinks, { metaDetailsVideos: `#/detail/${item.type}/${item.id}`, metaDetailsStreams: null });
  }
  assert.equal(items[2].streamioAnime, true);
  const fallback = artwork.illustrationFor(items[2].name, 'anime');
  assert.ok(fallback.startsWith('/books-assets/illustrations/'));
  assert.ok(existsSync(new URL('../frontend/assets/books/' + fallback.slice('/books-assets/'.length), import.meta.url)));
});
