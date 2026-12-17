import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createSharedAddons, SHARED_ADDON_LIMITS } from './shared-addons.mjs';
const require = createRequire(import.meta.url);
const { createSiteDefaults } = require('../frontend/src/core/siteDefaults.js');
const addon = (id, extra = {}) => ({
  transportUrl: `https://example.test/${id}/manifest.json`,
  manifest: { id, name: `Fixture ${id}`, version: '1.0.0', types: ['movie'], resources: ['stream'], catalogs: [], ...extra },
});
const core = { ...addon('core'), flags: { protected: true } };
async function fixture(t, defaults = [core], saved) {
  const directory = await mkdtemp(join(tmpdir(), 'streamio-shared-validation-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const filename = join(directory, 'shared.json');
  if (saved !== undefined) await writeFile(filename, JSON.stringify({ version: 1, users: { shared: { addons: saved, updatedAt: 'fixture-before' } } }));
  return { filename, shared: createSharedAddons({ filename, readDefaults: async () => defaults }) };
}
async function frontendAccepts(descriptors) {
  const profile = { auth: null, settings: {}, addons: [] };
  const synchronize = createSiteDefaults({
    transport: { getState: async () => ({ profile }) },
    dispatchLocal: async action => {
      if (action.args.action === 'InstallAddon') profile.addons.push(action.args.args);
      else profile.addons = profile.addons.filter(item => item.transportUrl !== action.args.args.transportUrl);
    },
    storage: { getItem: () => null, setItem() {} }, origin: 'https://site.example.test', isManaged: () => true,
    fetchImpl: async () => ({ ok: true, json: async () => ({ sharedAddons: true, addonDescriptors: descriptors, addonDefaultsRevision: 'fixture' }) }),
  });
  await synchronize();
  assert.equal(profile.addons.length, descriptors.length);
}
test('accepted manifests, optional fields and resource forms satisfy actual managed frontend', async t => {
  const { shared } = await fixture(t);
  for (const manifest of [
    {}, { resources: undefined, catalogs: undefined, idPrefixes: null },
    { types: [], resources: [{ name: 'stream', types: null, idPrefixes: ['tt'] }], catalogs: [{ id: 'top', type: 'movie', name: 'Top' }] },
    { resources: ['player', { name: 'library', types: ['movie'], idPrefixes: null }], behaviorHints: { configurable: true } },
  ]) {
    // Match the JSON request boundary; omitted fields are not JS undefined values.
    await shared.change('install', JSON.parse(JSON.stringify(addon('extra', manifest))));
    await frontendAccepts(await shared.read());
  }
});
test('incomplete and malformed install manifests are rejected without changing persisted bytes', async t => {
  const { shared, filename } = await fixture(t);
  await shared.change('install', addon('healthy'));
  const before = await readFile(filename, 'utf8');
  const invalid = [
    null, [], {}, { id: 'missing-fields' }, { id: '', version: '1', types: [] },
    { version: '', types: [] }, { name: '' }, { name: '   ' }, { name: null }, { types: null }, { types: ['movie', 1] },
    { catalogs: null }, { catalogs: [{ id: 'a' }] }, { idPrefixes: [1] },
    { resources: null }, { resources: [null] }, { resources: [{ name: 1 }] },
    { resources: [{ name: 'stream', types: 1 }] }, { resources: [{ name: 'stream', idPrefixes: [1] }] },
    { id: 'a'.repeat(201) },
  ];
  for (const manifest of invalid) {
    const value = addon('bad');
    value.manifest = manifest && !Array.isArray(manifest) && Object.hasOwn(manifest, 'id') ? manifest
      : manifest && !Array.isArray(manifest) ? { ...value.manifest, ...manifest } : manifest;
    if (manifest && Object.keys(manifest).length === 0) value.manifest = {};
    await assert.rejects(shared.change('install', value), { status: 400 });
    assert.equal(await readFile(filename, 'utf8'), before);
  }
  for (const flags of [null, [], { protected: 'false' }, { official: 1 }, { protected: null }]) {
    await assert.rejects(shared.change('install', { ...addon('bad-flags'), flags }), { status: 400 });
    assert.equal(await readFile(filename, 'utf8'), before);
  }
  await frontendAccepts(await shared.read());
});
test('canonical URL reinstall replaces aliases atomically and preserves protected status', async t => {
  const protectedAlias = { ...addon('same'), transportUrl: 'https://EXAMPLE.test:443/same/manifest.json', flags: { protected: true } };
  const { shared } = await fixture(t, [core, protectedAlias]);
  const replacement = { ...addon('same'), manifest: { ...addon('same').manifest, version: '2.0.0' }, flags: { protected: false } };
  await shared.change('install', replacement);
  const result = await shared.read();
  assert.equal(result.length, 2);
  assert.equal(result[1].manifest.version, '2.0.0');
  assert.equal(result[1].flags.protected, true);
  assert.equal(result[1].transportUrl, replacement.transportUrl);
  await assert.rejects(shared.change('uninstall', { transportUrl: protectedAlias.transportUrl }), { status: 400 });
  await frontendAccepts(result);
});
test('conflicting untouched legacy aliases reject installs, but replacing their identity repairs the bundle', async t => {
  const first = addon('first'), second = { ...addon('second'), transportUrl: 'https://EXAMPLE.test:443/first/manifest.json' };
  const { shared, filename } = await fixture(t, [], [core, first, second]);
  const before = await readFile(filename, 'utf8');
  await assert.rejects(shared.read(), { status: 400 });
  await assert.rejects(shared.change('install', addon('other')), { status: 400 });
  assert.equal(await readFile(filename, 'utf8'), before);
  await shared.change('install', first);
  await frontendAccepts(await shared.read());
});
test('equivalent legacy aliases deduplicate read-only without dropping protection', async t => {
  const first = { ...addon('same'), flags: { protected: true } };
  const alias = { ...addon('same'), transportUrl: 'https://EXAMPLE.test:443/same/manifest.json', flags: { protected: false } };
  const { shared, filename } = await fixture(t, [], [first, alias]);
  const before = await readFile(filename, 'utf8');
  const list = await shared.read();
  assert.equal(list.length, 1); assert.equal(list[0].flags.protected, true);
  assert.equal(await readFile(filename, 'utf8'), before);
  await frontendAccepts(list);
});
test('aggregate bytes, nesting, object count and addon count are bounded with atomic rejection', async t => {
  const { shared, filename } = await fixture(t);
  await shared.change('install', { ...addon('large'), description: 'x'.repeat(150000) });
  const before = await readFile(filename, 'utf8');
  const deep = {}; let cursor = deep;
  for (let i = 0; i < SHARED_ADDON_LIMITS.depth + 1; i++) cursor = cursor.next = {};
  for (const value of [
    { ...addon('too-big'), description: 'x'.repeat(SHARED_ADDON_LIMITS.bytes + 1) },
    { ...addon('combined-too-big'), description: 'x'.repeat(150000) },
    { ...addon('deep'), extra: deep },
    { ...addon('many-nodes'), extra: Array(SHARED_ADDON_LIMITS.nodes).fill(0) },
  ]) {
    await assert.rejects(shared.change('install', value), { status: 400 });
    assert.equal(await readFile(filename, 'utf8'), before);
  }
  const hundred = Array.from({ length: 100 }, (_, index) => addon(`entry-${index}`));
  const second = await fixture(t, [], hundred);
  const prior = await readFile(second.filename, 'utf8');
  await assert.rejects(second.shared.change('install', addon('overflow')), { status: 400 });
  assert.equal(await readFile(second.filename, 'utf8'), prior);
});
test('oversized and invalid legacy entries can be removed progressively by URL-only selector', async t => {
  const large = { ...addon('large'), privateFixture: 'x'.repeat(SHARED_ADDON_LIMITS.bytes + 1) };
  const broken = { transportUrl: 'not-a-valid-url', manifest: { id: 'broken' } };
  const { shared } = await fixture(t, [], [core, large, broken]);
  await assert.rejects(shared.read(), { status: 400 });
  const intermediate = await shared.change('uninstall', { transportUrl: large.transportUrl });
  assert.equal(intermediate.length, 2);
  await assert.rejects(shared.read(), { status: 400 });
  await assert.rejects(shared.change('install', addon('new')), { status: 400 });
  await assert.rejects(shared.change('uninstall', { transportUrl: 'missing' }), { status: 400 });
  await shared.change('uninstall', { transportUrl: broken.transportUrl });
  await frontendAccepts(await shared.read());
});
test('cleanup cannot remove a protected invalid descriptor or hide it behind a canonical alias', async t => {
  const bad = { transportUrl: 'https://EXAMPLE.test:443/broken/manifest.json', manifest: { id: 'broken' }, flags: { protected: true } };
  const { shared, filename } = await fixture(t, [], [core, bad]);
  const before = await readFile(filename, 'utf8');
  await assert.rejects(shared.change('uninstall', { transportUrl: 'https://example.test/broken/manifest.json' }), { status: 400 });
  assert.equal(await readFile(filename, 'utf8'), before);
  await shared.change('install', addon('broken'));
  assert.equal((await shared.read())[1].flags.protected, true);
  await frontendAccepts(await shared.read());
});
test('valid bundle cannot remove its final addon; legacy cleanup can reach empty then recover by install', async t => {
  const good = await fixture(t, [addon('only')]);
  await assert.rejects(good.shared.change('uninstall', { transportUrl: addon('only').transportUrl }), { status: 400 });
  assert.equal((await good.shared.read()).length, 1);
  const legacy = await fixture(t, [], [{ transportUrl: 'broken', manifest: {} }]);
  await legacy.shared.change('uninstall', { transportUrl: 'broken' });
  assert.deepEqual(await legacy.shared.read(), []);
  await legacy.shared.change('install', addon('recovered'));
  await frontendAccepts(await legacy.shared.read());
});
test('credentials in paths/query, activity resources and existing HTTP defaults remain unchanged', async t => {
  const legacyHttp = { ...addon('local'), transportUrl: 'http://localhost:11470/manifest.json' };
  const { shared } = await fixture(t, [core, legacyHttp]);
  const value = { ...addon('private-fixture', { resources: ['player', 'library'] }), transportUrl: 'https://example.test/FAKE-PATH/manifest.json?apikey=FAKE-ONLY', privateMetadata: { fixture: true } };
  await shared.change('install', value);
  const list = await shared.read();
  assert.equal(list[1].transportUrl, legacyHttp.transportUrl);
  assert.equal(list[2].transportUrl, value.transportUrl);
  assert.deepEqual(list[2].privateMetadata, value.privateMetadata);
  assert.deepEqual(list[2].manifest.resources, value.manifest.resources);
  await frontendAccepts(list);
  await assert.rejects(shared.change('install', legacyHttp), { status: 400 });
});
test('concurrent canonical replacements never persist duplicate identities', async t => {
  const { shared } = await fixture(t);
  await Promise.all(Array.from({ length: 8 }, (_, index) => shared.change('install', {
    ...addon('same', { version: `${index}.0.0` }), transportUrl: index % 2 ? 'https://EXAMPLE.test:443/same/manifest.json' : addon('same').transportUrl,
  })));
  const list = await shared.read();
  assert.equal(list.length, 2);
  assert.equal(list[1].manifest.version, '7.0.0');
  await frontendAccepts(list);
});
