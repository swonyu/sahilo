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
    const listeners = {};
    const location = { origin, hash: '#/', reload() { events.push('reload'); } };
    const window = { localStorage, location, dispatchEvent: event => events.push(event.type), addEventListener(name, fn) { listeners[name] = fn; } };
    const fetch = async (url, options) => {
        const method = options.method ?? 'GET';
        requests.push(method + ' ' + url);
        const override = await onRead?.(url, data, options);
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
    return { init: () => transport.init({}), account, requests, calls, events, data, changes, listeners };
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

const episode = { _id: 'tt202:1:2', type: 'series', _mtime: '2026-01-01T00:00:00Z', removed: false };
const removal = { ...episode, removed: true };
const later = { ...episode, _mtime: '2026-01-01T00:00:01Z' };
const library = item => ({ items: { [item._id]: item } });
function sync(local, remote, { restore, write } = {}) {
    const sent = [];
    const profile = JSON.stringify({ ...saved, settings: { ...saved.settings, subtitlesLanguage: 'ara' } });
    const f = boot({ profile, async onRead(url, data, options) {
        if (url === '/workspace-access.json') {
            data.set('library', JSON.stringify(library(local)));
            for (const [key, value] of restore || []) data.set(key, value);
        }
        if (url !== '/account/library') return;
        if (options.method === 'POST') {
            if (write) await write();
            sent.push(...JSON.parse(options.body).items);
        }
        return Response.json({ accountId: 'test', ...library(remote) });
    } });
    return { ...f, sent, profile };
}

test('a saved TV removal beats a tied local replay on first open', async () => {
    const f = sync(episode, removal);
    await f.init();
    assert.deepEqual(JSON.parse(f.data.get('library_recent')).items[episode._id], removal);
    assert.deepEqual(f.sent, []);
    assert.equal(f.data.get('profile'), f.profile);
});

test('a tied local removal syncs once, but a newer episode save can restore the title', async () => {
    for (const local of [removal, later]) {
        const f = sync(local, local.removed ? episode : removal);
        await f.init();
        assert.deepEqual(f.sent, [local]);
        assert.equal(f.data.get('profile'), f.profile);
    }
});

test('a repeated episode write cannot displace a queued removal before the flush', async () => {
    const f = sync(episode, episode);
    await f.init();
    for (const item of [removal, episode]) {
        f.account.accountStorage.setItem('library_recent', JSON.stringify(library(item)));
    }
    await f.account.flushAccountLibrary();
    assert.deepEqual(f.sent, [removal]);
    assert.deepEqual(JSON.parse(f.data.get('library_recent')).items[episode._id], removal);
    f.account.accountStorage.setItem('library_recent', JSON.stringify(library(later)));
    await f.account.flushAccountLibrary();
    assert.deepEqual(f.sent, [removal, later]);
});

const parts = ['library', 'library_recent'];
const readEpisode = (f, key) => JSON.parse(f.data.get(key)).items[episode._id];
const storeEpisode = (f, key, item) => f.account.accountStorage.setItem(key, JSON.stringify(library(item)));

test('moving between library partitions cannot revive a removal or undo a newer save', async () => {
    for (const [source, target] of [parts, [...parts].reverse()]) {
        for (const [winner, replay] of [[removal, episode], [later, removal]]) {
            const f = sync(winner, winner);
            await f.init();
            f.data.set(source, JSON.stringify(library(winner)));
            f.data.set(target, JSON.stringify({ items: {} }));
            storeEpisode(f, target, replay);
            await f.account.flushAccountLibrary();
            assert.deepEqual(readEpisode(f, target), winner);
            assert.deepEqual(f.sent, []);
            const next = sync(episode, winner, { restore: f.data });
            await next.init();
            assert.deepEqual(readEpisode(next, 'library_recent'), winner);
            assert.equal(readEpisode(next, 'library'), undefined);
            assert.deepEqual(next.sent, []);
        }
    }
});

test('a delayed removal cannot undo a newer save before or after sync', async () => {
    const f = sync(episode, episode);
    await f.init();
    storeEpisode(f, 'library_recent', later);
    storeEpisode(f, 'library_recent', removal);
    await f.account.flushAccountLibrary();
    assert.deepEqual(readEpisode(f, 'library_recent'), later);
    storeEpisode(f, 'library_recent', removal);
    await f.account.flushAccountLibrary();
    assert.deepEqual(f.sent, [later]);
    assert.deepEqual(readEpisode(f, 'library_recent'), later);
});

test('offline save survives a delayed removal in the other partition and reconnect', { timeout: 5000 }, async () => {
    let offline = true;
    const resumed = Promise.withResolvers();
    const f = sync(episode, episode, { write() {
        if (offline) throw Error('Offline');
        resumed.resolve();
    } });
    await f.init();
    storeEpisode(f, 'library_recent', later);
    await assert.rejects(f.account.flushAccountLibrary(), /Offline/);
    storeEpisode(f, 'library', removal);
    offline = false;
    f.listeners.online();
    await resumed.promise;
    await f.account.flushAccountLibrary();
    assert.deepEqual(f.sent, [later]);
    assert.deepEqual(readEpisode(f, 'library'), later);
    const next = sync(episode, later, { restore: f.data });
    await next.init();
    assert.deepEqual(readEpisode(next, 'library_recent'), later);
    assert.deepEqual(next.sent, []);
});

test('a different account cannot inherit local records or flush old pending items', async () => {
    const f = sync(episode, episode);
    await f.init();
    storeEpisode(f, 'library_recent', removal);
    f.data.set('streamio-account', 'other');
    f.listeners.storage({ key: 'streamio-account' });
    assert.ok(f.events.includes('reload'));
    storeEpisode(f, 'library', later);
    await assert.rejects(f.account.flushAccountLibrary(), /account changed/i);
    assert.deepEqual(f.sent, []);
    const next = sync(episode, episode, { restore: f.data });
    await next.init();
    assert.deepEqual(readEpisode(next, 'library_recent'), episode);
    assert.deepEqual(next.sent, []);
});

test('on first open conflicting partitions keep the removal or the newer save and sync only that state', async () => {
    for (const [source, target] of [parts, [...parts].reverse()]) {
        for (const [winner, replay] of [[removal, episode], [later, removal]]) {
            const restore = new Map([[source, JSON.stringify(library(winner))], [target, JSON.stringify(library(replay))]]);
            const f = sync(episode, episode, { restore });
            await f.init();
            assert.deepEqual(readEpisode(f, 'library_recent'), winner);
            assert.equal(readEpisode(f, 'library'), undefined);
            assert.deepEqual(f.sent, [winner]);
        }
    }
});

test('reconnect prefers a later same-account write from another tab over a queued removal', async () => {
    let offline = true;
    const f = sync(episode, episode, { write() { if (offline) throw Error('Offline'); } });
    await f.init();
    storeEpisode(f, 'library_recent', removal);
    await assert.rejects(f.account.flushAccountLibrary(), /Offline/);
    // Directly change shared storage without calling this tab's accountStorage.
    f.data.set('library', JSON.stringify(library(later)));
    offline = false;
    await f.account.flushAccountLibrary();
    assert.deepEqual(f.sent, [later]);
});

test('switching accounts during a library read leaves the new owner untouched', async () => {
    const f = boot({ onRead(url, data) {
        if (url === '/account/library') data.set('streamio-account', 'other');
    } });
    await blocked(f);
    assert.equal(f.data.get('streamio-account'), 'other');
});
