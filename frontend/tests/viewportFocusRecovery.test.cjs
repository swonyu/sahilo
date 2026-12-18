const test = require('node:test');
const assert = require('node:assert/strict');
const { watchViewportFocus } = require('../src/components/MainNavBars/viewportFocusRecovery');

function events() {
    const listeners = new Map();
    return {
        addEventListener(name, fn) {
            if (!listeners.has(name)) listeners.set(name, new Set());
            listeners.get(name).add(fn);
        },
        removeEventListener(name, fn) { listeners.get(name)?.delete(fn); },
        emit(name) { for (const fn of Array.from(listeners.get(name) || [])) fn({ type: name }); },
        listenerCount() { return [...listeners.values()].reduce((sum, entries) => sum + entries.size, 0); },
    };
}
function box(left, top, width, height) {
    return { left, top, width, height, right: left + width, bottom: top + height };
}
function harness() {
    const frames = new Map();
    const timers = new Map();
    const allCallbacks = [];
    let frameId = 0, observed, disconnects = 0;
    const doc = { ...events(), hidden: false, activeElement: null };
    const view = {
        ...events(), innerWidth: 400, innerHeight: 300, location: { href: 'https://local.invalid/#/' },
        requestAnimationFrame(fn) { frames.set(++frameId, fn); allCallbacks.push(fn); return frameId; },
        cancelAnimationFrame(id) { frames.delete(id); },
        setTimeout(fn, delay) { assert.equal(delay, 500); timers.set(++frameId, fn); return frameId; },
        clearTimeout(id) { timers.delete(id); },
        getComputedStyle(element) { return element.style; },
        ResizeObserver: class {
            constructor(fn) { observed = fn; }
            observe() {} disconnect() { disconnects++; }
        },
    };
    doc.defaultView = view;
    const scope = {
        ownerDocument: doc, parentElement: null, style: { overflowX: 'hidden', overflowY: 'hidden' },
        offsetWidth: 400, offsetHeight: 200, clientWidth: 400, clientHeight: 200, clientLeft: 0, clientTop: 0,
        getBoundingClientRect: () => box(0, 0, 400, 200),
        contains(element) {
            for (let current = element; current; current = current.parentElement) if (current === this) return true;
            return false;
        },
    };
    const reveals = [];
    let focusCalls = 0;
    const target = {
        parentElement: scope, isConnected: true, focusVisible: true, rendered: true, offsetWidth: 100,
        rect: box(20, 170, 100, 44),
        getBoundingClientRect() { return this.rect; },
        getClientRects() { return this.rendered ? [this.rect] : []; },
        matches(selector) { assert.equal(selector, ':focus-visible'); return this.focusVisible; },
        scrollIntoView(options) { reveals.push(options); },
        focus() { focusCalls++; },
    };
    doc.activeElement = target;
    const stop = watchViewportFocus(scope);
    return {
        doc, view, scope, target, reveals, stop, allCallbacks,
        observe() { observed(); },
        expire() { const callbacks = [...timers.values()]; timers.clear(); for (const fn of callbacks) fn(); },
        pendingTimers: () => timers.size,
        frame() { const callbacks = [...frames.values()]; frames.clear(); for (const fn of callbacks) fn(); },
        flush() { for (let i = 0; frames.size && i < 10; i++) this.frame(); assert.equal(frames.size, 0); },
        pending: () => frames.size, disconnects: () => disconnects, focusCalls: () => focusCalls,
    };
}

