const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createSiteDefaults, preparePrivateAddonProfile, SETUP_ERROR, CinemaSetupError } = require('../src/core/siteDefaults');
const { queueSettingsUpdate, invalidateSettingsUpdates } = require('../src/core/settingsUpdates');

const addon = (id = 'open', version = '1.0.0') => ({
    transportUrl: `https://${id}.example.invalid/manifest.json`,
    manifest: { id, name: id, version, types: ['movie'], resources: [{ name: 'stream', types: ['movie'], idPrefixes: ['open:'] }] },
});
const publicCoreAddon = () => ({ ...addon('public-core'), transportUrl: 'https://v3-cinemeta.strem.io/manifest.json' });
const fixture = ({ origin = 'http://127.0.0.1:8080', config = { sharedAddons: true, addonDescriptors: [addon()], addonDefaultsRevision: 'r1' }, addons = [], fetchImpl, managed = true, rejectInstall = false, rejectUninstall = false, digest } = {}) => {
    const profile = { auth: null, addons, settings: { volume: 0.5, streamingServerUrl: 'http://localhost:11470/' } };
    const storage = new Map([['library', 'private library'], ['library_recent', 'private recent']]);
    const actions = [];
    const transport = {
        getState: async () => ({ profile: structuredClone(profile) }),
        dispatch: async (action) => {
            actions.push(action);
            if (action.args.action === 'UpdateSettings') profile.settings = action.args.args;
        },
    };
    const dispatchLocal = async (action) => {
        actions.push(action);
        const descriptor = action.args.args;
        if (action.args.action === 'InstallAddon' && !rejectInstall) {
            profile.addons = profile.addons.filter((current) => current.transportUrl !== descriptor.transportUrl).concat(structuredClone(descriptor));
        }
        if (action.args.action === 'UninstallAddon' && !rejectUninstall) profile.addons = profile.addons.filter((current) => current.transportUrl !== descriptor.transportUrl);
    };
    const sync = createSiteDefaults({ transport, dispatchLocal, origin, isManaged: () => managed,
        storage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
            removeItem: (key) => storage.delete(key) },
        ...(digest ? { digest } : {}),
        fetchImpl: fetchImpl || (async () => ({ ok: true, json: async () => config })),
    });
    return { sync, profile, storage, actions, transport, dispatchLocal };
};

test('private transport migrates only exact persisted URLs before core init and preserves profile data', async () => {
    const legacy = { ...addon('legacy'), flags: { protected: true, official: true } };
    const unrelated = { ...publicCoreAddon(), flags: { protected: true } };
    const desired = { ...addon('proxy'), transportUrl: 'http://127.0.0.1:8080/site-addon-resource/' + 'a'.repeat(64) + '/manifest.json', legacyTransportHash: 'b'.repeat(64) };
    const profile = { auth: null, addons: [legacy, unrelated], settings: { theme: 'dark' }, custom: { retained: true } };
    const saved = JSON.stringify(profile);
    const storage = new Map([['profile', saved], ['library', 'private library'], ['library_recent', 'private recent']]);
    let configRequests = 0;
    const result = await preparePrivateAddonProfile({
        storage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
        origin: 'http://127.0.0.1:8080', isManaged: () => true,
        fetchImpl: async () => { configRequests++; return { ok: true, json: async () => ({ sharedAddons: true, privateAddonTransport: true, addonDescriptors: [desired] }) }; },
        digest: async value => value === legacy.transportUrl ? 'b'.repeat(64) : 'c'.repeat(64),
    });
    assert.equal(result.migrated, true);
    assert.equal(configRequests, 1);
    const migrated = JSON.parse(storage.get('profile'));
    assert.deepEqual(migrated.addons, [desired, unrelated]);
    assert.deepEqual(migrated.settings, profile.settings);
    assert.deepEqual(migrated.custom, profile.custom);
    assert.equal(storage.get('library'), 'private library');
    assert.equal(storage.get('library_recent'), 'private recent');
});

test('private pre-init migration removes a protected legacy URL without duplicating an already installed proxy', async () => {
    const legacy = { ...addon('legacy'), flags: { protected: true } };
    const desired = { ...addon('proxy'), transportUrl: 'http://127.0.0.1:8080/site-addon-resource/' + 'a'.repeat(64) + '/manifest.json', legacyTransportHash: 'b'.repeat(64) };
    const profile = { auth: null, addons: [{ ...desired, legacyTransportHash: undefined, privateMetadata: 'obsolete cached settings' }, legacy], settings: { autoplay: false } };
    const storage = new Map([['profile', JSON.stringify(profile)]]);
    await preparePrivateAddonProfile({ storage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
        origin: 'http://127.0.0.1:8080', isManaged: () => true,
        fetchImpl: async () => ({ ok: true, json: async () => ({ sharedAddons: true, privateAddonTransport: true, addonDescriptors: [desired] }) }),
        digest: async () => 'b'.repeat(64),
    });
    const migrated = JSON.parse(storage.get('profile'));
    assert.equal(migrated.addons.length, 1);
    assert.deepEqual(migrated.addons[0], desired, 'the authenticated canonical descriptor replaces all stale cached fields');
    assert.deepEqual(migrated.settings, { autoplay: false });
});

test('private pre-init migration collapses duplicate exact legacy URLs to one canonical proxy', async () => {
    const legacy = { ...addon('legacy'), flags: { protected: true } };
    const desired = { ...addon('proxy'), transportUrl: 'http://127.0.0.1:8080/site-addon-resource/' + 'a'.repeat(64) + '/manifest.json', legacyTransportHash: 'b'.repeat(64) };
    const storage = new Map([['profile', JSON.stringify({ auth: null, addons: [legacy, structuredClone(legacy)], settings: { volume: 0.8 } })]]);
    await preparePrivateAddonProfile({ storage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
        origin: 'http://127.0.0.1:8080', isManaged: () => true,
        fetchImpl: async () => ({ ok: true, json: async () => ({ sharedAddons: true, privateAddonTransport: true, addonDescriptors: [desired] }) }),
        digest: async () => 'b'.repeat(64),
    });
    assert.deepEqual(JSON.parse(storage.get('profile')).addons, [desired]);
    assert.equal(JSON.parse(storage.get('profile')).settings.volume, 0.8);
});

test('pre-init migration makes protected core defaults safe without relying on protected uninstall', async () => {
    const legacy = { ...addon('legacy'), flags: { protected: true } };
    const protectedPublic = { ...publicCoreAddon(), flags: { protected: true } };
    const desired = { ...addon('proxy'), transportUrl: 'http://127.0.0.1:8080/site-addon-resource/' + 'a'.repeat(64) + '/manifest.json', legacyTransportHash: 'b'.repeat(64) };
    const storage = new Map([['profile', JSON.stringify({ auth: null, addons: [legacy, protectedPublic], settings: { volume: 0.6 } })]]);
    await preparePrivateAddonProfile({ storage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
        origin: 'http://127.0.0.1:8080', isManaged: () => true,
        fetchImpl: async () => ({ ok: true, json: async () => ({ sharedAddons: true, privateAddonTransport: true, addonDescriptors: [desired] }) }),
        digest: async value => value === legacy.transportUrl ? 'b'.repeat(64) : 'c'.repeat(64),
    });
    // Model the core contract: protected entries reject UninstallAddon.
    const loadedCoreProfile = JSON.parse(storage.get('profile'));
    const uninstall = async item => { if (item.flags?.protected) throw Error('protected add-on cannot be uninstalled'); };
    await assert.rejects(uninstall(protectedPublic), /protected add-on/);
    assert.deepEqual(loadedCoreProfile.addons.map(item => item.transportUrl), [desired.transportUrl, protectedPublic.transportUrl]);
    assert.equal(loadedCoreProfile.addons.some(item => item.transportUrl === legacy.transportUrl), false);
    assert.equal(loadedCoreProfile.settings.volume, 0.6);
});

