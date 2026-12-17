// Streamio official catalogue capability regressions, 2026. GPL-2.0; see frontend/LICENSE.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSiteDefaults } = require('../src/core/siteDefaults');
const { createSearchResultsHarness } = require('./helpers/searchResultsHarness.cjs');

const URL = 'https://v3-cinemeta.strem.io/manifest.json';
const stub = () => ({
    transportUrl: URL, flags: { official: true, protected: true },
    manifest: { id: 'com.linvo.cinemeta', version: '3.0.0', name: 'Cinemeta',
        types: ['movie', 'series'], resources: ['catalog', 'meta'],
        catalogs: [{ type: 'movie', id: 'top' }, { type: 'series', id: 'top' }] },
});
const install = (h, addon) => h.dispatchCore({ action: 'Ctx', args: { action: 'InstallAddon', args: addon } });
const target = h => h.coreState('ctx').profile.addons.find(addon => addon.transportUrl === URL);
const installs = f => f.actions.filter(action => action.args?.action === 'InstallAddon');

async function fixture(t) {
    const h = await createSearchResultsHarness();
    t.after(h.dispose);
    install(h, stub());
    // Thirteen additional owned descriptors verify position/config preservation,
    // without reading a real account, add-on file, profile or library.
    for (let index = 1; index < 14; index += 1) install(h, {
        transportUrl: 'https://source-' + index + '.example.invalid/configured/manifest.json',
        flags: { official: false, protected: false },
        manifest: { id: 'owned-' + index, version: '1.0.0', name: 'Owned source',
            types: ['movie'], resources: ['catalog'], catalogs: [{ id: 'owned', type: 'movie' }] },
    });
    const before = h.coreState('ctx').profile;
    const config = { sharedAddons: true, addonProfileKey: 'owned', addonDefaultsRevision: 'owned-r1',
        addonDescriptors: before.addons.map(addon => addon.transportUrl === URL ? stub() : structuredClone(addon)) };
    const storage = new Map([['streamio-addon-defaults:owned', 'owned-r1'], ['library', 'owned-private-library'], ['library_recent', 'owned-private-progress']]);
    const actions = [];
    const sync = createSiteDefaults({
        transport: { getState: async model => h.coreState(model), dispatch: async (action, model) => { actions.push(structuredClone(action)); h.dispatchCore(action, model); } },
        dispatchLocal: async (action, model) => { actions.push(structuredClone(action)); h.dispatchCore(action, model); },
        storage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
        origin: 'https://app.example.invalid', isManaged: () => true,
        fetchImpl: async (url, options) => {
            assert.equal(url, '/site-config.json');
            assert.equal(options.credentials, 'same-origin');
            return { ok: true, json: async () => config };
        },
    });
    return { h, before, config, storage, actions, sync };
}

test('actual core replaces the seeded capability gap once and restores Movie/Series search plus native genre choices', async t => {
    const f = await fixture(t);
    const rawConfig = JSON.stringify(f.config);
    f.h.beginQuery(new URLSearchParams({ search: 'owned-before-repair' }));
    assert.equal(f.h.state().catalogs.filter(catalog => catalog.addon.manifest.id === 'com.linvo.cinemeta').length, 0, 'the actual stale core has no Cinemeta search catalogues');
    await f.sync();
    assert.equal(installs(f).length, 1, 'capability-only difference must update exactly the existing Cinemeta descriptor');
    assert.equal(installs(f)[0].args.args.transportUrl, URL);
    const after = f.h.coreState('ctx').profile;
    assert.deepEqual(after.addons.map(addon => addon.transportUrl), f.before.addons.map(addon => addon.transportUrl));
    assert.deepEqual(after.addons.filter(addon => addon.transportUrl !== URL), f.before.addons.filter(addon => addon.transportUrl !== URL));
    assert.deepEqual(after.auth, f.before.auth);
    assert.deepEqual(after.settings, f.before.settings);
    assert.equal(JSON.stringify(f.config), rawConfig, 'source configuration and every original descriptor are immutable');
    assert.equal(f.storage.get('library'), 'owned-private-library');
    assert.equal(f.storage.get('library_recent'), 'owned-private-progress');
    assert.ok(!f.actions.some(action => action.args?.action === 'UninstallAddon' || action.args?.action === 'UpdateSettings'));

    f.h.setResponse('ready');
    f.h.beginQuery(new URLSearchParams({ search: 'owned-after-repair' }));
    const rows = f.h.state().catalogs.filter(catalog => catalog.addon.manifest.id === 'com.linvo.cinemeta');
    assert.deepEqual(rows.map(catalog => [catalog.type, catalog.id]), [['movie', 'top'], ['series', 'top']]);
    f.h.loadRange({ start: 0, end: f.h.state().catalogs.length - 1 });
    await f.h.waitFor(state => state.catalogs.filter(catalog => catalog.addon.manifest.id === 'com.linvo.cinemeta').every(catalog => catalog.content?.type === 'Ready'));
    assert.ok(f.h.render().includes('Synthetic matching title'), 'actual Search renders the intercepted catalogue response');

    for (const type of ['movie', 'series']) {
        f.h.dispatchCore({ action: 'Load', args: { model: 'CatalogWithFiltersSelection', args: {
            request: { base: URL, path: { resource: 'catalog', type, id: 'top', extra: [['genre', 'Action']] } },
        } } }, 'discover');
        const discover = f.h.coreState('discover');
        const genre = discover.selectable.extra.find(extra => extra.name === 'genre');
        assert.ok(genre, 'the actual core emits a genre control');
        assert.equal(genre.isRequired, false);
        assert.equal(genre.options.find(option => option.selected)?.value, 'Action');
        assert.ok(genre.options.some(option => option.value === null && !option.deepLinks.discover.includes('genre=')), 'native clearing link is retained');
        assert.equal(genre.options.some(option => option.value === 'Reality-TV'), type === 'series');
        assert.deepEqual(discover.selected.request.path.extra, [['genre', 'Action']]);
    }
    assert.ok(f.h.requests.every(request => request.intercepted), 'there is no real network request');
});

