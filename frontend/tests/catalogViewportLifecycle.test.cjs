const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const filename = path.resolve(__dirname, '../src/common/useVisibleCatalogs.ts');
const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
}).outputText;
function harness({ observer = true, catalogs = [{}, {}, {}], leadingRows = 0, preloadRows = 0 } = {}) {
    const slots = [], effects = [], timers = new Set(), observers = [], listeners = new Map(), loads = [];
    let cursor = 0, active = true, result;
    const container = { scrollTop: 0, clientHeight: 100, children: [] };
    const count = catalogs.filter(c => c.content?.type !== 'Err' || c.content.content !== 'EmptyContent').length + leadingRows;
    container.children = Array.from({ length: count }, (_, i) => ({ offsetTop: i * 100, clientHeight: 100 }));
    const same = (a, b) => a && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
    const react = {
        useRef(value) { const i = cursor++; return slots[i] ??= { current: value }; },
        useMemo(fn, deps) { const i = cursor++; if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value; },
        useCallback(fn, deps) { return react.useMemo(() => fn, deps); },
        useLayoutEffect(fn, deps) { const i = cursor++, old = slots[i]; if (!old || !same(old.deps, deps)) effects.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; }); }
    };
    const debounce = fn => {
        const run = () => { timers.delete(run); fn(); };
        const schedule = () => { timers.add(run); };
        schedule.cancel = () => timers.delete(run);
        return schedule;
    };
    const window = {
        addEventListener(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn); },
        removeEventListener(name, fn) { listeners.get(name)?.delete(fn); }
    };
    const context = { module: { exports: {} }, exports: {}, window, require(name) {
        if (name === 'react') return react;
        if (name === 'lodash.debounce') return debounce;
        if (name === './useRouteFocused') return { useRouteActive: () => active };
        if (name === './getVisibleChildrenRange') return require('../src/common/getVisibleChildrenRange');
        throw Error('Unexpected dependency ' + name);
    } };
    context.exports = context.module.exports;
    if (observer) context.ResizeObserver = class {
        constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this); }
        observe(element) { this.element = element; }
        disconnect() { this.disconnected = true; }
    };
    vm.runInNewContext(source, context, { filename });
    const loadRange = range => loads.push(JSON.parse(JSON.stringify(range)));
    const render = (nextActive = active) => {
        active = nextActive; cursor = 0; effects.length = 0;
        result = context.module.exports.default({ catalogs, loadRange, leadingRows, preloadRows });
        result.scrollContainerRef.current = container;
        effects.splice(0).forEach(fn => fn());
    };
    render();
    return { container, loads, observers, timers, listeners, render,
        scroll(top) { container.scrollTop = top; result.onScroll(); },
        resize(height) { container.clientHeight = height; for (const item of observers) if (!item.disconnected) item.callback(); },
        windowResize(height) { container.clientHeight = height; for (const fn of listeners.get('resize') || []) fn(); },
        flush() { for (const fn of Array.from(timers)) fn(); },
        cleanup() { slots.forEach(slot => slot?.cleanup?.()); }
    };
}
test('initial measurement and existing scroll loading remain intact', () => {
    const h = harness(); assert.deepEqual(h.loads, [{ start: 0, end: 0 }]);
    h.scroll(100); h.flush(); assert.deepEqual(h.loads.at(-1), { start: 1, end: 1 }); h.cleanup();
});
test('container expansion loads newly visible rows without a scroll event', () => {
    const h = harness(); h.resize(250); h.flush();
    assert.deepEqual(h.loads.at(-1), { start: 0, end: 2 }); h.cleanup();
});
test('window resize provides a fallback when ResizeObserver is unavailable', () => {
    const h = harness({ observer: false }); h.windowResize(250); h.flush();
    assert.deepEqual(h.loads.at(-1), { start: 0, end: 2 }); h.cleanup();
});
test('resize and scroll bursts coalesce into the latest visible range', () => {
    const h = harness(); h.resize(150); h.windowResize(250); h.scroll(100);
    assert.equal(h.loads.length, 1); h.flush(); assert.equal(h.loads.length, 2);
    assert.deepEqual(h.loads.at(-1), { start: 1, end: 2 }); h.cleanup();
});
test('deactivation cancels queued work and ignores stale observer callbacks; reactivation measures again', () => {
    const h = harness(); h.resize(250); const old = h.observers[0]; h.render(false);
    old?.callback(); h.flush(); assert.equal(h.loads.length, 1);
    assert.equal(h.listeners.get('resize')?.size || 0, 0);
    h.render(true); assert.deepEqual(h.loads.at(-1), { start: 0, end: 2 });
    assert.equal(h.observers.filter(x => !x.disconnected).length, 1); h.cleanup();
});
test('unmount cancels pending work and disconnects resize listeners', () => {
    const h = harness(); h.resize(250); const old = h.observers[0]; h.cleanup();
    old?.callback(); h.windowResize(300); h.flush(); assert.equal(h.loads.length, 1);
    assert.equal(h.listeners.get('resize')?.size || 0, 0); assert.equal(h.timers.size, 0);
});
test('resize retains leading rows, skipped empty catalogues and preload mapping', () => {
    const h = harness({ catalogs: [{}, { content: { type: 'Err', content: 'EmptyContent' } }, {}, {}], leadingRows: 1, preloadRows: 1 });
    h.resize(250); h.flush(); assert.deepEqual(h.loads.at(-1), { start: 0, end: 3 }); h.cleanup();
});