test('private migration fails closed without rewriting for auth, bad config, or digest failure', async () => {
    const legacy = { ...addon('legacy'), flags: { protected: true } };
    const desired = { ...addon('proxy'), transportUrl: 'http://127.0.0.1:8080/site-addon-resource/' + 'a'.repeat(64) + '/manifest.json', legacyTransportHash: 'b'.repeat(64) };
    for (const [profile, config, digest] of [
        [{ auth: { token: 'x' }, addons: [legacy] }, { sharedAddons: true, privateAddonTransport: true, addonDescriptors: [desired] }, async () => 'b'.repeat(64)],
        [{ auth: null, addons: [legacy] }, { sharedAddons: true, privateAddonTransport: true, addonDescriptors: [{ ...desired, transportUrl: 'https://provider.invalid/manifest.json' }] }, async () => 'b'.repeat(64)],
        [{ auth: null, addons: [legacy] }, { sharedAddons: true, privateAddonTransport: true, addonDescriptors: [desired] }, async () => { throw Error('digest failed'); }],
    ]) {
        const saved = JSON.stringify(profile);
        const storage = new Map([['profile', saved]]);
        await assert.rejects(preparePrivateAddonProfile({ storage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
            origin: 'http://127.0.0.1:8080', isManaged: () => true,
            fetchImpl: async () => ({ ok: true, json: async () => config }), digest }), { message: SETUP_ERROR });
        assert.equal(storage.get('profile'), saved);
    }
});

test('private pre-init mode blocks unmatched stale third-party URLs after configured source rotation', async () => {
    const desired = { ...addon('proxy'), transportUrl: 'http://127.0.0.1:8080/site-addon-resource/' + 'a'.repeat(64) + '/manifest.json', legacyTransportHash: 'b'.repeat(64) };
    for (const flags of [{ protected: true }, {}]) {
        const stale = { ...addon('rotated-away'), transportUrl: 'https://old-provider.example.invalid/manifest.json', flags };
        const saved = JSON.stringify({ auth: null, addons: [stale], settings: { theme: 'dark' } });
        const storage = new Map([['profile', saved]]);
        await assert.rejects(preparePrivateAddonProfile({ storage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
            origin: 'http://127.0.0.1:8080', isManaged: () => true,
            fetchImpl: async () => ({ ok: true, json: async () => ({ sharedAddons: true, privateAddonTransport: true, addonDescriptors: [desired] }) }),
            digest: async () => 'c'.repeat(64),
        }), { message: SETUP_ERROR });
        assert.equal(storage.get('profile'), saved, 'unknown add-ons stay untouched when private transport cannot account for them');
    }
});

test('private migration detects another tab changing profile while hashing and never overwrites it', async () => {
    const legacy = { ...addon('legacy'), flags: { protected: true } };
    const desired = { ...addon('proxy'), transportUrl: 'http://127.0.0.1:8080/site-addon-resource/' + 'a'.repeat(64) + '/manifest.json', legacyTransportHash: 'b'.repeat(64) };
    const original = JSON.stringify({ auth: null, addons: [legacy], settings: { volume: 0.1 } });
    const changed = JSON.stringify({ auth: null, addons: [legacy], settings: { volume: 0.9 } });
    const storage = new Map([['profile', original]]);
    await assert.rejects(preparePrivateAddonProfile({ storage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
        origin: 'http://127.0.0.1:8080', isManaged: () => true,
        fetchImpl: async () => ({ ok: true, json: async () => ({ sharedAddons: true, privateAddonTransport: true, addonDescriptors: [desired] }) }),
        digest: async () => { storage.set('profile', changed); return 'b'.repeat(64); },
    }), { message: SETUP_ERROR });
    assert.equal(storage.get('profile'), changed);
});

test('private pre-init no-op detects another tab replacing safe profile with raw legacy before core init', async () => {
    const desired = { ...addon('proxy'), transportUrl: 'http://127.0.0.1:8080/site-addon-resource/' + 'a'.repeat(64) + '/manifest.json', legacyTransportHash: 'b'.repeat(64) };
    const original = JSON.stringify({ auth: null, addons: [{ ...desired }], settings: { volume: 0.2 } });
    const changed = JSON.stringify({ auth: null, addons: [addon('legacy')], settings: { volume: 0.2 } });
    const storage = new Map([['profile', original]]);
    await assert.rejects(preparePrivateAddonProfile({ storage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
        origin: 'http://127.0.0.1:8080', isManaged: () => true,
        fetchImpl: async () => { storage.set('profile', changed); return { ok: true, json: async () => ({ sharedAddons: true, privateAddonTransport: true, addonDescriptors: [desired] }) }; },
    }), { message: SETUP_ERROR });
    assert.equal(storage.get('profile'), changed);
});

test('a running core requests a worker stop and reload before touching an exact legacy provider', async () => {
    const legacy = { ...addon('legacy'), flags: { protected: true } };
    const desired = { ...addon('proxy'), transportUrl: 'http://127.0.0.1:8080/site-addon-resource/' + 'a'.repeat(64) + '/manifest.json', legacyTransportHash: 'b'.repeat(64) };
    const f = fixture({ addons: [legacy], config: { sharedAddons: true, privateAddonTransport: true, addonDescriptors: [desired] },
        digest: async () => 'b'.repeat(64) });
    let reloadRequests = 0;
    const sync = createSiteDefaults({ transport: f.transport, dispatchLocal: async action => f.actions.push(action),
        storage: { getItem: () => null, setItem: () => {} }, origin: 'http://127.0.0.1:8080', isManaged: () => true,
        fetchImpl: async () => ({ ok: true, json: async () => ({ sharedAddons: true, privateAddonTransport: true, addonDescriptors: [desired] }) }),
        digest: async () => 'b'.repeat(64), onPrivateMigrationRequired: () => { reloadRequests++; },
    });
    await assert.rejects(sync(), { message: SETUP_ERROR });
    assert.equal(reloadRequests, 1);
    assert.deepEqual(f.actions, [], 'the core must not install/uninstall while its profile contains a raw provider URL');
    assert.deepEqual(f.profile.addons, [legacy]);
});

