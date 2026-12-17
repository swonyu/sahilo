const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const hookPath = path.join(__dirname, '../src/common/useWorkspaceAccess.ts');
const hookCode = ts.transpileModule(fs.readFileSync(hookPath, 'utf8'), { fileName: hookPath, compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} }).outputText;
const requestCode = fs.readFileSync(path.join(__dirname, '../src/common/workspaceAccessRequest.js'), 'utf8');
const OWNER = { username: 'fixtureowner', atlas: true, accountId: 'owner-fixture', avatar: 'classic-0' };
const VIEWER = { username: 'viewer', atlas: false, accountId: 'viewer-fixture', avatar: 'anime-0' };
const flush = () => new Promise(setImmediate);

function eventTarget() {
    const listeners = new Map();
    return {
        addEventListener(name, listener) {
            if (!listeners.has(name)) listeners.set(name, new Set());
            listeners.get(name).add(listener);
        },
        removeEventListener(name, listener) { listeners.get(name)?.delete(listener); },
        dispatch(name) { [...(listeners.get(name) || [])].forEach((listener) => listener()); },
        listenerCount: () => [...listeners.values()].reduce((sum, entries) => sum + entries.size, 0),
    };
}

function harness(t, initial = OWNER) {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1000000 });
    const window = eventTarget();
    const document = { ...eventTarget(), hidden: false };
    const requests = [];
    let serverAccess = initial;
    let nextResponse;
    const timing = { Date, setTimeout, clearTimeout, setInterval, clearInterval };
    const requestContext = {
        ...timing, AbortController, module: { exports: {} },
        fetch: (url, options) => {
            requests.push({ url, options });
            if (nextResponse) {
                const pending = nextResponse;
                nextResponse = undefined;
                return pending;
            }
            const snapshot = serverAccess;
            return Promise.resolve({ ok: true, json: async () => snapshot });
        },
    };
    vm.runInNewContext(requestCode, requestContext, { filename: 'workspaceAccessRequest.js' });
    function mountHook() {
        const updates = [];
        let value;
        let initialized = false;
        let effect;
        let cleanup;
        let mounted = true;
        const React = {
            useState(initialValue) {
                if (!initialized) {
                    initialized = true;
                    value = typeof initialValue === 'function' ? initialValue() : initialValue;
                }
                return [value, (next) => { updates.push({ next, mounted }); value = next; }];
            },
            useEffect(setup) { if (!effect) effect = setup; },
        };
        const context = {
            ...timing, window, document, exports: {},
            require: (name) => {
                if (name === 'react') return React;
                if (name === './workspaceAccessRequest') return requestContext.module.exports;
                throw Error(`Unexpected import: ${name}`);
            },
        };
        vm.runInNewContext(hookCode, context, { filename: 'useWorkspaceAccess.ts' });
        const render = () => context.exports.default();
        const unmount = () => {
            if (!mounted) return;
            mounted = false;
            cleanup?.();
        };
        render();
        cleanup = effect();
        t.after(unmount);
        return { updates, unmount, access: render };
    }
    return {
        ...mountHook(), window, document, requests, mountHook,
        api: requestContext.module.exports,
        setServerAccess: (next) => { serverAccess = next; },
        deferNextResponse: () => {
            let resolve;
            nextResponse = new Promise((done) => { resolve = done; });
            return (next) => resolve({ ok: true, json: async () => next });
        },
        advance: async (ms) => { t.mock.timers.tick(ms); await flush(); },
    };
}

test('returning to a visible tab replaces cached owner access with the current viewer', async (t) => {
    const app = harness(t);
    await flush();
    assert.equal(app.access().atlas, true);
    app.setServerAccess(VIEWER);
    app.document.hidden = true;
    app.document.dispatch('visibilitychange');
    await flush();
    assert.equal(app.requests.length, 1, 'hiding the tab does not fetch');
    app.document.hidden = false;
    app.document.dispatch('visibilitychange');
    await flush();
    assert.equal(app.requests.length, 2, 'visibility bypasses the still-fresh owner cache');
    assert.equal(app.access().atlas, false);
    assert.equal(app.access().username, VIEWER.username);
    assert.equal(app.access().accountId, VIEWER.accountId);
});

