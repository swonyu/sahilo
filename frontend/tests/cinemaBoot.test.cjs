// Run the website storage and transport initialization together. Only the
// bridge, HTTP replies and browser environment are synthetic.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./helpers/settingsCoreHarness.cjs');
const siteDefaults = require('../src/core/siteDefaults');
const { CinemaSetupError } = siteDefaults;
const origin = 'http://127.0.0.1:8082';
const config = {
    catalogPreset: 'cinema', localStandalone: true, remoteSourcesEnabled: true,
    directPlayback: true, sharedAddons: false, streamingServerUrl: null,
    addonDescriptors: require('../src/common/cinema.json'),
};
const saved = {
    auth: null, addons: config.addonDescriptors,
    settings: { streamingServerUrl: origin + '/server/' },
};

function boot({ profile = JSON.stringify(saved), cinema = true, onRead, history, failInit } = {}) {
    const library = JSON.stringify({ items: { tt1: { _id: 'tt1', _mtime: '2026-01-01T00:00:00Z' } } });
    const data = new Map([['library', library], ['streamio-direct-playback', '1']]);
    if (profile !== null) data.set('profile', profile);
    if (history) data.set('streaming_server_urls', JSON.stringify(history));
    const changes = [], calls = [], events = [], requests = [];
    const localStorage = {
        getItem: key => data.get(key) ?? null,
        setItem(key, value) { changes.push(key); data.set(key, value); },
        removeItem(key) { changes.push(key); data.delete(key); },
    };
    const location = { origin, hash: '#/' };
    const window = { localStorage, location, dispatchEvent: event => events.push(event.type), addEventListener() {} };
    const fetch = async (url, options) => {
        const method = options.method ?? 'GET';
        requests.push(method + ' ' + url);
        const override = await onRead?.(url, data);
        if (override) return override;
        if (url === '/workspace-access.json') return Response.json({
            username: 'viewer', accountId: 'test', ...(cinema ? { catalogPreset: 'cinema' } : {}),
        });
        if (url === '/site-config.json') return Response.json(cinema ? config : { sharedAddons: false });
        if (url === '/account/library') return Response.json({ accountId: 'test', items: {} });
        throw Error('Unexpected request');
    };
    const account = loadSource('core/accountStorage.js', {
        '../common/workspaceAccessRequest': { primeWorkspaceAccess() {} },
        '../common/remoteSources': require('../src/common/remoteSources'),
        './cinemaProfile': require('../src/core/cinemaProfile'),
    }, { AbortController, Event, fetch, location, window, localStorage, document: { addEventListener() {} } });
    const transport = loadSource('core/createTransport.ts', {
        '@stremio/stremio-core-web/bridge': class {
            call([name]) {
                calls.push(name);
                if (failInit) throw Error('Untrusted core error at https://private.invalid');
                return Promise.resolve();
            }
        },
        './accountStorage': account,
        './addonDispatch': require('../src/core/addonDispatch'),
        './settingsUpdates': require('../src/core/settingsUpdates'),
        './siteDefaults': { ...siteDefaults, preparePrivateAddonProfile: args =>
            siteDefaults.preparePrivateAddonProfile({ ...args, fetchImpl: fetch }) },
    }, { window, location, Worker: class {} }).default();
    return { init: () => transport.init({}), requests, calls, events, data, changes };
}

const blocked = async f => {
    await assert.rejects(f.init(), error => error instanceof CinemaSetupError && !error.message.includes('://'));
    assert.deepEqual(f.changes, []);
    assert.deepEqual(f.events, []);
    assert.deepEqual(f.calls, []);
    assert.equal(f.requests.some(route => route.startsWith('POST')), false);
};

test('cinema blocks a conflicting saved profile before library access, notifications or worker initialization', async () => {
    const addon = saved.addons[0];
    const untrusted = 'https://private.invalid';
    for (const value of [
        '{broken', 'null', { ...saved, auth: { token: 'synthetic' } },
        { ...saved, addons: [null] }, { ...saved, addons: [{ transportUrl: addon.transportUrl }] },
        { ...saved, addons: [{ ...addon, transportUrl: untrusted }] },
        { ...saved, addons: [{ ...addon, manifest: { ...addon.manifest, name: 'Changed' } }] },
        { ...saved, addons: [{ ...addon, manifest: { ...addon.manifest, types: [false] } }] },
        { ...saved, addons: [{ ...addon, manifest: { ...addon.manifest, resources: [null] } }] },
        { ...saved, addons: [{ ...addon, manifest: { ...addon.manifest, catalogs: [{}] } }] },
        { ...saved, addons: [{ ...addon, manifest: { ...addon.manifest, logo: untrusted } }] },
        { ...saved, addons: [{ ...addon, manifest: { ...addon.manifest, background: untrusted } }] },
        { ...saved, addons: [{ ...addon, manifest: { ...addon.manifest, extra: { url: untrusted } } }] },
        { ...saved, settings: { streamingServerUrl: untrusted } },
        { ...saved, settings: { ...saved.settings, boardSpotlight: { catalogs: [{ base: untrusted }] } } },
    ]) {
        const profile = typeof value === 'string' ? value : JSON.stringify(value);
        const f = boot({ profile });
        await blocked(f);
        assert.deepEqual(f.requests, ['GET /workspace-access.json']);
        assert.equal(f.data.get('profile'), profile);
    }
    await blocked(boot({ history: { uid: null, items: { [untrusted]: '2026-01-01' } } }));
});

test('profile changes during setup and library reads leave the later profile untouched', async () => {
    const replacement = JSON.stringify({ ...saved, auth: { token: 'synthetic' } });
    for (const route of ['/site-config.json', '/account/library']) {
        const f = boot({ onRead(url, data) { if (url === route) data.set('profile', replacement); } });
        await blocked(f);
        assert.equal(f.data.get('profile'), replacement);
    }
});

test('cinema reports a safe retry error on a failed setup response or bridge initialization', async () => {
    for (const failure of [() => { throw Error('https://private.invalid'); },
        () => new Response('https://private.invalid'), () => new Response('', { status: 401 })]) {
        await blocked(boot({ onRead(url) { if (url === '/site-config.json') return failure(); } }));
    }
    await assert.rejects(boot({ failInit: true }).init(), error =>
        error instanceof CinemaSetupError && !error.message.includes('://'));
});

test('fresh and reviewed cinema profiles boot and ordinary account initialization keeps its native sign-out behavior', async () => {
    for (const profile of [null, JSON.stringify(saved)]) {
        const f = boot({ profile });
        await f.init();
        assert.deepEqual(f.calls, ['init']);
        assert.deepEqual(f.requests, ['GET /workspace-access.json', 'GET /site-config.json',
            'GET /account/library', 'POST /account/library']);
        assert.equal(f.data.get('profile') ?? null, profile);
    }
    const normal = boot({ cinema: false, profile: JSON.stringify({ ...saved, auth: { token: 'synthetic' } }) });
    await normal.init();
    assert.equal(JSON.parse(normal.data.get('profile')).auth, null);
    assert.equal(normal.requests[1], 'GET /account/library');
    assert.deepEqual(normal.calls, ['init']);
});