test('a running private core blocks every unmatched third-party transport before dispatch regardless of flags', async () => {
    const desired = { ...addon('proxy'), transportUrl: 'http://127.0.0.1:8080/site-addon-resource/' + 'a'.repeat(64) + '/manifest.json', legacyTransportHash: 'b'.repeat(64) };
    for (const flags of [{ protected: true }, {}]) {
        const stale = { ...addon('rotated-away'), transportUrl: 'https://old-provider.example.invalid/manifest.json', flags };
        const f = fixture({ addons: [stale], config: { sharedAddons: true, privateAddonTransport: true, addonDescriptors: [desired] }, digest: async () => 'c'.repeat(64) });
        let reloadRequests = 0;
        const sync = createSiteDefaults({ transport: f.transport, dispatchLocal: async action => f.actions.push(action),
            storage: { getItem: () => null, setItem: () => {} }, origin: 'http://127.0.0.1:8080', isManaged: () => true,
            fetchImpl: async () => ({ ok: true, json: async () => ({ sharedAddons: true, privateAddonTransport: true, addonDescriptors: [desired] }) }),
            digest: async () => 'c'.repeat(64), onPrivateMigrationRequired: () => { reloadRequests++; },
        });
        await assert.rejects(sync(), { message: SETUP_ERROR });
        assert.equal(reloadRequests, 1);
        assert.deepEqual(f.actions, []);
        assert.deepEqual(f.profile.addons, [stale]);
    }
});

test('a new website account installs resource descriptors before readiness without changing private libraries', async () => {
    const f = fixture();
    await f.sync(true);
    assert.deepEqual(f.profile.addons, [addon()]);
    assert.equal(f.storage.get('library'), 'private library');
    assert.equal(f.storage.get('library_recent'), 'private recent');
    assert.equal(f.storage.get('streamio-addon-defaults:guest'), 'r1');
});

test('concurrent startup and focus refresh await the same operation', async () => {
    let release;
    let requests = 0;
    const f = fixture({ fetchImpl: async () => {
        requests++;
        await new Promise((resolve) => { release = resolve; });
        return { ok: true, json: async () => ({ sharedAddons: true, addonDescriptors: [addon()] }) };
    } });
    const startup = f.sync(true);
    const refresh = f.sync(false);
    assert.equal(startup, refresh);
    await new Promise(setImmediate);
    assert.equal(requests, 1);
    assert.equal(f.profile.addons.length, 0);
    release();
    await refresh;
    assert.equal(f.profile.addons.length, 1);
});

test('forced post-save reconciliation waits out a stale in-flight config then fetches canonical state again', async () => {
    let releaseOldFetch;
    let requests = 0;
    const stale = { sharedAddons: true, addonDescriptors: [addon('stale')], addonDefaultsRevision: 'before-save' };
    const canonical = { sharedAddons: true, addonDescriptors: [addon('canonical')], addonDefaultsRevision: 'after-save' };
    const f = fixture({ config: canonical, fetchImpl: async () => {
        requests++;
        if (requests === 1) {
            await new Promise(resolve => { releaseOldFetch = resolve; });
            return { ok: true, json: async () => stale };
        }
        return { ok: true, json: async () => canonical };
    } });
    const preSaveRefresh = f.sync();
    await new Promise(setImmediate);
    const postSaveRefresh = f.sync(false, true);
    await new Promise(setImmediate);
    assert.equal(requests, 1, 'forced refresh must wait while the older request is active');
    releaseOldFetch();
    await Promise.all([preSaveRefresh, postSaveRefresh]);
    assert.equal(requests, 2, 'forced refresh performs a new config fetch after the old request settles');
    assert.deepEqual(f.profile.addons.map(item => item.transportUrl), [canonical.addonDescriptors[0].transportUrl]);
    assert.equal(f.storage.get('streamio-addon-defaults:guest'), 'after-save');
});

test('each save queues a fresh reconciliation even when another forced refresh is already fetching', async () => {
    let releaseFirst;
    let enteredFirst;
    const firstStarted = new Promise(resolve => { enteredFirst = resolve; });
    let requests = 0;
    let serverState = { sharedAddons: true, addonDescriptors: [addon('first-save')], addonDefaultsRevision: 'save-1' };
    const f = fixture({ fetchImpl: async () => {
        requests++;
        const snapshot = serverState;
        if (requests === 1) {
            enteredFirst();
            await new Promise(resolve => { releaseFirst = resolve; });
        }
        return { ok: true, json: async () => snapshot };
    } });
    const firstSaveRefresh = f.sync(false, true);
    await firstStarted;
    serverState = { sharedAddons: true, addonDescriptors: [addon('second-save')], addonDefaultsRevision: 'save-2' };
    const secondSaveRefresh = f.sync(false, true);
    releaseFirst();
    await Promise.all([firstSaveRefresh, secondSaveRefresh]);
    assert.equal(requests, 2, 'each save must have a request generation started after its call');
    assert.deepEqual(f.profile.addons.map(item => item.transportUrl), [addon('second-save').transportUrl]);
    assert.equal(f.storage.get('streamio-addon-defaults:guest'), 'save-2');
});

test('transient configuration failure rejects readiness and a later retry repairs the profile', async () => {
    let requests = 0;
    const f = fixture({ fetchImpl: async () => ++requests === 1 ? { ok: false } : { ok: true, json: async () => ({ sharedAddons: true, addonDescriptors: [addon()] }) } });
    await assert.rejects(f.sync(true), { message: SETUP_ERROR });
    assert.equal(f.actions.length, 0);
    await f.sync(true);
    assert.equal(f.profile.addons.length, 1);
});

test('old revision markers do not hide missing add-ons or missing stream resources', async () => {
    const stale = addon();
    stale.manifest.resources = ['catalog'];
    const f = fixture({ addons: [stale] });
    f.storage.set('streamio-addon-defaults:guest', 'r1');
    await f.sync();
    assert.deepEqual(f.profile.addons[0].manifest.resources, addon().manifest.resources);
    f.profile.addons = [];
    await f.sync();
    assert.equal(f.profile.addons.length, 1);
});

test('invalid configuration cannot uninstall working add-ons or partially install a bundle', async () => {
    const bad = addon('bad');
    bad.transportUrl = 'javascript:alert(1)';
    const f = fixture({ addons: [addon('working')], config: { sharedAddons: true, addonDescriptors: [addon(), bad] } });
    await assert.rejects(f.sync(), { message: SETUP_ERROR });
    assert.equal(f.actions.length, 0);
    assert.equal(f.profile.addons[0].manifest.id, 'working');
});

test('an empty managed bundle fails setup without removing working add-ons; native empty config is optional', async () => {
    const config = { sharedAddons: true, addonDescriptors: [] };
    const f = fixture({ addons: [addon('working')], config });
    await assert.rejects(f.sync(true), { message: SETUP_ERROR });
    assert.equal(f.actions.length, 0);
    assert.equal(f.profile.addons.length, 1);
    await fixture({ config, managed: false }).sync();
});

test('null optional resource filters are equivalent to absent filters in restored core profiles', async () => {
    const desired = addon();
    desired.manifest.idPrefixes = null;
    desired.manifest.resources[0].idPrefixes = null;
    desired.manifest.resources[0].types = null;
    const f = fixture({ config: { sharedAddons: true, addonDescriptors: [desired] } });
    await f.sync();
    delete f.profile.addons[0].manifest.idPrefixes;
    delete f.profile.addons[0].manifest.resources[0].idPrefixes;
    delete f.profile.addons[0].manifest.resources[0].types;
    await f.sync();
    assert.equal(f.actions.length, 1);
});

