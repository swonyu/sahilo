const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const babel = require('@babel/core');
const source = babel.transformSync(fs.readFileSync(path.join(__dirname, '../src/App/RecoveryNotice.js'), 'utf8'), {
    configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')],
}).code;
const flush = () => new Promise(resolve => setImmediate(resolve));
const dismissButton = node => node?.type === 'button' && node.attrs?.['aria-label'] === 'Dismiss recovery email reminder'
    ? node : node?.children?.map(dismissButton).find(Boolean);

// Controlled hook/async harness: executes the actual component and effect cleanup,
// including the render-before-passive-cleanup interval. This is not browser DOM QA.
function harness() {
    const slots = []; const requests = []; const claims = []; const listeners = new Map(); const timers = new Map();
    let cursor = 0; let pending = []; let props; let timerId = 0;
    const events = {
        addEventListener(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn); },
        removeEventListener(name, fn) { listeners.get(name)?.delete(fn); },
    };
    const document = { hidden: false, getElementById: () => null, ...events };
    const react = {
        createElement: (type, attrs, ...children) => ({ type, attrs, children }),
        useState(initial) { const index = cursor++; if (!(index in slots)) slots[index] = initial; return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }]; },
        useRef(initial) { const index = cursor++; if (!(index in slots)) slots[index] = { current: initial }; return slots[index]; },
        useEffect(effect, deps) {
            const index = cursor++;
            if (!slots[index] || deps.some((value, i) => value !== slots[index].deps[i])) pending.push(() => {
                slots[index]?.cleanup?.(); slots[index] = { deps, cleanup: effect() };
            });
        },
    };
    const module = { exports: {} };
    react.useLayoutEffect = react.useEffect;
    const context = {
        module, AbortController, document, window: { ...events, sessionStorage: {} },
        setTimeout(fn) { timers.set(++timerId, fn); return timerId; }, clearTimeout(id) { timers.delete(id); },
        fetch(_url, options) { return new Promise(resolve => requests.push({ options, resolve })); },
        require(name) {
            if (name === 'react') return react;
            if (name === 'react-i18next') return { useTranslation: () => ({ i18n: { language: 'en' } }) };
            if (name === 'stremio/common/workspaceUiCopy') return require('../src/common/workspaceUiCopy');
            if (name === 'prop-types') return { string: { isRequired: true }, bool: { isRequired: true } };
            if (name === './RecoveryNotice.less') return {};
            if (name === './recoveryNoticePolicy') return {
                noticeCopy: value => value?.verified === false ? 'Verify recovery email' : null,
                claimNotice(value) { claims.push(value.noticeKey); return true; },
            };
            throw Error('Unexpected dependency ' + name);
        },
    };
    vm.runInNewContext(source, context);
    const commit = () => { const work = pending; pending = []; for (const effect of work) effect(); };
    const render = (next = props, runEffects = true) => { props = next; cursor = 0; const output = module.exports(props); if (runEffects) commit(); return output; };
    return { requests, claims, document, timers, render, commit, context,
        dispatch(name) { for (const fn of listeners.get(name) || []) fn(); },
        reply(index, accountId, options = {}) { requests[index].resolve({ ok: true, json: async () => ({ accountId, username: accountId, recovery: { noticeKey: accountId, verified: false }, ...options }) }); },
        cleanup() { for (const slot of slots) slot?.cleanup?.(); },
    };
}

