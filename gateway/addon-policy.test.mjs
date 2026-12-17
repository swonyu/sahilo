import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSharedAddons } from './shared-addons.mjs';
import { applySharedAddonPolicy, YOUTUBE_CHANNELS_ID } from './addon-policy.mjs';

const descriptor = (id, extra = {}) => ({
  transportUrl: 'https://example.test/' + encodeURIComponent(id) + '/manifest.json',
  manifest: { id, name: id, version: '1.0.0', types: ['series'], catalogs: [], ...extra },
});
const youtube = descriptor(YOUTUBE_CHANNELS_ID);
const core = { ...descriptor('com.linvo.cinemeta'), flags: { protected: true } };
const playback = descriptor('com.stremio.torrentio.addon');
const trailer = descriptor('other.trailers', { streams: [{ ytId: 'public-video' }] });

test('removes only exact YouTube channel provider without mutating input', () => {
  const input = [core, youtube, playback, trailer];
  const result = applySharedAddonPolicy(input);
  assert.deepEqual(result, [core, playback, trailer]);
  assert.equal(input.length, 4);
  assert.equal(result[0], core);
  assert.equal(result[1], playback);
  assert.equal(result[2], trailer);
});
test('retains similar names, stream transports and credential-bearing fields unchanged', () => {
  const provider = descriptor('other.youtube', { name: 'YouTube trailers' });
  provider.transportUrl = 'https://example.test/private-placeholder/manifest.json';
  const result = applySharedAddonPolicy([provider]);
  assert.equal(result[0], provider);
  assert.equal(result[0].transportUrl, provider.transportUrl);
});
test('idempotent policy retains ordering and core protection', () => {
  const result = applySharedAddonPolicy([youtube, core, playback]);
  assert.deepEqual(applySharedAddonPolicy(result), result);
  assert.equal(result[0].flags.protected, true);
});

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'streamio-addon-policy-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, 'shared.json');
  return { filename, store: createSharedAddons({ filename, readDefaults: async () => [core, youtube, playback, trailer] }) };
}
test('new users receive filtered site defaults without writing data', async (t) => {
  const { store, filename } = await fixture(t);
  assert.deepEqual(await store.read(), [core, playback, trailer]);
  await assert.rejects(readFile(filename), { code: 'ENOENT' });
});
test('saved shared bundle is filtered for existing users and keeps playback', async (t) => {
  const { store } = await fixture(t);
  const extra = descriptor('extra.catalog');
  await store.change('install', extra);
  assert.deepEqual(await store.read(), [core, playback, trailer, { ...extra, flags: {} }]);
});
test('requested channel removal is harmless when repeated; core cannot be removed', async (t) => {
  const { store } = await fixture(t);
  await store.change('uninstall', youtube);
  await store.change('uninstall', youtube);
  assert.deepEqual(await store.read(), [core, playback, trailer]);
  await assert.rejects(store.change('uninstall', core), { status: 400 });
});
test('the excluded channel provider cannot silently reappear through shared install', async (t) => {
  const { store } = await fixture(t);
  await assert.rejects(store.change('install', youtube), { status: 400 });
  assert.deepEqual(await store.read(), [core, playback, trailer]);
});

test('legacy saved bundle is filtered read-only with no credential or preference migration', async (t) => {
  const { store, filename } = await fixture(t);
  const original = JSON.stringify({ version: 1, users: { shared: { addons: [core, youtube, playback], updatedAt: '2026-01-01T00:00:00.000Z' } } });
  await writeFile(filename, original);
  assert.deepEqual(await store.read(), [core, playback]);
  assert.equal(await readFile(filename, 'utf8'), original);
});