test('core rejection preserves previous working add-ons and does not mark setup complete', async () => {
    const f = fixture({ addons: [addon('working')], rejectInstall: true });
    await assert.rejects(f.sync(), { message: SETUP_ERROR });
    assert.equal(f.profile.addons[0].manifest.id, 'working');
    assert.equal(f.actions.some((a) => a.args.action === 'UninstallAddon'), false);
    assert.equal(f.storage.has('streamio-addon-defaults:guest'), false);
});

test('shared updates install first, then remove obsolete unprotected add-ons', async () => {
    const protectedAddon = { ...addon('protected'), flags: { protected: true } };
    const f = fixture({ addons: [addon('old'), protectedAddon] });
    await f.sync();
    assert.deepEqual(f.actions.map((action) => action.args.action), ['InstallAddon', 'UninstallAddon']);
    assert.deepEqual(f.profile.addons.map((a) => a.manifest.id), ['protected', 'open']);
});

test('a live private transport transition stops before core mutations so reload can migrate protected profile data', async () => {
    const legacy = { ...addon('legacy') , flags: { protected: true } };
    const desired = { ...addon('proxy'), transportUrl: 'http://127.0.0.1:8080/site-addon-resource/' + 'c'.repeat(64) + '/manifest.json', legacyTransportHash: 'a'.repeat(64) };
    const f = fixture({ addons: [legacy, { ...publicCoreAddon(), flags: { protected: true } }],
        config: { sharedAddons: true, privateAddonTransport: true, addonDescriptors: [desired], addonDefaultsRevision: 'private-r1' },
        digest: async (value) => value === legacy.transportUrl ? 'a'.repeat(64) : 'b'.repeat(64),
    });
    await assert.rejects(f.sync(), { message: SETUP_ERROR });
    assert.deepEqual(f.actions, []);
    assert.deepEqual(f.profile.addons.map(item => item.transportUrl), [legacy.transportUrl, publicCoreAddon().transportUrl]);
});

test('pre-init private migration hashes the canonical absolute URL with SHA-256', async () => {
    const legacy = { ...addon('legacy'), flags: { protected: true } };
    const canonical = new URL(legacy.transportUrl, 'http://127.0.0.1:8080').href;
    const legacyTransportHash = createHash('sha256').update(canonical, 'utf8').digest('hex');
    const desired = { ...addon('proxy'), transportUrl: 'http://127.0.0.1:8080/site-addon-resource/' + 'c'.repeat(64) + '/manifest.json', legacyTransportHash };
    const storage = new Map([['profile', JSON.stringify({ auth: null, addons: [legacy] })]]);
    await preparePrivateAddonProfile({ storage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
        origin: 'http://127.0.0.1:8080', isManaged: () => true,
        fetchImpl: async () => ({ ok: true, json: async () => ({ sharedAddons: true, privateAddonTransport: true, addonDescriptors: [desired] }) }),
    });
    assert.deepEqual(JSON.parse(storage.get('profile')).addons, [desired]);
});

test('private transport hash failure preserves existing protected add-ons and does not record completion', async () => {
    const legacy = { ...addon('legacy') , flags: { protected: true } };
    const desired = { ...addon('proxy'), legacyTransportHash: 'a'.repeat(64) };
    const f = fixture({ addons: [legacy], config: { sharedAddons: true, privateAddonTransport: true, addonDescriptors: [desired], addonDefaultsRevision: 'private-r1' },
        digest: async () => { throw Error('digest unavailable'); },
    });
    await assert.rejects(f.sync(), { message: SETUP_ERROR });
    assert.equal(f.actions.some(action => action.args.action === 'UninstallAddon'), false);
    assert.equal(f.profile.addons.some(item => item.transportUrl === legacy.transportUrl), true);
    assert.equal(f.storage.has('streamio-addon-defaults:guest'), false);
});

test('ignored removal is not recorded as a successfully synchronized shared profile', async () => {
    const f = fixture({ addons: [addon('old')], rejectUninstall: true });
    await assert.rejects(f.sync(), { message: SETUP_ERROR });
    assert.equal(f.storage.has('streamio-addon-defaults:guest'), false);
    assert.equal(f.profile.addons.some((a) => a.manifest.id === 'open'), true);
});

test('changed shared revision applies same-version metadata and catalog updates', async () => {
    const desired = addon();
    desired.manifest.description = 'Updated public description';
    desired.flags = { official: true };
    const f = fixture({ addons: [addon()], config: { sharedAddons: true, addonDescriptors: [desired], addonDefaultsRevision: 'r2' } });
    f.storage.set('streamio-addon-defaults:guest', 'r1');
    await f.sync();
    assert.deepEqual(f.profile.addons[0], desired);
    await f.sync();
    assert.equal(f.actions.length, 1);
    desired.manifest.catalogs = [{ type: 'movie', id: 'latest', name: 'Latest open movies' }];
    await f.sync();
    assert.deepEqual(f.profile.addons[0].manifest.catalogs, desired.manifest.catalogs);
});

test('loopback fixtures and object resources remain supported, settings are preserved', async () => {
    const local = { ...addon(), transportUrl: 'http://127.0.0.1:8123/manifest.json' };
    const f = fixture({ config: { directPlayback: true, sharedAddons: true, addonDescriptors: [local] } });
    await f.sync(true);
    assert.deepEqual(f.profile.addons, [local]);
    assert.equal(f.profile.settings.volume, 0.5);
    assert.equal(f.profile.settings.streamingServerUrl, 'http://127.0.0.1:8080/server/');
    assert.equal(f.storage.get('streamio-direct-playback'), '1');
});

test('a cancelled managed setup rejects before add-ons or readiness markers and a retry completes', async () => {
    const f = fixture({ config: { directPlayback: true, sharedAddons: true, addonDescriptors: [addon()], addonDefaultsRevision: 'r2' } });
    const read = f.transport.getState;
    let entered, release;
    const started = new Promise(resolve => { entered = resolve; });
    const held = new Promise(resolve => { release = resolve; });
    let first = true;
    f.transport.getState = async model => {
        const state = await read(model);
        if (first) { first = false; entered(); await held; }
        return state;
    };
    const previous = queueSettingsUpdate(f.transport, null, { volume: 0.8 });
    await started;
    const setup = f.sync(true);
    const rejectedSetup = assert.rejects(setup, { message: SETUP_ERROR });
    const deadline = Date.now() + 1000;
    while (!f.actions.some(action => action.args.action === 'AddServerUrl')) {
        if (Date.now() > deadline) throw Error('Setup did not reach the configured server');
        await new Promise(setImmediate);
    }
    // Let setup enqueue its own settings operation behind the held read.
    await new Promise(setImmediate);
    invalidateSettingsUpdates(f.transport); release();
    assert.equal(await previous, false); await rejectedSetup;
    assert.deepEqual(f.actions.map(action => action.args.action), ['AddServerUrl']);
    assert.equal(f.profile.settings.streamingServerUrl, 'http://localhost:11470/');
    assert.equal(f.storage.has('streamio-direct-playback'), false);
    assert.equal(f.storage.has('streamio-addon-defaults:guest'), false);
    await f.sync(true);
    assert.equal(f.profile.settings.streamingServerUrl, 'http://127.0.0.1:8080/server/');
    assert.deepEqual(f.profile.addons, [addon()]);
    assert.equal(f.storage.get('streamio-direct-playback'), '1');
    assert.equal(f.storage.get('streamio-addon-defaults:guest'), 'r2');
});

