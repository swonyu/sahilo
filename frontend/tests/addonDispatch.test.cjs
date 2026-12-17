const test = require('node:test');
const assert = require('node:assert/strict');
const { createAddonDispatch } = require('../src/core/addonDispatch');

const addon = { transportUrl: 'https://example.invalid/manifest.json', manifest: { id: 'sample', version: '1.0.0', types: ['movie'] } };
const command = (operation = 'InstallAddon') => ({ action: 'Ctx', args: { action: operation, args: addon } });
const fixture = ({ managed = true, config = { sharedAddons: true }, status = 200, rejectFetch = false, rejectCore = false, privateAddonTransport = false, refreshPromise = Promise.resolve() } = {}) => {
    const requests = [], local = [], notices = [], order = [];
    let refreshed = 0;
    const dispatch = createAddonDispatch({
        isManaged: () => managed,
        dispatchLocal: async (action, model) => {
            order.push('local'); local.push({ action, model });
            if (rejectCore) throw Error('Core unavailable');
        },
        notify: (message) => notices.push(message),
        onSharedChange: () => { refreshed++; order.push('refresh'); return typeof refreshPromise === 'function' ? refreshPromise() : refreshPromise; },
        fetchImpl: async (url, options) => {
            requests.push({ url, options });
            if (rejectFetch) throw Error('Offline');
            if (url === '/site-config.json') return { ok: true, json: async () => config };
            order.push('server');
            return { ok: status === 200, status, json: async () => ({ message: 'Shared add-ons updated for every account.', ...(privateAddonTransport ? { privateAddonTransport: true, addonDescriptors: [addon] } : {}) }) };
        },
    });
    return { dispatch, requests, local, notices, order, refreshed: () => refreshed };
};

for (const operation of ['InstallAddon', 'UninstallAddon']) {
    test(`${operation} commits globally before updating the local core cache`, async () => {
        const f = fixture();
        await f.dispatch(command(operation), 'ctx');
        assert.deepEqual(f.order, ['server', 'local', 'refresh']);
        assert.deepEqual(JSON.parse(f.requests[1].options.body), { operation: operation === 'InstallAddon' ? 'install' : 'uninstall', addon });
        assert.equal(f.requests[1].options.credentials, 'same-origin');
        assert.equal(f.local[0].model, 'ctx');
        assert.match(f.notices[0], /every account/);
    });
}

for (const config of [{ sharedAddons: false }, {}, { sharedAddons: 'true' }]) {
    test(`managed changes never fall back to local-only mode: ${JSON.stringify(config)}`, async () => {
        const f = fixture({ config });
        await f.dispatch(command());
        assert.equal(f.requests.length, 1);
        assert.equal(f.local.length, 0);
        assert.equal(f.refreshed(), 0);
        assert.match(f.notices[0], /could not be saved/);
    });
}

for (const status of [403, 503]) {
    test(`a rejected server write (${status}) cannot change one account's add-ons`, async () => {
        const f = fixture({ status });
        await f.dispatch(command());
        assert.equal(f.local.length, 0);
        assert.equal(f.refreshed(), 0);
        assert.match(f.notices[0], status === 403 ? /Only the owner/ : /could not be saved/);
    });
}

test('offline shared configuration cannot install anything locally', async () => {
    const f = fixture({ rejectFetch: true });
    await f.dispatch(command());
    assert.equal(f.local.length, 0);
    assert.match(f.notices[0], /could not be saved/);
});

test('a committed server change triggers reconciliation even if the local core fails', async () => {
    const f = fixture({ rejectCore: true });
    await assert.rejects(f.dispatch(command()), /Core unavailable/);
    assert.deepEqual(f.order, ['server', 'local', 'refresh']);
});

test('legacy shared refresh rejection is contained and reported after a successful local update', async () => {
    const f = fixture({ refreshPromise: async () => { throw Error('refresh failed'); } });
    await f.dispatch(command());
    assert.deepEqual(f.order, ['server', 'local', 'refresh']);
    assert.equal(f.local.length, 1);
    assert.match(f.notices.at(-1), /may have been saved/);
});

