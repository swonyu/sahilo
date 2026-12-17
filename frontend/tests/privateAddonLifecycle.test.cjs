const test = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./helpers/settingsCoreHarness.cjs');
const { SETUP_ERROR } = require('../src/core/siteDefaults');

const fixture = (prepare = async () => {}) => {
    const data = new Map([['profile', 'preserved']]);
    const calls = [];
    let scope, terminations = 0, invalidations = 0;
    class Bridge {
        constructor(value) { scope = value; }
        call(path) { calls.push(path[0]); return Promise.resolve({}); }
    }
    const exports = loadSource('core/createTransport.ts', {
        '@stremio/stremio-core-web/bridge': Bridge,
        './accountStorage': {
            accountStorage: { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) },
            prepareAccountStorage: prepare, isWebsiteAccount: () => true,
        },
        './siteDefaults': { SETUP_ERROR, preparePrivateAddonProfile: async () => {} },
        './addonDispatch': { createAddonDispatch: ({ dispatchLocal }) => dispatchLocal },
        './settingsUpdates': { invalidateSettingsUpdates: () => invalidations++ },
    }, { window: {}, location: { origin: 'https://streamio.example.com', hash: '#/' },
        Worker: class { terminate() { terminations++; } } });
    return { core: exports.default(), stop: exports.stopCoreForPrivateMigration, data, calls,
        workerStorage: scope.localStorage, counts: () => ({ terminations, invalidations }) };
};

test('private transition rejects queued worker storage and future core calls without clearing user data', async () => {
    const f = fixture(); await f.core.init({});
    const capturedWrite = f.workerStorage.setItem;
    f.stop(); f.stop();
    assert.deepEqual(f.counts(), { terminations: 1, invalidations: 1 });
    assert.throws(() => capturedWrite('profile', 'old unsafe profile'), { message: SETUP_ERROR });
    assert.throws(() => f.workerStorage.removeItem('profile'), { message: SETUP_ERROR });
    assert.throws(() => f.workerStorage.getItem('profile'), { message: SETUP_ERROR });
    assert.throws(() => f.core.getState('ctx'), { message: SETUP_ERROR });
    assert.throws(() => f.core.dispatch({ action: 'Ctx' }), { message: SETUP_ERROR });
    assert.equal(f.data.get('profile'), 'preserved');
    assert.deepEqual(f.calls, ['init']);
});

test('a transition during asynchronous startup prevents late worker initialization', async () => {
    let release;
    const f = fixture(() => new Promise(resolve => { release = resolve; }));
    const pending = f.core.init({});
    f.stop(); release();
    await assert.rejects(pending, { message: SETUP_ERROR });
    assert.deepEqual(f.calls, []);
    assert.equal(f.data.get('profile'), 'preserved');
});