test('a failed configured-server update rejects readiness without add-ons or markers', async () => {
    const f = fixture({ config: { directPlayback: true, sharedAddons: true, addonDescriptors: [addon()], addonDefaultsRevision: 'r2' } });
    const dispatch = f.transport.dispatch;
    f.transport.dispatch = action => action.args.action === 'UpdateSettings'
        ? Promise.reject(Error('fixture settings dispatch rejected')) : dispatch(action);
    await assert.rejects(f.sync(true), { message: SETUP_ERROR });
    assert.deepEqual(f.actions.map(action => action.args.action), ['AddServerUrl']);
    assert.equal(f.profile.addons.length, 0);
    assert.equal(f.storage.has('streamio-direct-playback'), false);
    assert.equal(f.storage.has('streamio-addon-defaults:guest'), false);
});

test('authenticated Stremio accounts are untouched and unmanaged native clients tolerate no site endpoint', async () => {
    const f = fixture({ fetchImpl: async () => { throw new Error('should not fetch'); } });
    f.profile.auth = { key: 'synthetic' };
    await f.sync();
    assert.equal(f.actions.length, 0);
    await fixture({ managed: false, fetchImpl: async () => ({ ok: false }) }).sync();
});

test('managed startup rejects per-account or unconfirmed mode without changing a working profile', async () => {
    for (const sharedAddons of [false, undefined, 'true']) {
        const f = fixture({ addons: [addon('working')], config: { sharedAddons, addonDescriptors: [addon()] } });
        await assert.rejects(f.sync(true), { message: SETUP_ERROR });
        assert.equal(f.actions.length, 0);
        assert.equal(f.profile.addons[0].manifest.id, 'working');
        assert.equal(f.storage.get('library'), 'private library');
    }
});

test('private pre-init reconciles removed and rotated protected own aliases without losing account data', async (t) => {
    const origin = 'http://127.0.0.1:8080';
    const privateAddon = (id, handle, hash) => ({ ...addon(id),
        transportUrl: `${origin}/site-addon-resource/${handle.repeat(64)}/manifest.json`,
        legacyTransportHash: hash.repeat(64), flags: { protected: true } });
    const kept = privateAddon('kept', 'a', 'b');
    const obsolete = privateAddon('obsolete', 'c', 'd');
    const rotated = privateAddon('rotated', 'e', 'f');
    for (const [name, desired] of [['removal', [kept]], ['upstream URL rotation', [kept, rotated]]]) {
        await t.test(name, async () => {
            const publicDefault = { ...publicCoreAddon(), flags: { protected: true } };
            const staleKept = { ...kept, privateMetadata: 'obsolete', manifest: { ...kept.manifest, version: '0' } };
            const profile = { auth: null, addons: [staleKept, obsolete, publicDefault],
                settings: { theme: 'dark', volume: 0.7 }, custom: { keep: true } };
            const storage = new Map([['profile', JSON.stringify(profile)], ['library', 'private library'],
                ['library_recent', 'private recent'], ['session-sentinel', 'unchanged']]);
            const options = { storage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
                origin, isManaged: () => true,
                fetchImpl: async () => ({ ok: true, json: async () => ({ sharedAddons: true,
                    privateAddonTransport: true, addonDescriptors: desired }) }) };
            assert.equal((await preparePrivateAddonProfile(options)).migrated, true);
            const migrated = JSON.parse(storage.get('profile'));
            assert.deepEqual(migrated.addons, [kept, publicDefault]);
            assert.deepEqual({ ...migrated, addons: profile.addons }, profile);
            const afterMigration = storage.get('profile');
            assert.equal((await preparePrivateAddonProfile(options)).migrated, false,
                'a second startup accepts the repaired profile');
            assert.equal(storage.get('profile'), afterMigration);
            assert.deepEqual([...storage].filter(([key]) => key !== 'profile'), [
                ['library', 'private library'], ['library_recent', 'private recent'], ['session-sentinel', 'unchanged']]);
            const f = fixture({ addons: migrated.addons, config: { sharedAddons: true,
                privateAddonTransport: true, addonDescriptors: desired } });
            await f.sync();
            assert.deepEqual(f.profile.addons.filter(item => item.transportUrl.includes('/site-addon-resource/')), desired,
                'normal startup installs the current desired bundle after pre-init cleanup');
        });
    }
});

test('private pre-init never removes foreign or malformed own aliases to repair startup', async (t) => {
    const origin = 'http://127.0.0.1:8080';
    const handle = 'a'.repeat(64);
    const desired = { ...addon('desired'), transportUrl: `${origin}/site-addon-resource/${handle}/manifest.json`,
        legacyTransportHash: 'b'.repeat(64) };
    for (const transportUrl of [
        `https://foreign.example.invalid/site-addon-resource/${handle}/manifest.json`,
        `${origin}/site-addon-resource/${handle}/manifest.json?private=1`,
        `${origin}/site-addon-resource/${handle}/manifest.json#fragment`,
        `http://user:password@127.0.0.1:8080/site-addon-resource/${handle}/manifest.json`,
        `${origin}/site-addon-resource/${handle.slice(1)}/manifest.json`,
        `${origin}/site-addon-resource/${handle.toUpperCase()}/manifest.json`,
        `${origin}/site-addon-resource/%61${handle.slice(1)}/manifest.json`,
        `${origin}/site-addon-resource/${handle}/%6danifest.json`,
    ]) {
        await t.test(transportUrl, async () => {
            const profile = { auth: null, addons: [{ ...addon('stale'), transportUrl, flags: { protected: true } }],
                settings: { theme: 'dark' } };
            const storage = new Map([['profile', JSON.stringify(profile)], ['library', 'preserved']]);
            const before = [...storage];
            await assert.rejects(preparePrivateAddonProfile({
                storage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
                origin, isManaged: () => true,
                fetchImpl: async () => ({ ok: true, json: async () => ({ sharedAddons: true,
                    privateAddonTransport: true, addonDescriptors: [desired] }) }),
            }), { message: SETUP_ERROR });
            assert.deepEqual([...storage], before);
        });
    }
});

test('server-mode migration removes only the stale direct marker after authenticated same-origin setup', async () => {
    const desired = addon();
    const config = { sharedAddons: true, addonDescriptors: [desired],
        streamingServerUrl: 'http://127.0.0.1:8080/server/' };
    const requests = [];
    const f = fixture({ addons: [desired], fetchImpl: async (url, options) => {
        requests.push({ url, options });
        return { ok: true, json: async () => config };
    } });
    f.storage.set('streamio-direct-playback', '1');
    f.storage.set('streamio-source-filters:account', '{"maxQuality":2160,"subtitleLanguage":"ar"}');
    f.storage.set('streamio-subtitle-delay', '750');
    f.profile.settings = { ...f.profile.settings, subtitleLanguage: 'ara', surroundSound: true };
    const settings = structuredClone(f.profile.settings);
    const retained = new Map([...f.storage].filter(([key]) => key !== 'streamio-direct-playback'));
    await f.sync(false);
    assert.equal(f.storage.has('streamio-direct-playback'), false);
    assert.deepEqual(f.storage, retained, 'No library, subtitle or source preference may be cleared');
    assert.deepEqual(f.profile.settings, settings, 'The existing selected server and settings remain unchanged');
    assert.deepEqual(f.actions, []);
    assert.equal(requests[0].url, '/site-config.json');
    assert.equal(requests[0].options.credentials, 'same-origin');
    await f.sync(false);
    assert.deepEqual(f.storage, retained, 'The migration is idempotent');
});