test('viewport resize reveals a clipped focused descendant without changing focus', () => {
    const h = harness();
    h.view.emit('resize'); h.flush();
    assert.deepEqual(h.reveals, [{ block: 'nearest', inline: 'nearest', behavior: 'auto' }]);
    assert.equal(h.doc.activeElement, h.target); assert.equal(h.focusCalls(), 0);
    h.stop();
});
test('initial observation, delayed content changes and ordinary scroll never arm recovery', () => {
    const h = harness();
    h.observe(); h.observe(); h.doc.emit('scroll'); h.flush();
    assert.equal(h.reveals.length, 0); assert.equal(h.pending(), 0);
    h.stop();
});
test('an already visible action is left at its existing scroll position', () => {
    const h = harness(); h.target.rect = box(20, 80, 100, 44);
    h.view.emit('resize'); h.flush(); assert.equal(h.reveals.length, 0); h.stop();
});
test('resize bursts coalesce and later main-box observation waits for the updated layout', () => {
    const h = harness();
    h.view.emit('resize'); h.view.emit('resize');
    assert.equal(h.pending(), 1); h.frame();
    h.observe(); // The reminder reservation changed after the first frame.
    h.target.rect = box(20, 90, 100, 44);
    h.flush(); assert.equal(h.reveals.length, 0); h.stop();
});
test('nested clipping is detected even when the action fits the outer main and viewport', () => {
    const h = harness();
    h.target.parentElement = {
        parentElement: h.scope, style: { overflowX: 'visible', overflowY: 'auto' },
        offsetWidth: 200, offsetHeight: 50, clientWidth: 200, clientHeight: 50, clientLeft: 0, clientTop: 0,
        getBoundingClientRect: () => box(0, 50, 200, 50),
    };
    h.target.rect = box(20, 75, 100, 44);
    h.view.emit('resize'); h.flush(); assert.equal(h.reveals.length, 1); h.stop();
});
test('CSS zoom and scrollport borders are measured without assigning physical scroll offsets', () => {
    const h = harness();
    Object.assign(h.scope, {
        offsetWidth: 200, offsetHeight: 100, clientWidth: 198, clientHeight: 98, clientLeft: 1, clientTop: 1,
    });
    h.target.offsetWidth = 50; h.target.rect = box(20, 170, 100, 27);
    h.view.emit('resize'); h.flush(); assert.equal(h.reveals.length, 0); // Fits the 2px border-adjusted scrollport.
    h.target.rect = box(20, 180, 100, 44);
    h.view.emit('resize'); h.flush(); assert.equal(h.reveals.length, 1); h.stop();
});
for (const name of ['focusin', 'focusout', 'keydown', 'pointerdown', 'touchstart', 'wheel']) {
    test(name + ' cancels pending resize recovery instead of overriding newer user intent', () => {
        const h = harness(); h.view.emit('resize'); h.frame();
        h.doc.emit(name); h.observe(); h.flush();
        assert.equal(h.reveals.length, 0); h.stop();
    });
}
for (const change of ['different focus', 'disconnected target', 'removed from main', 'pointer focus', 'hidden target', 'zero-sized target', 'nested route changed']) {
    test(change + ' invalidates the pending target before reveal', () => {
        const h = harness(); h.view.emit('resize');
        if (change === 'different focus') h.doc.activeElement = {};
        if (change === 'disconnected target') h.target.isConnected = false;
        if (change === 'removed from main') h.target.parentElement = null;
        if (change === 'pointer focus') h.target.focusVisible = false;
        if (change === 'hidden target') h.target.rendered = false;
        if (change === 'zero-sized target') h.target.rect = box(20, 170, 0, 0);
        if (change === 'nested route changed') h.view.location.href = 'https://local.invalid/#/settings/account';
        h.flush(); assert.equal(h.reveals.length, 0); h.stop();
    });
}
test('main itself and focus outside the main content cannot arm recovery', () => {
    const h = harness();
    h.doc.activeElement = h.scope; h.view.emit('resize'); h.flush();
    h.doc.activeElement = { ...h.target, parentElement: null }; h.view.emit('resize'); h.flush();
    assert.equal(h.reveals.length, 0); h.stop();
});
for (const name of ['hashchange', 'popstate', 'pagehide']) {
    test(name + ' invalidates pending work', () => {
        const h = harness(); h.view.emit('resize'); h.view.emit(name); h.flush();
        assert.equal(h.reveals.length, 0); h.stop();
    });
}
test('hidden page and teardown discard even previously queued callbacks and remove all listeners', () => {
    const h = harness(); h.view.emit('resize'); h.frame();
    h.doc.hidden = true; h.doc.emit('visibilitychange'); h.flush();
    assert.equal(h.reveals.length, 0);
    h.doc.hidden = false; h.view.emit('resize'); h.frame(); h.stop();
    for (const fn of h.allCallbacks) fn();
    h.view.emit('resize'); h.observe(); h.flush();
    assert.equal(h.reveals.length, 0); assert.equal(h.disconnects(), 1);
    assert.equal(h.view.listenerCount(), 0); assert.equal(h.doc.listenerCount(), 0);
    assert.equal(h.pendingTimers(), 0);
});
test('the reveal cannot rearm itself through the resulting ResizeObserver callback', () => {
    const h = harness();
    h.target.scrollIntoView = options => { h.reveals.push(options); h.observe(); };
    h.view.emit('resize'); h.flush();
    assert.equal(h.reveals.length, 1); assert.equal(h.pending(), 0); h.stop();
});

for (const dimension of ['clientWidth', 'clientHeight']) {
    test('a transient zero ' + dimension + ' waits for the main box before revealing once', () => {
        const h = harness(), original = h.scope[dimension];
        h.scope[dimension] = 0;
        h.view.emit('resize'); h.flush();
        assert.equal(h.reveals.length, 0); assert.equal(h.pendingTimers(), 1);
        h.scope[dimension] = original; h.observe(); h.flush();
        assert.equal(h.reveals.length, 1); assert.equal(h.pendingTimers(), 0);
        h.observe(); h.flush(); assert.equal(h.reveals.length, 1); h.stop();
    });
}
test('a collapsed page cannot retain a resize request for a later unrelated content change', () => {
    const h = harness(); h.scope.clientHeight = 0;
    h.view.emit('resize'); h.flush(); h.expire();
    h.scope.clientHeight = 200; h.observe(); h.flush();
    assert.equal(h.reveals.length, 0); assert.equal(h.pendingTimers(), 0); h.stop();
});
test('new user input cancels recovery even while waiting for a collapsed page', () => {
    const h = harness(); h.scope.clientHeight = 0;
    h.view.emit('resize'); h.flush(); h.doc.emit('wheel');
    h.scope.clientHeight = 200; h.observe(); h.flush(); h.expire();
    assert.equal(h.reveals.length, 0); assert.equal(h.pendingTimers(), 0); h.stop();
});
