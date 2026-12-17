const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { createSettingsUpdates, createAccountScopeReader, queueSettingsUpdate } = require('../src/core/settingsUpdates');
const { createSettingsCore, loadSource } = require('./helpers/settingsCoreHarness.cjs');
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const waitFor = async predicate => {
    const deadline = Date.now() + 1000;
    while (!predicate()) {
        if (Date.now() > deadline) throw Error('Settings fixture did not settle');
        await new Promise(resolve => setTimeout(resolve, 1));
    }
};

// All core cases execute production createTransport/addonDispatch/Bridge/worker
// and pinned 0.66.0 WASM. Only browser worker APIs and memory storage are adapted.
test('profile settings ordering against the installed core, with every network request blocked', { timeout: 5000 }, async t => {
    const h = await createSettingsCore(); t.after(h.close);
    let account = 'alice';
    const markers = new Map([['streamio-account', 'alice']]);
    const scope = createAccountScopeReader(() => account, { getItem: key => markers.get(key) ?? null });
    const updates = createSettingsUpdates(scope);
    const update = change => updates.update(h.transport, null, change);

    await t.test('awaited dispatch is visible to fresh getState without React or NewState feedback', async () => {
        await h.reset();
        const listener = h.window.onCoreEvent; h.window.onCoreEvent = () => {};
        try {
            const before = await h.read();
            await h.transport.dispatch({ action: 'Ctx', args: { action: 'UpdateSettings', args: { ...before.settings, hideSpoilers: true } } });
            assert.equal((await h.read()).settings.hideSpoilers, true);
        } finally { h.window.onCoreEvent = listener; }
    });
    await t.test('dispatch acknowledgement does not claim durable profile storage', async () => {
        await h.reset();
        await waitFor(() => JSON.parse(h.storage.getItem('profile') || 'null')?.settings.hideSpoilers === false);
        const original = h.storage.setItem, started = deferred(), release = deferred(), writes = [];
        h.storage.setItem = (key, value) => {
            if (key !== 'profile') return original(key, value);
            started.resolve();
            const write = release.promise.then(() => original(key, value)); writes.push(write); return write;
        };
        try {
            assert.equal(await update({ hideSpoilers: true }), true);
            assert.equal((await h.read()).settings.hideSpoilers, true);
            await started.promise;
            assert.equal(JSON.parse(h.storage.getItem('profile')).settings.hideSpoilers, false);
        } finally { release.resolve(); await Promise.all(writes); h.storage.setItem = original; }
    });
    await t.test('two callers changing distinct preferences before profile feedback preserve both', async () => {
        await h.reset();
        assert.deepEqual(await Promise.all([update({ hideSpoilers: true }), update({ gamepadSupport: true })]), [true, true]);
        const { settings } = await h.read();
        assert.equal(settings.hideSpoilers, true); assert.equal(settings.gamepadSupport, true);
    });
    await t.test('two function toggles use the fresh core value and restore the original preference', async () => {
        await h.reset();
        const toggle = current => ({ hideSpoilers: !current.hideSpoilers });
        assert.deepEqual(await Promise.all([update(toggle), update(toggle)]), [true, true]);
        assert.equal((await h.read()).settings.hideSpoilers, false);
    });
    await t.test('interleaved relative/scalar updates retain every untouched installed-core field and raw date', async () => {
        await h.reset(); const before = (await h.read()).settings;
        const date = new Date('2027-01-02T00:00:00.000Z');
        await Promise.all([
            update({ audioLanguage: 'ara', streamingServerWarningDismissed: date }),
            update(current => ({ interfaceScale: current.interfaceScale + 25 })),
            update({ subtitlesLanguage: 'ara' }),
            update(current => { assert.equal(current.streamingServerWarningDismissed, date.toISOString().replace('.000', '')); return { interfaceScale: current.interfaceScale + 25 }; }),
        ]);
        const after = (await h.read()).settings;
        assert.equal(after.interfaceScale, 150); assert.equal(after.audioLanguage, 'ara'); assert.equal(after.subtitlesLanguage, 'ara');
        for (const key of Object.keys(before)) if (!['interfaceScale', 'audioLanguage', 'subtitlesLanguage', 'streamingServerWarningDismissed'].includes(key)) assert.deepEqual(after[key], before[key], key);
    });
    await t.test('actual WASM rejection rejects its caller and releases the next queued update', async () => {
        await h.reset();
        const bad = update({ subtitlesSize: 'fixture-invalid-number' });
        const next = update({ audioLanguage: 'ara' });
        await assert.rejects(bad, error => { assert.match(JSON.stringify(error), /invalid|number|type|deserialize/i); return true; });
        assert.equal(await next, true);
        const { settings } = await h.read(); assert.equal(settings.audioLanguage, 'ara'); assert.equal(settings.subtitlesSize, 100);
    });
    await t.test('updater exceptions do not poison the queue and fixed patches are captured when enqueued', async () => {
        await h.reset();
        const bad = update(() => { throw Error('fixture updater failed'); });
        const patch = { audioLanguage: 'ara' }, next = update(patch); patch.audioLanguage = 'eng';
        await assert.rejects(bad, /fixture updater failed/); assert.equal(await next, true);
        assert.equal((await h.read()).settings.audioLanguage, 'ara');
        assert.equal(await update(() => null), false);
        await assert.rejects(update(async () => ({ hideSpoilers: true })), /synchronous partial settings/);
    });
    await t.test('a stale rendered owner cannot adopt the current guest profile', async () => {
        await h.reset(); assert.equal(await updates.update(h.transport, 'old-core-owner', { hideSpoilers: true }), false);
        assert.equal((await h.read()).settings.hideSpoilers, false);
    });
    await t.test('account switch cancels queued/read-pending work and permits new-scope work', async () => {
        await h.reset(); const started = deferred(), release = deferred(); let first = true, dispatches = 0;
        const guarded = { getState: async model => {
            const state = await h.transport.getState(model);
            if (first) { first = false; started.resolve(); await release.promise; } return state;
        }, dispatch: action => { dispatches += 1; return h.transport.dispatch(action); } };
        const a = updates.update(guarded, null, { hideSpoilers: true }), b = updates.update(guarded, null, { audioLanguage: 'ara' });
        await started.promise; account = 'bob'; markers.set('streamio-account', 'bob'); updates.invalidate(guarded);
        const c = updates.update(guarded, null, { gamepadSupport: true }); release.resolve();
        assert.deepEqual(await Promise.all([a, b, c]), [false, false, true]); assert.equal(dispatches, 1);
        const { settings } = await h.read(); assert.equal(settings.hideSpoilers, false); assert.equal(settings.audioLanguage, 'eng'); assert.equal(settings.gamepadSupport, true);
        account = 'alice'; markers.set('streamio-account', 'alice');
    });
    await t.test('marker mismatch or unavailable storage cancels without changing account ownership', async () => {
        await h.reset(); markers.set('streamio-account', 'bob'); assert.equal(await update({ hideSpoilers: true }), false); markers.set('streamio-account', 'alice');
        const unavailable = createSettingsUpdates(createAccountScopeReader(() => 'alice', { getItem() { throw Error('fixture storage blocked'); } }));
        assert.equal(await unavailable.update(h.transport, null, { hideSpoilers: true }), false); assert.equal((await h.read()).settings.hideSpoilers, false);
    });
    await t.test('production Logout dispatch invalidates old queued work even when the owner remains guest', async () => {
        await h.reset(); const started = deferred(), release = deferred(), original = h.transport.getState; let first = true;
        h.transport.getState = async model => { const state = await original(model); if (first) { first = false; started.resolve(); await release.promise; } return state; };
        try {
            const pending = queueSettingsUpdate(h.transport, null, { hideSpoilers: true });
            await started.promise; await h.transport.dispatch({ action: 'Ctx', args: { action: 'Logout' } }); release.resolve();
            assert.equal(await pending, false); assert.equal((await h.read()).settings.hideSpoilers, false);
        } finally { release.resolve(); h.transport.getState = original; }
    });
    await t.test('invalidation cannot withdraw a worker message already posted', async () => {
        await h.reset(); const posted = deferred(), release = deferred();
        const inFlight = { getState: model => h.transport.getState(model), dispatch: async action => {
            const acknowledged = h.transport.dispatch(action); posted.resolve(); await acknowledged; await release.promise;
        } };
        const pending = updates.update(inFlight, null, { hideSpoilers: true }); await posted.promise; updates.invalidate(inFlight); release.resolve();
        assert.equal(await pending, true); assert.equal((await h.read()).settings.hideSpoilers, true);
    });
    await t.test('an independent transport queue is not held behind another transport read', async () => {
        await h.reset(); const started = deferred(), release = deferred();
        const held = { getState: async () => { started.resolve(); await release.promise; return { profile: { auth: null, settings: {} } }; }, dispatch: async () => {} };
        const pending = updates.update(held, null, { hideSpoilers: true }); await started.promise;
        assert.equal(await update({ gamepadSupport: true }), true); release.resolve(); assert.equal(await pending, true);
    });
    await t.test('actual zoom commands accumulate steps alongside another profile writer', async () => {
        await h.reset();
        const facade = loadSource('common/useSettingsUpdater.ts', {
            react: React, 'stremio/core/useCore': () => ({ transport: h.transport }),
            'stremio/core/settingsUpdates': require('../src/core/settingsUpdates'),
        }, { window: h.window, CustomEvent: class { constructor(type, args) { this.type = type; this.detail = args.detail; } } }).default;
        const scales = [75, 100, 125, 150, 175, 200];
        const useScale = loadSource('App/useInterfaceScale.ts', {
            react: React, 'stremio/common/useSettingsUpdater': facade,
            'stremio/common/Platform': { usePlatform: () => ({ shell: {} }) }, 'stremio/common/CONSTANTS': { INTERFACE_SCALES: scales },
            'stremio/common/interfaceScale': { normalizeInterfaceScale: value => scales.includes(value) ? value : 100, setInterfaceScale() {} },
        }).default;
        let command; const profile = await h.read();
        function Probe() { command = useScale(profile); return null; } renderToStaticMarkup(React.createElement(Probe));
        await Promise.all([command('increase'), queueSettingsUpdate(h.transport, null, { hideSpoilers: true }), command('increase')]);
        let settings = (await h.read()).settings; assert.equal(settings.interfaceScale, 150); assert.equal(settings.hideSpoilers, true);
        await Promise.all([command('reset'), command('decrease'), command('decrease')]);
        settings = (await h.read()).settings; assert.equal(settings.interfaceScale, 75); assert.equal(settings.hideSpoilers, true);
    });
    assert.ok(h.blocked.length >= 4); assert.ok(h.blocked.every(url => url.startsWith('http://127.0.0.1:11470/')));
    assert.ok(h.errors.every(args => args.join(' ').includes('Offline settings test: network blocked')));
});

test('existing account notifications invalidate the shared updater across a same-owner round trip', { timeout: 1000 }, async () => {
    let account = 'alice'; const markers = new Map([['streamio-account', 'alice']]), listeners = new Map();
    const window = { localStorage: { getItem: key => markers.get(key) ?? null }, addEventListener: (name, fn) => listeners.set(name, fn) };
    const module = { exports: {} }, filename = path.join(__dirname, '../src/core/settingsUpdates.js');
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, window, require(name) {
        assert.equal(name, './accountStorage'); return { getActiveAccountId: () => account };
    } }, { filename });
    const started = deferred(), release = deferred(); let dispatched = false;
    const transport = { getState: async () => { started.resolve(); await release.promise; return { profile: { auth: null, settings: {} } }; }, dispatch: async () => { dispatched = true; } };
    const pending = module.exports.queueSettingsUpdate(transport, null, { hideSpoilers: true });
    await started.promise;
    account = 'bob'; markers.set('streamio-account', 'bob'); listeners.get('streamio:account-updated')();
    account = 'alice'; markers.set('streamio-account', 'alice'); listeners.get('storage')({ key: 'streamio-account' }); release.resolve();
    assert.equal(await pending, false); assert.equal(dispatched, false);
});