test('explicit server mode migrates but direct web and unmanaged profiles retain the source guard', async () => {
    for (const { directPlayback, managed, cleared } of [
        { directPlayback: false, managed: true, cleared: true },
        { directPlayback: true, managed: true, cleared: false },
        { directPlayback: undefined, managed: false, cleared: false },
        { directPlayback: null, managed: true, cleared: false },
        { directPlayback: 'false', managed: true, cleared: false },
        { directPlayback: 0, managed: true, cleared: false },
    ]) {
        const desired = addon();
        const f = fixture({ managed, addons: [desired], config: {
            sharedAddons: true, addonDescriptors: [desired], directPlayback,
            streamingServerUrl: 'http://127.0.0.1:8080/server/',
        } });
        f.storage.set('streamio-direct-playback', '1');
        await f.sync(false);
        assert.equal(f.storage.has('streamio-direct-playback'), !cleared,
            JSON.stringify({ directPlayback, managed }));
    }
});

test('absent, foreign, credentialed or noncanonical server endpoints cannot disable the direct guard', async () => {
    for (const streamingServerUrl of [
        undefined, null, '', '/server/', 'not a URL',
        'http://127.0.0.1:11470/server/', 'http://localhost:8080/server/',
        'https://127.0.0.1:8080/server/', 'https://remote.example.invalid/server/',
        'http://user@127.0.0.1:8080/server/', 'http://user:secret@127.0.0.1:8080/server/',
        'http://127.0.0.1:8080/', 'http://127.0.0.1:8080/server',
        'http://127.0.0.1:8080/server/other', 'http://127.0.0.1:8080/server%2f',
        'http://127.0.0.1:8080/server/?url=https://remote.example.invalid',
        'http://127.0.0.1:8080/server/#other', 'http://127.0.0.1:8080/server/?',
        'http://127.0.0.1:8080/server/#',
    ]) {
        const desired = addon();
        const f = fixture({ addons: [desired], config: {
            sharedAddons: true, addonDescriptors: [desired], streamingServerUrl,
        } });
        f.storage.set('streamio-direct-playback', '1');
        await f.sync(false);
        assert.equal(f.storage.get('streamio-direct-playback'), '1', String(streamingServerUrl));
        assert.deepEqual(f.actions, []);
    }
});

test('failed authentication, invalid config or rejected source setup cannot clear the direct guard', async () => {
    const config = { sharedAddons: true, addonDescriptors: [addon()],
        streamingServerUrl: 'http://127.0.0.1:8080/server/' };
    for (const options of [
        { fetchImpl: async () => ({ ok: false, status: 401, json: async () => config }) },
        { fetchImpl: async () => { throw Error('Unavailable'); } },
        { config: { ...config, sharedAddons: false } },
        { config: { ...config, addonDescriptors: [{ manifest: {} }] } },
        { config, rejectInstall: true },
    ]) {
        const f = fixture(options);
        f.storage.set('streamio-direct-playback', '1');
        await assert.rejects(f.sync(false), { message: SETUP_ERROR });
        assert.equal(f.storage.get('streamio-direct-playback'), '1');
    }
});

test('a signed-in native profile is never migrated by the website server setting', async () => {
    let requested = false;
    const f = fixture({ fetchImpl: async () => { requested = true; throw Error('Must not fetch'); } });
    f.profile.auth = { key: 'native-account' };
    f.storage.set('streamio-direct-playback', '1');
    await f.sync(false);
    assert.equal(requested, false);
    assert.equal(f.storage.get('streamio-direct-playback'), '1');
    assert.deepEqual(f.actions, []);
});