test('actual core normalized extra defaults and equivalent ordering do not reinstall on repeated refresh', async t => {
    const f = await fixture(t);
    await f.sync();
    assert.equal(installs(f).length, 1);
    const normalized = target(f.h);
    assert.ok(normalized.manifest.catalogs.every(catalog => catalog.extra.every(extra =>
        extra.isRequired === false && extra.optionsLimit === 1 && Array.isArray(extra.options))));
    for (let index = 0; index < 4; index += 1) await f.sync();
    assert.equal(installs(f).length, 1, '30-second/focus refresh must be idempotent after real core normalization');

    const reordered = structuredClone(normalized);
    for (const catalog of reordered.manifest.catalogs) {
        catalog.extra.reverse();
        for (const extra of catalog.extra) {
            extra.options.reverse();
            if (!extra.options.length) delete extra.options;
            delete extra.isRequired;
            delete extra.optionsLimit;
        }
    }
    f.config.addonDescriptors = f.config.addonDescriptors.map(addon => addon.transportUrl === URL ? reordered : addon);
    await f.sync();
    assert.equal(installs(f).length, 1, 'equivalent declarations and omitted core defaults do not create churn');
});

test('an explicit capability-only update is applied and then stable, without invented genre options', async t => {
    const f = await fixture(t);
    const explicit = stub();
    explicit.manifest.catalogs = explicit.manifest.catalogs.map(catalog => ({
        ...catalog, extra: [{ name: 'search', isRequired: true, optionsLimit: 2 }],
    }));
    f.config.addonDescriptors = f.config.addonDescriptors.map(addon => addon.transportUrl === URL ? explicit : addon);
    await f.sync();
    assert.equal(installs(f).length, 1);
    assert.deepEqual(target(f.h).manifest.catalogs[0].extra, [{ name: 'search', isRequired: true, options: [], optionsLimit: 2 }]);
    assert.equal(target(f.h).manifest.catalogs.some(catalog => catalog.extra.some(extra => extra.name === 'genre')), false);
    await f.sync();
    assert.equal(installs(f).length, 1);
});

test('legacy extraSupported declarations survive core normalization and ordering without a reinstall loop', async t => {
    const f = await fixture(t);
    const legacy = stub();
    legacy.manifest.catalogs = legacy.manifest.catalogs.map(catalog => ({
        ...catalog, extraSupported: ['search', 'skip'], extraRequired: ['search'],
    }));
    f.config.addonDescriptors = f.config.addonDescriptors.map(addon => addon.transportUrl === URL ? legacy : addon);
    await f.sync();
    assert.equal(installs(f).length, 1);
    const normalized = target(f.h);
    assert.deepEqual(normalized.manifest.catalogs[0].extraSupported, ['search', 'skip']);
    assert.deepEqual(normalized.manifest.catalogs[0].extraRequired, ['search']);
    assert.equal(Object.hasOwn(normalized.manifest.catalogs[0], 'extra'), false);
    legacy.manifest.catalogs.forEach(catalog => catalog.extraSupported.reverse());
    await f.sync();
    assert.equal(installs(f).length, 1);
});