for (const event of ['focus', 'online', 'streamio:avatar-updated']) {
    test(`${event} refreshes account identity instead of reusing cached owner permissions`, async (t) => {
        const app = harness(t);
        await flush();
        app.setServerAccess(VIEWER);
        app.window.dispatch(event);
        await flush();
        assert.equal(app.requests.length, 2);
        assert.equal(app.access().atlas, false);
        assert.equal(app.access().accountId, VIEWER.accountId);
    });
}

test('visible polling respects the cache lifetime and hidden polling sends no requests', async (t) => {
    const app = harness(t);
    await flush();
    app.setServerAccess(VIEWER);
    await app.advance(15000);
    assert.equal(app.requests.length, 1, 'the first poll reuses the 30-second cache');
    assert.equal(app.access().atlas, true);
    await app.advance(15000);
    assert.equal(app.requests.length, 2, 'the next poll refreshes expired access');
    assert.equal(app.access().atlas, false);
    app.document.hidden = true;
    await app.advance(60000);
    assert.equal(app.requests.length, 2, 'hidden tabs do not poll the endpoint');
});

test('cleanup removes listeners and polling, and ignores an in-flight response after unmount', async (t) => {
    const app = harness(t);
    await flush();
    const respond = app.deferNextResponse();
    app.window.dispatch('focus');
    await flush();
    assert.equal(app.requests.length, 2);
    const updatesBeforeUnmount = app.updates.length;
    app.unmount();
    assert.equal(app.window.listenerCount(), 0);
    assert.equal(app.document.listenerCount(), 0);
    respond(VIEWER);
    await flush();
    await app.advance(60000);
    app.window.dispatch('focus');
    app.window.dispatch('online');
    app.document.dispatch('visibilitychange');
    await flush();
    assert.equal(app.requests.length, 2);
    assert.equal(app.updates.length, updatesBeforeUnmount);
    assert.equal(app.updates.some((update) => !update.mounted), false);
});

test('cleanup cancels a scheduled retry after an unavailable access response', async (t) => {
    const app = harness(t, null);
    await flush();
    assert.equal(app.access(), null);
    const updatesBeforeUnmount = app.updates.length;
    app.unmount();
    await app.advance(60000);
    assert.equal(app.requests.length, 1);
    assert.equal(app.updates.length, updatesBeforeUnmount);
});

test('all obsolete request callers receive fresh viewer access even when the old fetch ignores abort', async (t) => {
    const app = harness(t);
    await flush();
    const oldResponse = app.deferNextResponse();
    app.api.clearWorkspaceAccess();
    const oldCaller = app.api.getWorkspaceAccess();
    const secondCaller = app.api.getWorkspaceAccess();
    await flush();
    const freshResponse = app.deferNextResponse();
    app.window.dispatch('focus');
    await flush();
    assert.equal(app.requests.length, 3);
    assert.equal(app.requests[1].options.signal.aborted, true);
    let firstValue;
    let secondValue;
    oldCaller.then((value) => { firstValue = value; });
    secondCaller.then((value) => { secondValue = value; });
    freshResponse(VIEWER);
    await flush();
    assert.equal(firstValue?.accountId, VIEWER.accountId, 'old callers settle without the obsolete transport completing');
    assert.equal(secondValue?.atlas, false);
    assert.equal(app.access().atlas, false);
    const updatesAfterSwitch = app.updates.length;
    oldResponse(OWNER);
    await flush();
    assert.equal(app.api.peekWorkspaceAccess().accountId, VIEWER.accountId);
    assert.equal(app.access().atlas, false);
    assert.equal(app.updates.length, updatesAfterSwitch, 'a late owner response cannot publish another hook update');
});