test('visible reminder reserves its measured height and releases it on playback or dismissal', async () => {
    const h = harness(), values = new Map();
    const app = { style: {
        getPropertyValue: key => values.get(key) || '', getPropertyPriority: () => '',
        setProperty: (key, value) => values.set(key, value), removeProperty: key => values.delete(key),
    } };
    let resize, disconnected = 0;
    h.context.ResizeObserver = class {
        constructor(callback) { resize = callback; }
        observe() {} disconnect() { disconnected++; }
    };
    h.document.getElementById = id => id === 'app' ? app : null;
    try {
        h.render({ accountId: 'a', inPlayer: false }); h.reply(0, 'a'); await flush();
        const panel = h.render(undefined, false), box = { offsetHeight: 160 };
        panel.attrs.ref.current = box; h.commit();
        assert.equal(values.get('--recovery-notice-height'), '160px');
        box.offsetHeight = 220; resize();
        assert.equal(values.get('--recovery-notice-height'), '220px');
        h.render({ accountId: 'a', inPlayer: true });
        assert.equal(values.has('--recovery-notice-height'), false);
        resize(); assert.equal(values.has('--recovery-notice-height'), false);
        assert.equal(disconnected, 1);
        h.render({ accountId: 'a', inPlayer: false }); h.reply(1, 'a'); await flush();
        const reopened = h.render(undefined, false); reopened.attrs.ref.current = box; h.commit();
        dismissButton(reopened).attrs.onClick(); h.render();
        assert.equal(values.has('--recovery-notice-height'), false);
        assert.equal(disconnected, 2);
    } finally { h.cleanup(); }
});

test('account switch clears synchronously and late old-account response cannot consume reminder', async () => {
    const h = harness();
    h.render({ accountId: 'a', inPlayer: false });
    assert.equal(h.render({ accountId: 'b', inPlayer: false }, false), null);
    h.reply(0, 'a'); await flush();
    assert.equal(h.claims.length, 0);
    h.commit();
    assert.equal(h.requests[0].options.signal.aborted, true);
    h.reply(1, 'b'); await flush();
    assert.equal(h.render().type, 'section');
    assert.deepEqual(h.claims, ['b']);
    assert.equal(h.render({ accountId: '', inPlayer: false }, false), null);
    h.commit(); h.cleanup();
});

test('playback entry suppresses rendering and deferred response without consuming claim', async () => {
    const h = harness();
    h.render({ accountId: 'a', inPlayer: true });
    assert.equal(h.requests.length, 0);
    h.render({ accountId: 'a', inPlayer: false });
    assert.equal(h.render({ accountId: 'a', inPlayer: true }, false), null);
    h.reply(0, 'a'); await flush();
    assert.equal(h.claims.length, 0);
    h.commit();
    h.render({ accountId: 'a', inPlayer: false });
    h.reply(1, 'a'); await flush();
    assert.equal(h.render().type, 'section');
    h.cleanup();
});

test('cookie/account mismatch and aborted superseded fetch cannot publish or claim', async () => {
    const h = harness();
    h.render({ accountId: 'a', inPlayer: false });
    h.reply(0, 'b'); await flush();
    assert.equal(h.render(), null); assert.equal(h.claims.length, 0);
    h.dispatch('focus'); h.dispatch('focus');
    assert.equal(h.requests[1].options.signal.aborted, true);
    h.reply(1, 'a'); await flush();
    assert.equal(h.claims.length, 0);
    h.reply(2, 'a'); await flush();
    assert.equal(h.render().type, 'section');
    h.dispatch('pagehide');
    assert.equal(h.render(), null);
    assert.equal(h.requests[2].options.signal.aborted, true);
    h.cleanup();
});

test('timeout and background tab never consume reminder; dismiss remains dismissed on refresh', async () => {
    const h = harness();
    h.document.hidden = true;
    h.render({ accountId: 'a', inPlayer: false });
    assert.equal(h.requests.length, 0);
    h.document.hidden = false; h.dispatch('visibilitychange');
    for (const fn of Array.from(h.timers.values())) fn();
    h.reply(0, 'a'); await flush();
    assert.equal(h.claims.length, 0);
    h.dispatch('focus'); h.reply(1, 'a'); await flush();
    const panel = h.render();
    dismissButton(panel).attrs.onClick();
    assert.equal(h.render(), null);
    h.dispatch('focus'); h.reply(2, 'a'); await flush();
    assert.equal(h.render(), null);
    assert.deepEqual(h.claims, ['a']);
    h.cleanup();
});