test('hydration only derives the exact official known stub and leaves all other descriptors/declarations intact', () => {
    const { withOfficialCatalogCapabilities } = require('../src/core/officialCatalogCapabilities');
    const known = stub(), before = structuredClone(known);
    const enriched = withOfficialCatalogCapabilities(known);
    assert.notStrictEqual(enriched, known);
    assert.deepEqual(known, before);
    assert.strictEqual(enriched.flags, known.flags);
    assert.equal(enriched.transportUrl, known.transportUrl);
    assert.equal(enriched.manifest.version, known.manifest.version, 'the stored add-on version is not fabricated');
    assert.deepEqual(enriched.manifest.catalogs.map(catalog => [catalog.type, catalog.id]), [['movie', 'top'], ['series', 'top']]);
    for (const transportUrl of [
        'http://v3-cinemeta.strem.io/manifest.json',
        'https://v3-cinemeta.strem.io.evil.invalid/manifest.json',
        'https://v3-cinemeta.strem.io/manifest.json?configuration=owned',
        'https://v3-cinemeta.strem.io/manifest.json#owned',
        '/site-addon-resource/' + 'a'.repeat(64) + '/manifest.json',
    ]) {
        const descriptor = { ...stub(), transportUrl };
        assert.strictEqual(withOfficialCatalogCapabilities(descriptor), descriptor);
    }
    for (const change of [
        manifest => { manifest.id = 'unrelated'; },
        manifest => { manifest.version = '3.0.14'; },
        manifest => { manifest.catalogs.forEach(catalog => { catalog.id = 'custom'; }); },
        manifest => { manifest.catalogs.forEach(catalog => { catalog.type = 'anime'; }); },
        ...['extra', 'extraSupported', 'extraRequired', 'genres'].flatMap(field => [[], null, ['custom']].map(value =>
            manifest => { manifest.catalogs.forEach(catalog => { catalog[field] = value; }); })),
    ]) {
        const descriptor = stub();
        change(descriptor.manifest);
        const original = structuredClone(descriptor);
        assert.strictEqual(withOfficialCatalogCapabilities(descriptor), descriptor);
        assert.deepEqual(descriptor, original);
    }
});


test('actual core null options, uint32 limits and ignored extension fields retain stable signatures', async t => {
    const f = await fixture(t);
    const explicit = stub();
    explicit.manifest.catalogs.forEach(catalog => {
        catalog.extra = [{ name: 'search', options: null, optionsLimit: 0, future: { retained: true } },
            { name: 'owned-extension', options: ['العربية'], optionsLimit: 0xffffffff }];
        catalog.extraSupported = { ignoredByModernCore: true };
        catalog.extraRequired = null;
        catalog.unknownExtension = ['retained'];
    });
    f.config.addonDescriptors = f.config.addonDescriptors.map(addon => addon.transportUrl === URL ? explicit : addon);
    const saved = JSON.stringify(f.config);
    await f.sync();
    assert.equal(installs(f).length, 1);
    assert.deepEqual(target(f.h).manifest.catalogs[0].extra, [
        { name: 'search', isRequired: false, options: [], optionsLimit: 0 },
        { name: 'owned-extension', isRequired: false, options: ['العربية'], optionsLimit: 0xffffffff },
    ]);
    assert.deepEqual(installs(f)[0].args.args.manifest.catalogs, explicit.manifest.catalogs, 'unknown fields are passed through without rewriting descriptors');
    for (let index = 0; index < 3; index += 1) await f.sync();
    assert.equal(installs(f).length, 1);
    assert.equal(JSON.stringify(f.config), saved);

    explicit.manifest.catalogs.forEach(catalog => {
        catalog.extra = null; catalog.extraSupported = ['search']; catalog.extraRequired = [];
    });
    await f.sync();
    assert.equal(installs(f).length, 2);
    assert.deepEqual(target(f.h).manifest.catalogs[0].extraSupported, ['search']);
    assert.equal(Object.prototype.hasOwnProperty.call(target(f.h).manifest.catalogs[0], 'extra'), false);
    await f.sync();
    assert.equal(installs(f).length, 2, 'explicit null modern extra retains the core legacy representation without hydration or churn');
});