test('private transport install awaits canonical shared reconciliation and never dispatches submitted credentials to core', async () => {
    let release;
    const refreshPromise = new Promise(resolve => { release = resolve; });
    const f = fixture({ privateAddonTransport: true, config: { sharedAddons: true, privateAddonTransport: true }, refreshPromise });
    const submitted = { ...addon, transportUrl: 'https://provider.invalid/private-key/manifest.json?token=FAKE' };
    const pending = f.dispatch({ action: 'Ctx', args: { action: 'InstallAddon', args: submitted } }, 'ctx');
    await new Promise(setImmediate);
    assert.deepEqual(f.order, ['server', 'refresh']);
    assert.equal(f.local.length, 0);
    release();
    await pending;
    assert.equal(f.local.length, 0);
    assert.match(f.notices[0], /every account/);
});

test('private transport refresh failure reports saved change and does not retry or dispatch raw install', async () => {
    const f = fixture({ privateAddonTransport: true, config: { sharedAddons: true, privateAddonTransport: true }, refreshPromise: async () => { throw Error('sync failed'); } });
    const submitted = { ...addon, transportUrl: 'https://provider.invalid/private-key/manifest.json?token=FAKE' };
    await f.dispatch({ action: 'Ctx', args: { action: 'InstallAddon', args: submitted } }, 'ctx');
    assert.equal(f.requests.filter(request => request.url === '/site-addons').length, 1);
    assert.equal(f.local.length, 0);
    assert.match(f.notices[0], /may have been saved/);
});

test('private transport response without canonical descriptors never reaches local core', async () => {
    const f = fixture({ privateAddonTransport: true, config: { sharedAddons: true, privateAddonTransport: true } });
    f.dispatch = createAddonDispatch({
        isManaged: () => true,
        dispatchLocal: async action => f.local.push(action),
        notify: message => f.notices.push(message),
        onSharedChange: async () => f.order.push('refresh'),
        fetchImpl: async (url) => url === '/site-config.json'
            ? { ok: true, json: async () => ({ sharedAddons: true }) }
            : { ok: true, json: async () => ({ privateAddonTransport: true, message: 'saved' }) },
    });
    await f.dispatch(command());
    assert.equal(f.local.length, 0);
    assert.match(f.notices.at(-1), /may have been saved/);
});

test('private transport mode fails closed when save acknowledgement is from an older gateway', async () => {
    const f = fixture({ config: { sharedAddons: true, privateAddonTransport: true } });
    await f.dispatch(command());
    assert.equal(f.local.length, 0);
    assert.equal(f.refreshed(), 0);
    assert.match(f.notices[0], /may have been saved/);
});

test('private library actions and unmanaged native add-ons retain their existing paths', async () => {
    const library = fixture();
    const action = { action: 'Ctx', args: { action: 'AddToLibrary', args: 'sample' } };
    await library.dispatch(action);
    assert.deepEqual(library.local[0].action, action);
    assert.equal(library.requests.length, 0);
    const native = fixture({ managed: false });
    await native.dispatch(command());
    assert.equal(native.local.length, 1);
    assert.equal(native.requests.length, 0);
});

test('upstream remote promotions and experiments never run for managed website accounts', async () => {
    for (const name of ['Pull', 'NotificationShown', 'ExperimentExposed', 'ExperimentEvent']) {
        const f = fixture();
        await f.dispatch({ action: 'Ctx', args: { action: 'RemoteConfig', args: { action: name } } });
        assert.equal(f.local.length, 0);
        assert.equal(f.requests.length, 0);
    }
    const unmanaged = fixture({ managed: false });
    await unmanaged.dispatch({ action: 'Ctx', args: { action: 'RemoteConfig', args: { action: 'Pull' } } });
    assert.equal(unmanaged.local.length, 1);
});