test('stale request cleanup cannot clear a newer pending request or start a duplicate', async (t) => {
    const app = harness(t);
    await flush();
    const oldResponse = app.deferNextResponse();
    app.api.clearWorkspaceAccess();
    const oldCaller = app.api.getWorkspaceAccess();
    await flush();
    const freshResponse = app.deferNextResponse();
    app.api.clearWorkspaceAccess();
    const freshCaller = app.api.getWorkspaceAccess();
    await flush();
    oldResponse(OWNER);
    await flush();
    const joiningCaller = app.api.getWorkspaceAccess();
    assert.equal(joiningCaller, freshCaller);
    assert.equal(app.requests.length, 3);
    freshResponse(VIEWER);
    const results = await Promise.all([oldCaller, freshCaller, joiningCaller]);
    assert.equal(results.every((value) => value.accountId === VIEWER.accountId && value.atlas === false), true);
});

test('multiple mounted hooks coalesce focus refreshes and all replace owner permissions', async (t) => {
    const app = harness(t);
    await flush();
    const secondHook = app.mountHook();
    const thirdHook = app.mountHook();
    await flush();
    app.setServerAccess(VIEWER);
    app.window.dispatch('focus');
    await flush();
    assert.equal(app.requests.length, 2, 'three focus listeners issue one fresh network request');
    for (const hook of [app, secondHook, thirdHook]) {
        assert.equal(hook.access().atlas, false);
        assert.equal(hook.access().accountId, VIEWER.accountId);
    }
});

test('account storage priming invalidates older requests and immediately resolves their callers', async (t) => {
    const app = harness(t);
    await flush();
    const oldResponse = app.deferNextResponse();
    app.api.clearWorkspaceAccess();
    const oldCaller = app.api.getWorkspaceAccess();
    await flush();
    const primed = app.api.primeWorkspaceAccess(VIEWER);
    let result;
    oldCaller.then((value) => { result = value; });
    await flush();
    assert.equal(result, primed, 'no network completion is required for obsolete waiters');
    assert.equal(app.requests[1].options.signal.aborted, true);
    oldResponse(OWNER);
    await flush();
    assert.equal((await app.api.getWorkspaceAccess()).accountId, VIEWER.accountId);
    assert.equal(app.requests.length, 2, 'priming supplies the authoritative value without another request');
});

for (const change of ['clear', 'prime']) {
    test(`an account ${change} before a primed value is delivered redirects obsolete waiters again`, async (t) => {
        const app = harness(t);
        await flush();
        const oldResponse = app.deferNextResponse();
        app.api.clearWorkspaceAccess();
        const oldCaller = app.api.getWorkspaceAccess();
        await flush();
        app.api.primeWorkspaceAccess(OWNER);
        app.setServerAccess(VIEWER);
        if (change === 'clear') app.api.clearWorkspaceAccess();
        else app.api.primeWorkspaceAccess(VIEWER);
        let result;
        oldCaller.then((value) => { result = value; });
        await flush();
        assert.equal(result?.accountId, VIEWER.accountId);
        assert.equal(result?.atlas, false);
        oldResponse(OWNER);
        await flush();
        assert.equal(app.api.peekWorkspaceAccess().accountId, VIEWER.accountId);
        assert.equal(app.requests.length, change === 'clear' ? 3 : 2);
    });
}

test('an ignored transport abort times out, allows retry, and cannot later overwrite fresh access', async (t) => {
    const app = harness(t);
    await flush();
    const oldResponse = app.deferNextResponse();
    app.api.clearWorkspaceAccess();
    const oldCaller = app.api.getWorkspaceAccess();
    await flush();
    let finished = false;
    oldCaller.then(() => { finished = true; });
    await app.advance(4999);
    assert.equal(finished, false);
    await app.advance(1);
    assert.equal(finished, true);
    assert.equal(await oldCaller, null);
    assert.equal(app.requests[1].options.signal.aborted, true);
    app.setServerAccess(VIEWER);
    assert.equal((await app.api.getWorkspaceAccess()).accountId, VIEWER.accountId);
    oldResponse(OWNER);
    await flush();
    assert.equal(app.api.peekWorkspaceAccess().atlas, false);
});
