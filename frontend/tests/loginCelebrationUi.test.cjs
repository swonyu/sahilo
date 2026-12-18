const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const client = require('../src/App/LoginCelebration/celebrationClient');
const tick = () => new Promise(setImmediate);
const owner = 'a'.repeat(64), eventId = '01234567-89ab-4cde-8fab-0123456789ab';
const nodes = tree => !tree || typeof tree !== 'object' ? [] : [tree, ...React.Children.toArray(tree.props?.children).flatMap(nodes)];
const surface = () => {
    const listeners = new Map();
    return { listeners, addEventListener(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn); },
        removeEventListener(name, fn) { listeners.get(name)?.delete(fn); },
        emit(name, event = {}) { for (const fn of Array.from(listeners.get(name) || [])) fn(event); },
        count() { return [...listeners.values()].reduce((sum, entries) => sum + entries.size, 0); } };
};
function harness(settings = false, options = {}) {
    let accountId = owner, marker = owner, path = '/', search = options.search ?? '?loginCelebration=' + eventId, blocked = false, media = [], dialogs = [];
    let cursor = 0, effects = [], tree, mounted = true, lateWrites = 0, draws = 0, drawingStops = 0;
    const slots = [], cleanups = new Map(), requests = [], timers = new Map(), intervals = new Map(), events = [];
    let timerId = 0;
    const setTimer = fn => { const id = ++timerId; timers.set(id, fn); return id; }, clearTimer = id => timers.delete(id);
    const react = { ...React,
        useRef(value) { const index = cursor++; return slots[index] ||= { current: value }; },
        useState(value) { const index = cursor++; if (!(index in slots)) slots[index] = value;
            return [slots[index], next => { if (!mounted) lateWrites++; slots[index] = typeof next === 'function' ? next(slots[index]) : next; }]; },
        useEffect(fn, deps) { const index = cursor++;
            if (!slots[index] || deps.some((value, i) => !Object.is(value, slots[index][i]))) {
                slots[index] = deps; effects.push(() => { cleanups.get(index)?.(); cleanups.set(index, fn()); });
            }
        },
    };
    const window = { ...surface(), matchMedia: () => motion, dispatchEvent(event) { events.push(event.type); this.emit(event.type, event); } };
    const document = { ...surface(), visibilityState: 'visible', fullscreenElement: null,
        querySelectorAll: selector => selector === 'video, audio' ? media : dialogs };
    const motion = { ...surface(), matches: options.reducedMotion || false };
    const fetchImpl = (url, options) => new Promise((resolve, reject) => requests.push({ url, options, resolve, reject }));
    const mod = { exports: {} }, filename = require.resolve(settings ? '../src/routes/Settings/LoginCelebration/LoginCelebration.tsx' : '../src/App/LoginCelebration/LoginCelebration.js');
    const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename, compilerOptions: {
        allowJs: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true,
    } }).outputText;
    vm.runInNewContext(source, { module: mod, exports: mod.exports, AbortController, Event, window, document,
        localStorage: { getItem: () => marker }, performance: { getEntriesByType: () => [{ type: 'navigate' }] },
        navigator: { locks: { request: async (_, __, fn) => fn({}) } }, setTimeout: setTimer, clearTimeout: clearTimer,
        setInterval: fn => { const id = ++timerId; intervals.set(id, fn); return id; }, clearInterval: id => intervals.delete(id),
        require(name) {
            if (name === 'react') return react;
            if (name === 'prop-types') return require(name);
            if (name === 'react-router') return { useLocation: () => ({ pathname: path, search }) };
            if (name === 'stremio/common/useWorkspaceAccess') return { default: () => accountId ? { accountId } : null };
            if (name === './styles.less') return new Proxy({}, { get: (_, key) => key });
            if (name === './hearts') return { animateHearts() { draws++; return () => drawingStops++; } };
            if (name === './celebrationClient') return { readEntryMarker: client.readEntryMarker, startCelebration: options => client.startCelebration({ ...options, fetchImpl, setTimer, clearTimer }) };
            if (name === 'stremio/App/LoginCelebration/celebrationClient') return { celebrationRequest: (id, options) => client.celebrationRequest(id, { ...options, fetchImpl }) };
            if (name === 'stremio/components') return { Toggle: 'toggle' };
            if (name === '../components') return { Group: 'group', Row: 'row', RowButton: 'button' };
            throw Error(name);
        },
    }, { filename });
    const render = () => {
        cursor = 0; effects = [];
        tree = (settings ? mod.exports.default : mod.exports)({ accountId, blocked, isCasting: () => false });
        for (const node of nodes(tree)) if (node.type === 'canvas') node.ref.current = {};
        effects.forEach(fn => fn()); return tree;
    };
    render();
    return { requests, window, document, motion, timers, intervals, events, render, nodes: () => nodes(render()),
        async flush() { await tick(); return render(); },
        respond(index, data, ok = true) { requests[index].resolve({ ok, json: async () => data }); },
        account(value) { accountId = value; marker = value; return render(); },
        clearStorage() { marker = null; window.emit('storage'); },
        navigate(value) { path = value; return render(); },
        block() { blocked = true; return render(); },
        play() { media = [{ paused: false, ended: false }]; document.emit('play'); },
        dialog() { dialogs = [{ getClientRects: () => [{}] }]; intervals.forEach(fn => fn()); },
        unmount() { cleanups.forEach(fn => fn?.()); mounted = false; },
        get lateWrites() { return lateWrites; }, get draws() { return draws; }, get drawingStops() { return drawingStops; },
    };
}