test('the real CoreProvider initializer supplies guarded marker removal to the migration', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const vm = require('node:vm');
    const ts = require('typescript');
    const source = ts.createSourceFile('CoreProvider.tsx', fs.readFileSync(
        path.join(__dirname, '../src/core/CoreProvider.tsx'), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let initializer;
    const visit = (node) => {
        if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'bootstrapGuest') initializer = node.initializer;
        ts.forEachChild(node, visit);
    };
    visit(source);
    assert.ok(initializer, 'The production bootstrap initializer must exist');
    const code = ts.transpileModule('module.exports = ' + initializer.getText(source) + ';', {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    for (const currentAccount of [true, false]) {
        const desired = addon(), removals = [];
        const config = { sharedAddons: true, addonDescriptors: [desired],
            streamingServerUrl: 'http://127.0.0.1:8080/server/' };
        const f = fixture({ addons: [desired], config });
        f.storage.set('streamio-direct-playback', '1');
        const storage = { getItem: (key) => f.storage.get(key) ?? null,
            setItem: (key, value) => f.storage.set(key, value), removeItem: (key) => f.storage.delete(key) };
        const module = { exports: {} };
        vm.runInNewContext(code, {
            module, transport: f.transport, dispatchLocal: f.dispatchLocal,
            createSiteDefaults: (options) => createSiteDefaults({ ...options,
                fetchImpl: async () => ({ ok: true, json: async () => config }) }),
            isWebsiteAccount: () => true,
            accountStorage: { removeItem: (key) => {
                removals.push(key);
                if (currentAccount) storage.removeItem(key);
            } },
            window: { location: { origin: 'http://127.0.0.1:8080' }, localStorage: storage, dispatchEvent: () => {} },
        });
        await module.exports(false);
        assert.deepEqual(removals, ['streamio-direct-playback']);
        assert.equal(f.storage.has('streamio-direct-playback'), !currentAccount,
            'The bootstrap must preserve the existing account-storage write guard');
        assert.equal(f.storage.get('library'), 'private library');
        assert.deepEqual(f.actions, []);
    }
});


test('malformed catalogue capability bundles fail setup before settings or add-on mutations', async t => {
    const cases = {
        'extra is not a list': { extra: 2 },
        'null extra entry': { extra: [null] },
        'array extra entry': { extra: [[]] },
        'missing extra name': { extra: [{}] },
        'nonstring extra name': { extra: [{ name: 2 }] },
        'nonboolean required': { extra: [{ name: 'search', isRequired: 'true' }] },
        'null required': { extra: [{ name: 'search', isRequired: null }] },
        'options are not a list': { extra: [{ name: 'genre', options: 2 }] },
        'option is not a string': { extra: [{ name: 'genre', options: ['Action', null] }] },
        'null options limit': { extra: [{ name: 'search', optionsLimit: null }] },
        'negative options limit': { extra: [{ name: 'search', optionsLimit: -1 }] },
        'fractional options limit': { extra: [{ name: 'search', optionsLimit: 1.5 }] },
        'options limit exceeds core uint32': { extra: [{ name: 'search', optionsLimit: 0x100000000 }] },
        'null legacy supported': { extraSupported: null },
        'legacy supported is not a list': { extraSupported: 2 },
        'legacy supported item is not a string': { extraSupported: ['search', false] },
        'null legacy required': { extraRequired: null },
        'legacy required is not a list': { extraRequired: 'search' },
        'legacy required item is not a string': { extraRequired: ['search', 1] },
    };
    for (const [name, capability] of Object.entries(cases)) await t.test(name, async () => {
        const invalid = addon('invalid-capability');
        invalid.manifest.catalogs = [{ id: 'owned', type: 'movie', ...capability }];
        const config = { sharedAddons: true, addonDescriptors: [addon('valid-first'), invalid],
            addonDefaultsRevision: 'invalid-r1', streamingServerUrl: 'http://127.0.0.1:8080/server/' };
        const savedConfig = JSON.stringify(config);
        const f = fixture({ addons: [addon('working')], config });
        const savedProfile = structuredClone(f.profile), savedStorage = [...f.storage];
        await assert.rejects(f.sync(true), { message: SETUP_ERROR });
        assert.deepEqual(f.actions, [], 'invalid later metadata must not dispatch even earlier settings or installs');
        assert.deepEqual(f.profile, savedProfile);
        assert.deepEqual([...f.storage], savedStorage);
        assert.equal(JSON.stringify(config), savedConfig);
    });
});

const standalone = {
    localStandalone: true, sharedAddons: false, addonDescriptors: [], directPlayback: true, streamingServerUrl: null,
};
const cinemaOrigin = 'http://127.0.0.1:8082';
const cinema = {
    ...standalone, catalogPreset: 'cinema', remoteSourcesEnabled: true,
    addonDescriptors: require('../src/common/cinema.json'),
};
test('cinema installs only the reviewed catalog, enables discovery and skips unrelated SDKs', async () => {
    const { configureRemoteSources, remoteSourcesAllowed } = require('../src/common/remoteSources');
    const { loadDiscovery } = require('../src/routes/Board/discoveryClient');
    const originalWindow = global.window, originalDocument = global.document;
    const scripts = [];
    global.window = { location: { origin: cinemaOrigin } };
    global.document = {
        head: { appendChild(node) { scripts.push(node); } },
        createElement: type => ({ type }), getElementById: () => null,
    };
    try {
        const f = fixture({ origin: cinemaOrigin, config: structuredClone(cinema) });
        f.profile.settings.streamingServerUrl = 'http://127.0.0.1:11470/';
        f.storage.set('streamio-direct-playback', '1');
        await f.sync(true);
        await f.sync();
        assert.equal(remoteSourcesAllowed(), true);
        assert.equal(remoteSourcesAllowed('reading'), false);
        assert.equal(f.profile.settings.streamingServerUrl, cinemaOrigin + '/server/');
        assert.deepEqual(scripts, []);
        assert.deepEqual(f.profile.addons.map(item => item.transportUrl), cinema.addonDescriptors.map(item => item.transportUrl));
        assert.equal(f.actions.filter(action => action.args.action === 'InstallAddon').length, cinema.addonDescriptors.length);
        assert.equal(f.storage.get('streamio-direct-playback'), '1');
        assert.equal(f.storage.get('library'), 'private library');
        const result = await loadDiscovery({ seeds: [['movie', 'tt1']], fetchImpl: async (url, options) => {
            assert.equal(url, 'https://v3-cinemeta.strem.io/meta/movie/tt1.json');
            assert.equal(options.credentials, 'omit');
            return { ok: true, json: async () => ({ meta: { type: 'movie', id: 'tt1', name: 'Test movie',
                poster: 'https://poster.example.invalid/movie.jpg' } }) };
        } });
        assert.equal(result.items[0].poster, 'https://poster.example.invalid/movie.jpg');
        const wrongSite = fixture({ origin: 'http://127.0.0.1:8084', config: cinema });
        await assert.rejects(wrongSite.sync(true), CinemaSetupError);
        assert.deepEqual(wrongSite.actions, []);
        assert.equal(remoteSourcesAllowed(), false);
    } finally {
        configureRemoteSources(standalone, cinemaOrigin);
        if (originalWindow === undefined) delete global.window;
        else global.window = originalWindow;
        if (originalDocument === undefined) delete global.document;
        else global.document = originalDocument;
    }
});

test('cinema rejects altered manifests, extra providers and ambiguous or mixed profiles before dispatch', async () => {
    const { isStandaloneConfig, remoteSourcesAllowed } = require('../src/common/remoteSources');
    const [first, ...others] = cinema.addonDescriptors;
    const changed = patch => [{ ...first, ...patch }, ...others];
    for (const patch of [
        { catalogPreset: undefined }, { catalogPreset: 'custom' }, { catalogPreset: null },
        { remoteSourcesEnabled: false }, { remoteSourcesEnabled: 'true' }, { remoteSourcesEnabled: undefined },
        { localStandalone: false }, { directPlayback: false }, { streamingServerUrl: cinemaOrigin + '/server/' },
        { sharedAddons: true }, { privateAddonTransport: true }, { sharedAddons: true, privateAddonTransport: true },
        { addonDescriptors: null }, { addonDescriptors: [] }, { addonDescriptors: others },
        { addonDescriptors: [...cinema.addonDescriptors].reverse() },
        { addonDescriptors: [...cinema.addonDescriptors, addon('extra')] },
        { addonDescriptors: changed({ transportUrl: first.transportUrl + '?key=unexpected' }) },
        { addonDescriptors: changed({ transportUrl: 'https://provider.invalid/manifest.json' }) },
        { addonDescriptors: changed({ manifest: { ...first.manifest, id: 'other' } }) },
        { addonDescriptors: changed({ flags: { protected: true } }) }, { provider: 'https://provider.invalid' },
    ]) {
        const config = { ...cinema, ...patch };
        assert.equal(isStandaloneConfig(config, cinemaOrigin), false);
        const f = fixture({ origin: cinemaOrigin, config });
        await assert.rejects(f.sync(true), { message: SETUP_ERROR });
        assert.deepEqual(f.actions, []);
        assert.equal(remoteSourcesAllowed(), false);
    }
    for (const origin of ['https://viewer.invalid', 'http://localhost:8082', 'http://127.1:8082',
        'http://127.0.0.1:1023', 'http://127.0.0.1:65536', cinemaOrigin + '/', 'http://user@127.0.0.1:8082']) {
        assert.equal(isStandaloneConfig(cinema, origin), false);
    }
});

test('an active cinema profile revokes discovery when authentication fails or the gateway changes mode', async () => {
    const { configureRemoteSources, remoteSourcesAllowed } = require('../src/common/remoteSources');
    for (const response of [{ ok: false }, { ok: true, json: async () => standalone }]) {
        const f = fixture({ origin: cinemaOrigin, fetchImpl: async () => response });
        configureRemoteSources(cinema, cinemaOrigin);
        assert.equal(remoteSourcesAllowed(), true);
        await assert.rejects(f.sync(), CinemaSetupError);
        assert.equal(remoteSourcesAllowed(), false);
        assert.deepEqual(f.actions, []);
    }
});

test('cinema cannot migrate a signed-in profile or opt into private transport', async () => {
    for (const auth of [{ token: 'synthetic' }, null]) {
        const original = JSON.stringify({ auth, addons: [addon('legacy')] });
        const storage = new Map([['profile', original]]);
        const config = auth ? cinema : { ...cinema, sharedAddons: true, privateAddonTransport: true,
            addonDescriptors: [{ ...addon('proxy'), transportUrl: cinemaOrigin + '/site-addon-resource/' + 'a'.repeat(64)
                + '/manifest.json', legacyTransportHash: 'b'.repeat(64) }] };
        await assert.rejects(preparePrivateAddonProfile({
            origin: cinemaOrigin, isManaged: () => true, digest: async () => 'b'.repeat(64),
            storage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
            fetchImpl: async () => ({ ok: true, json: async () => config }),
        }), { message: SETUP_ERROR });
        assert.equal(storage.get('profile'), original);
    }
});

test('cinema rejects stale guest providers before startup or refresh and preserves the stored profile', async () => {
    const { configureRemoteSources, remoteSourcesAllowed } = require('../src/common/remoteSources');
    const prepare = addons => preparePrivateAddonProfile({
        origin: cinemaOrigin, isManaged: () => true,
        storage: { getItem: () => JSON.stringify({ auth: null, addons, settings: { streamingServerUrl: cinemaOrigin + '/server/' } }),
            setItem: () => assert.fail('unexpected migration') },
        fetchImpl: async () => ({ ok: true, json: async () => cinema }),
    });
    const defaults = [
        ...cinema.addonDescriptors, { transportUrl: 'https://v3-channels.strem.io/manifest.json',
            manifest: { id: 'com.linvo.stremiochannels', name: 'YouTube', version: '1.30.7', types: ['channel'] } },
        { transportUrl: 'https://watchhub.strem.io/manifest.json', manifest: { id: 'org.stremio.watchhub', name: 'WatchHub',
            version: '1.15.0', types: ['movie'], logo: 'https://www.strem.io/images/watchhub-logo.png' } },
        { transportUrl: 'http://127.0.0.1:11470/local-addon/manifest.json', manifest: { id: 'org.stremio.local',
            name: 'Local Files (without catalog support)', version: '1.10.0', types: ['movie'] } },
    ];
    assert.deepEqual(await prepare(defaults), { migrated: false });
    const incompatible = error => /new browser profile/.test(error.message) && !error.message.includes('://');
    for (const transportUrl of ['https://unreviewed.invalid/manifest.json', cinema.addonDescriptors[0].transportUrl + '?custom']) {
        const addons = [...defaults, { ...addon(), transportUrl, flags: { protected: true } }];
        await assert.rejects(prepare(addons), incompatible);
        const f = fixture({ origin: cinemaOrigin, config: cinema, addons: structuredClone(addons) });
        f.profile.settings.streamingServerUrl = cinemaOrigin + '/server/';
        configureRemoteSources(cinema, cinemaOrigin);
        await assert.rejects(f.sync(), incompatible);
        assert.equal(remoteSourcesAllowed(), false);
        assert.deepEqual(f.actions, []);
        assert.deepEqual(f.profile.addons, addons);
    }
});

test('explicit loopback standalone mode opens an empty catalog and preserves a local viewer profile', async () => {
    const existing = addon('existing');
    const f = fixture({ config: standalone, addons: [existing], origin: 'http://127.0.0.1:31860' });
    await f.sync(true);
    assert.deepEqual(f.profile.addons, [existing]);
    assert.equal(f.profile.settings.volume, 0.5);
    assert.equal(f.storage.get('library'), 'private library');
    assert.equal(f.storage.get('streamio-direct-playback'), '1');
    assert.equal(f.profile.settings.streamingServerUrl, 'http://127.0.0.1:31860/server/');
});
test('the empty catalog exception excludes untrusted origins, providers and incomplete settings', async () => {
    for (const origin of ['https://viewer.example', 'http://127.0.0.1.example:8080',
        'http://127.0.0.1:1023', 'http://127.0.0.1:90000', 'http://127.0.0.1:8080/']) {
        const f = fixture({ config: standalone, origin });
        await assert.rejects(f.sync(true), { message: SETUP_ERROR });
        assert.deepEqual(f.actions, []);
    }
    for (const patch of [{ localStandalone: false }, { sharedAddons: undefined }, { privateAddonTransport: true },
        { addonDescriptors: [addon()] }, { addonDescriptors: undefined }, { streamingServerUrl: 'https://invalid.example' },
        { directPlayback: false }]) {
        const f = fixture({ config: { ...standalone, ...patch } });
        await assert.rejects(f.sync(true), { message: SETUP_ERROR });
        assert.deepEqual(f.actions, []);
    }
});

test('local catalogs use bundled covers and skip remote discovery until the authenticated gateway opts in', async () => {
    const { remoteSourcesAllowed } = require('../src/common/remoteSources');
    const { loadDiscovery } = require('../src/routes/Board/discoveryClient');
    const { bookCover } = require('../src/routes/Books/booksCovers');
    const external = { providerId: 'openlibrary', coverId: 42 };
    const bundled = { providerId: 'obp', id: 'obp-0225' };
    for (const setting of [false, undefined, 'true', true, false]) {
        const f = fixture({ config: { ...standalone, remoteSourcesEnabled: setting } });
        await f.sync(true);
        const optedIn = setting === true;
        assert.equal(remoteSourcesAllowed(), optedIn);
        assert.equal(Boolean(bookCover(external)), optedIn);
        assert.equal(bookCover(bundled).src, '/books-assets/covers/obp-0225.jpg');
        let calls = 0;
        await loadDiscovery({ seeds: [['movie', 'tt1']], fetchImpl: async () => { calls++; return { ok: false }; } });
        assert.equal(calls, Number(optedIn));
    }
});

test('remote SDKs require explicit same-origin configuration and never load twice', () => {
    const { configureRemoteSources, remoteSourcesAllowed } = require('../src/common/remoteSources');
    const scripts = [];
    const origin = 'http://127.0.0.1:8080';
    const enabled = { ...standalone, remoteSourcesEnabled: true };
    const originalWindow = global.window, originalDocument = global.document;
    global.window = { location: { origin } };
    global.document = {
        head: { appendChild(node) { scripts.push(node); } },
        createElement: type => ({ type }),
        getElementById: id => scripts.find(script => script.id === id),
    };
    try {
        configureRemoteSources(enabled, 'http://127.0.0.1:8081');
        assert.equal(remoteSourcesAllowed(), false);
        configureRemoteSources(standalone, origin);
        assert.equal(scripts.length, 0);
        configureRemoteSources(enabled, origin);
        configureRemoteSources(enabled, origin);
        assert.equal(remoteSourcesAllowed(), true);
        assert.deepEqual(scripts.map(script => new URL(script.src).hostname), ['www.gstatic.com', 'appleid.cdn-apple.com']);
        assert.ok(scripts.every(script => script.type === 'script' && script.async && script.referrerPolicy === 'no-referrer'));
    } finally {
        configureRemoteSources(standalone, origin);
        if (originalWindow === undefined) delete global.window;
        else global.window = originalWindow;
        if (originalDocument === undefined) delete global.document;
        else global.document = originalDocument;
    }
});