test('actual controller renders one bounded canvas and clears it with Skip without taking focus', async () => {
    const h = harness(); await h.flush(); h.respond(0, { accountId: owner, eventId }); await h.flush();
    assert.equal(h.nodes().filter(node => node.type === 'canvas').length, 1); assert.equal(h.draws, 1);
    assert.equal(JSON.parse(h.requests[0].options.body).entryId, eventId);
    assert.equal(h.nodes().some(node => node.props.autoFocus || node.props['aria-modal']), false);
    h.render(); h.render(); assert.equal(h.requests.length, 1, 'workspace rerenders do not replay entry');
    h.nodes().find(node => node.type === 'button').props.onClick(); await h.flush();
    assert.equal(h.render(), null); assert.equal(h.drawingStops, 1);
    assert.equal(h.window.count() + h.document.count() + h.motion.count(), 0);
    assert.equal(h.timers.size + h.intervals.size, 0); h.unmount();
});

test('actual controller leaves an unmarked or ambiguously marked tab inert', async () => {
    for (const search of ['', '?loginCelebration=invalid', '?loginCelebration=' + eventId + '&loginCelebration=' + eventId]) {
        const h = harness(false, { search }); await h.flush();
        assert.equal(h.requests.length, 0); assert.equal(h.render(), null);
        assert.equal(h.window.count() + h.document.count(), 0); assert.equal(h.timers.size + h.intervals.size, 0); h.unmount();
    }
});

test('actual reduced-motion controller uses static hearts and cancels on keyboard, navigation, logout/account signals, media and dialogs', async () => {
    for (const cancel of [h => h.document.emit('keydown', { key: 'Escape' }), h => h.navigate('/library'),
        h => h.clearStorage(), h => h.account('b'.repeat(64)), h => h.play(), h => h.dialog(), h => h.block(),
        h => { h.document.visibilityState = 'hidden'; h.document.emit('visibilitychange'); }]) {
        const h = harness(false, { reducedMotion: true }); await h.flush();
        h.respond(0, { accountId: owner, eventId }); await h.flush();
        assert.equal(h.nodes().some(node => node.type === 'canvas'), false);
        assert.ok(h.nodes().some(node => node.type === 'span' && node.props.children === '♥ ♥ ♥'));
        cancel(h); await h.flush(); assert.equal(h.render(), null); h.unmount(); await tick();
        assert.equal(h.window.count() + h.document.count() + h.motion.count(), 0);
        assert.equal(h.timers.size + h.intervals.size, 0);
    }
});

test('actual controller cannot publish a late claim after unmount', async () => {
    const h = harness(); await h.flush(); h.unmount();
    assert.equal(h.requests[0].options.signal.aborted, true);
    h.respond(0, { accountId: owner, eventId }); await tick();
    assert.equal(h.lateWrites, 0); assert.equal(h.window.count() + h.document.count(), 0);
});

test('actual Settings hides ineligible controls and saves an eligible preference only after confirmation', async () => {
    const ordinary = harness(true); ordinary.respond(0, { accountId: owner, eligible: false, enabled: false }); await ordinary.flush();
    assert.equal(ordinary.render(), null); ordinary.unmount();
    const h = harness(true); h.respond(0, { accountId: owner, eligible: true, enabled: true }); await h.flush();
    const control = () => h.nodes().find(node => node.type === 'toggle');
    assert.equal(control().props.checked, true);
    const saving = control().props.onClick(); control().props.onClick();
    assert.equal(h.requests.length, 2); assert.equal(control().props.checked, true);
    assert.equal(h.requests[1].options.headers['X-Streamio-Account'], owner);
    assert.deepEqual(JSON.parse(h.requests[1].options.body), { enabled: false });
    h.respond(1, { accountId: owner, eligible: true, enabled: false }); await saving;
    assert.equal(control().props.checked, false); assert.deepEqual(h.events, ['streamio:login-celebration-updated']); h.unmount();
});

test('actual Settings rejects mismatched accounts and failed writes; unmount aborts late writes', async () => {
    const unknown = harness(true); unknown.respond(0, { accountId: 'b'.repeat(64), eligible: true, enabled: true }); await unknown.flush();
    assert.equal(unknown.render(), null); unknown.unmount();
    const h = harness(true); h.respond(0, { accountId: owner, eligible: true, enabled: true }); await h.flush();
    let saving = h.nodes().find(node => node.type === 'toggle').props.onClick(); h.respond(1, {}, false); await saving;
    assert.equal(h.nodes().some(node => node.type === 'toggle'), false);
    h.nodes().find(node => node.type === 'button').props.onClick(); h.render();
    h.respond(2, { accountId: owner, eligible: true, enabled: true }); await h.flush();
    saving = h.nodes().find(node => node.type === 'toggle').props.onClick(); h.unmount();
    assert.equal(h.requests[3].options.signal.aborted, true);
    h.respond(3, { accountId: owner, eligible: true, enabled: false }); await saving;
    assert.equal(h.lateWrites, 0); assert.deepEqual(h.events, []); assert.equal(h.timers.size, 0);
});
