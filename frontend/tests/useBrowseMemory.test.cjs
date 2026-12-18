const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const sourcePath = path.resolve(__dirname, '../src/common/useBrowseMemory.js');

// Run the actual hook with React effect ordering and deterministic DOM/timers.
// Browser geometry/event scheduling is separately exercised in the integrated UI.
function harness({ resizeObserver = true } = {}) {
    let clock = 0, nextId = 0, current;
    const frames = new Map(), timers = new Map(), observers = [];
    const eventTarget = (object = {}) => {
        const listeners = new Map();
        return Object.assign(object, {
            listeners,
            addEventListener(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn); },
            removeEventListener(name, fn) { listeners.get(name)?.delete(fn); },
            emit(name, event = {}) { for (const fn of Array.from(listeners.get(name) || [])) fn({ type: name, target: object, ...event }); },
        });
    };
    const window = eventTarget({
        requestAnimationFrame(fn) { const id = ++nextId; frames.set(id, fn); return id; },
        cancelAnimationFrame(id) { frames.delete(id); },
        setTimeout(fn, delay) { const id = ++nextId; timers.set(id, { fn, at: clock + delay }); return id; },
        clearTimeout(id) { timers.delete(id); },
    });
    if (resizeObserver) window.ResizeObserver = class {
        constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this); }
        observe() {}
        disconnect() { this.disconnected = true; }
    };
    const document = eventTarget({ defaultView: window, body: {}, activeElement: null });
    document.activeElement = document.body;
    const element = ({ key, scrollKey, parent = null, focusable = false, top = 30, left = 20 } = {}) => {
        const attributes = { ...(key ? { 'data-browse-key': key } : {}), ...(scrollKey ? { 'data-browse-scroll-key': scrollKey } : {}) };
        const item = eventTarget({ parentElement: parent, ownerDocument: document, children: [], isConnected: true,
            scrollTop: 0, scrollLeft: 0, clientHeight: 300, clientWidth: 600, scrollHeight: 2000, scrollWidth: 600,
            getAttribute(name) { return attributes[name] ?? null; },
            contains(other) { for (let node = other; node; node = node.parentElement) if (node === item) return true; return false; },
            closest(selector) { const name = selector.slice(1, -1); for (let node = item; node; node = node.parentElement) if (node.getAttribute?.(name) !== null) return node; return null; },
            querySelectorAll(selector) {
                const name = selector.slice(1, -1), found = [];
                const visit = (node) => { for (const child of node.children) { if (child.getAttribute(name) !== null) found.push(child); visit(child); } };
                visit(item); return found;
            },
            matches() { return focusable; },
            querySelector() { return item.children.find(child => child.matches()) || null; },
            getBoundingClientRect() { return { top: parent ? top : 0, bottom: parent ? top + 100 : 300, left: parent ? left : 0, right: parent ? left + 100 : 600 }; },
            focus(options) { document.activeElement = item; item.focusOptions = options; let root = item; while (root.parentElement) root = root.parentElement; root.emit('focusin', { target: item }); },
        });
        if (parent) parent.children.push(item);
        return item;
    };
    const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
    const react = {
        useRef(value) { const i = current.cursor++; return current.slots[i] ??= { current: value }; },
        useCallback(fn, deps) { const i = current.cursor++; if (!current.slots[i] || !same(current.slots[i].deps, deps)) current.slots[i] = { deps, value: fn }; return current.slots[i].value; },
        useLayoutEffect(fn, deps) {
            const instance = current, i = instance.cursor++, old = instance.slots[i];
            if (!old || !same(old.deps, deps)) instance.effects.push(() => { old?.cleanup?.(); instance.slots[i] = { deps, fn, cleanup: fn() }; });
        },
    };
    const context = { module: { exports: {} }, Date: { now: () => clock }, require(name) {
        if (name === 'react') return react;
        if (name === './browseMemory') return require('../src/common/browseMemory');
        throw Error('Unexpected dependency: ' + name);
    } };
    vm.runInNewContext(fs.readFileSync(sourcePath, 'utf8'), context, { filename: sourcePath });
    const mount = (options = {}) => {
        const container = options.container || element();
        const instance = { cursor: 0, slots: [], effects: [], props: { containerRef: { current: container }, routeKey: '["a","/discover",""]', accountScope: 'account-one', active: true, ready: true, ...options } };
        const render = (next = {}) => {
            Object.assign(instance.props, next); instance.cursor = 0; current = instance;
            instance.result = context.module.exports(instance.props);
            instance.effects.splice(0).forEach(fn => fn());
            return instance.result;
        };
        render();
        return { container, render, get api() { return instance.result; },
            unmount() { instance.slots.forEach(slot => slot?.cleanup?.()); },
            strictReplay() { instance.slots.forEach(slot => slot?.cleanup?.()); instance.slots.forEach(slot => { if (slot?.fn) slot.cleanup = slot.fn(); }); },
        };
    };
    const flush = () => { const work = [...frames.values()]; frames.clear(); work.forEach(fn => fn(clock)); };
    const advance = (duration) => {
        const end = clock + duration;
        while (true) {
            const due = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
            if (!due || due[1].at > end) break;
            clock = due[1].at; timers.delete(due[0]); due[1].fn();
        }
        clock = end;
    };
    const userScroll = (view, top, type = 'wheel') => {
        document.emit(type); view.container.scrollTop = top; view.container.emit('scroll'); flush();
    };
    return { mount, element, document, window, frames, timers, observers, flush, advance, userScroll,
        resize() { observers.filter(o => !o.disconnected).forEach(o => o.callback()); window.emit('resize'); },
    };
}

test('a new route entry resets a reused container only when its current content is ready', () => {
    const h = harness(), view = h.mount(); h.userScroll(view, 600);
    view.render({ routeKey: '["b","/discover","?genre=Drama"]', ready: false });
    assert.equal(view.container.scrollTop, 600);
    view.render({ ready: true }); assert.equal(view.container.scrollTop, 0);
    view.render({ routeKey: '["a","/discover",""]' }); assert.equal(view.container.scrollTop, 600);
    view.unmount();
});

test('back/revisit restores scroll, focus, and a keyed horizontal row; another history entry does not', () => {
    const h = harness(), first = h.mount();
    const card = h.element({ key: 'movie:one', parent: first.container, focusable: true });
    const row = h.element({ scrollKey: 'popular', parent: first.container }); row.scrollWidth = 1800;
    h.document.emit('keydown'); card.focus(); row.scrollLeft = 240; h.userScroll(first, 900); first.unmount();
    h.document.activeElement = h.document.body;
    const next = h.element(), nextCard = h.element({ key: 'movie:one', parent: next, focusable: true });
    const nextRow = h.element({ scrollKey: 'popular', parent: next }); nextRow.scrollWidth = 1800;
    const focused = []; const back = h.mount({ container: next, onRestoreFocus: key => focused.push(key) });
    assert.equal(next.scrollTop, 900); assert.equal(nextRow.scrollLeft, 240);
    assert.equal(h.document.activeElement, nextCard); assert.equal(nextCard.focusOptions.preventScroll, true);
    assert.deepEqual(focused, ['movie:one']);
    back.render({ routeKey: '["different-entry","/discover",""]' });
    assert.equal(next.scrollTop, 0); assert.equal(nextRow.scrollLeft, 0); back.unmount();
});

test('account switch and unresolved identity cannot restore another account snapshot', () => {
    const h = harness(), view = h.mount(); h.userScroll(view, 700);
    view.render({ accountScope: null }); view.container.scrollTop = 80; view.container.emit('scroll');
    view.render({ accountScope: 'account-two' }); assert.equal(view.container.scrollTop, 0);
    h.userScroll(view, 300); view.render({ accountScope: 'account-one' }); assert.equal(view.container.scrollTop, 700);
    view.render({ accountScope: 'account-two' }); assert.equal(view.container.scrollTop, 300); view.unmount();
});

test('late layout restores the original offset rather than consuming an early clamp', () => {
    const h = harness(), first = h.mount(); h.userScroll(first, 900); first.unmount();
    const container = h.element(); container.scrollHeight = 500;
    const back = h.mount({ container, ready: false }); assert.equal(container.scrollTop, 0);
    back.render({ ready: true }); assert.equal(container.scrollTop, 0);
    h.advance(400); container.scrollHeight = 1800; h.resize();
    assert.equal(container.scrollTop, 900); assert.equal(h.timers.size, 0); back.unmount();
});

test('content rerender and timer retry work without ResizeObserver', () => {
    const h = harness({ resizeObserver: false }), first = h.mount(); h.userScroll(first, 800); first.unmount();
    const container = h.element(); container.scrollHeight = 400;
    const back = h.mount({ container }); container.scrollHeight = 1800;
    back.render({ contentVersion: 2 }); assert.equal(container.scrollTop, 800); back.unmount();
    const small = h.element(); small.scrollHeight = 400; const again = h.mount({ container: small });
    small.scrollHeight = 1800; h.advance(80); assert.equal(small.scrollTop, 800); again.unmount();
});

test('deadline clamps once but delayed native scroll after frames/time cannot replace the deeper snapshot', () => {
    const h = harness(), first = h.mount(); h.userScroll(first, 900); first.unmount();
    const container = h.element(); container.scrollHeight = 500;
    const back = h.mount({ container }); h.advance(2080); assert.equal(container.scrollTop, 200);
    h.flush(); h.advance(500); container.emit('scroll'); back.api.capture(); back.unmount();
    const again = h.mount(); assert.equal(again.container.scrollTop, 900); again.unmount();
});

for (const input of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    test(input + ' cancels pending restoration and the user position wins', () => {
        const h = harness(), first = h.mount(); h.userScroll(first, 900); first.unmount();
        const container = h.element(); container.scrollHeight = 500;
        const back = h.mount({ container }); h.userScroll(back, 70, input);
        container.scrollHeight = 1800; h.resize(); h.advance(3000);
        assert.equal(container.scrollTop, 70); back.unmount();
        const again = h.mount(); assert.equal(again.container.scrollTop, 70); again.unmount();
    });
}

test('input during loading cancels a later restore without moving the user', () => {
    const h = harness(), first = h.mount(); h.userScroll(first, 900); first.unmount();
    const back = h.mount({ ready: false }); h.document.emit('keydown'); h.flush();
    back.render({ ready: true }); h.advance(3000); assert.equal(back.container.scrollTop, 0); back.unmount();
});

for (const input of ['pointerdown', 'touchstart']) {
    test(input + ' records a touched card before immediate navigation without focusin', () => {
        const h = harness(), first = h.mount();
        const oldCard = h.element({ key: 'old-card', parent: first.container, focusable: true });
        const chosen = h.element({ key: 'chosen-card', parent: first.container, focusable: true });
        oldCard.focus(); first.container.scrollTop = 620;
        h.document.emit(input, { target: chosen }); first.unmount();
        assert.equal(h.frames.size, 0, 'unmount cancels deferred capture');
        h.document.activeElement = h.document.body;
        const container = h.element(); h.element({ key: 'chosen-card', parent: container, focusable: true });
        const selections = [], back = h.mount({ container, onRestoreSelection: key => selections.push(key) });
        assert.equal(container.scrollTop, 620); assert.deepEqual(selections, ['chosen-card']); back.unmount();
    });
}

test('an outside pointer target cannot become the stored card selection', () => {
    const h = harness(), first = h.mount(), card = h.element({ key: 'inside', parent: first.container, focusable: true });
    card.focus(); h.userScroll(first, 350);
    const outside = h.element({ key: 'outside', focusable: true });
    h.document.emit('pointerdown', { target: outside }); first.unmount();
    h.document.activeElement = outside;
    const container = h.element(); h.element({ key: 'inside', parent: container, focusable: true });
    const selections = [], back = h.mount({ container, onRestoreSelection: key => selections.push(key) });
    assert.deepEqual(selections, ['inside']); assert.equal(h.document.activeElement, outside); back.unmount();
});

test('loading, hidden view, delayed scroll, and unmount preserve the last usable snapshot', () => {
    const h = harness(), view = h.mount(); h.userScroll(view, 650);
    view.render({ ready: false }); view.container.scrollTop = 0; view.container.emit('scroll');
    view.render({ ready: true }); view.container.emit('scroll');
    view.container.clientHeight = 0; view.render({ active: false }); view.api.capture(); view.unmount();
    const back = h.mount(); assert.equal(back.container.scrollTop, 650); back.unmount();
});

test('deactivation and unmount remove listeners/timers and stale observer callbacks cannot act', () => {
    const h = harness(), first = h.mount(); h.userScroll(first, 900); first.unmount();
    const container = h.element(); container.scrollHeight = 400;
    const back = h.mount({ container }), oldObserver = h.observers.at(-1);
    back.render({ active: false }); container.scrollHeight = 2000; oldObserver.callback(); h.advance(3000); h.flush();
    assert.equal(container.scrollTop, 0); assert.equal(h.timers.size, 0); assert.equal(h.frames.size, 0);
    assert.equal(h.document.listeners.get('wheel').size, 0);
    back.render({ active: true }); assert.equal(container.scrollTop, 900); back.unmount();
    assert.equal(container.listeners.get('scroll').size, 0);
    assert.equal(h.window.listeners.get('resize').size, 0);
});

test('StrictMode effect cleanup/replay leaves one listener set and preserves saved position', () => {
    const h = harness(), view = h.mount(); view.strictReplay();
    assert.equal(h.document.listeners.get('wheel').size, 1);
    assert.equal(view.container.listeners.get('scroll').size, 1);
    h.userScroll(view, 450); view.strictReplay(); assert.equal(view.container.scrollTop, 450);
    view.unmount(); assert.equal(h.document.listeners.get('wheel').size, 0); assert.equal(h.frames.size, 0);
});

test('search/navigation/overlay focus outside the list is never stolen', () => {
    const h = harness(), first = h.mount(), card = h.element({ key: 'one', parent: first.container, focusable: true });
    card.focus(); h.userScroll(first, 400); first.unmount();
    const outside = h.element({ focusable: true }); outside.focus();
    const container = h.element(), nextCard = h.element({ key: 'one', parent: container, focusable: true });
    const selections = [], focuses = [];
    const back = h.mount({ container, onRestoreSelection: key => selections.push(key), onRestoreFocus: key => focuses.push(key) });
    assert.equal(container.scrollTop, 400);
    assert.equal(h.document.activeElement, outside); assert.equal(nextCard.focusOptions, undefined);
    assert.deepEqual(selections, ['one']); assert.deepEqual(focuses, []);
    back.render({ contentVersion: 2 }); h.resize();
    assert.deepEqual(selections, ['one'], 'logical selection is restored once'); back.unmount();
});

test('removed focus target expires safely and offscreen focus is not forced', () => {
    const h = harness(), first = h.mount(), card = h.element({ key: 'one', parent: first.container, focusable: true });
    card.focus(); h.userScroll(first, 300); first.unmount(); h.document.activeElement = h.document.body;
    const selections = [];
    const back = h.mount({ onRestoreSelection: key => selections.push(key) }); h.advance(2080); assert.equal(back.container.scrollTop, 300);
    assert.deepEqual(selections, []); assert.equal(h.document.activeElement, h.document.body); back.unmount();
    const container = h.element(), offscreen = h.element({ key: 'one', parent: container, focusable: true, top: 800 });
    const again = h.mount({ container, onRestoreSelection: key => selections.push(key) });
    assert.equal(offscreen.focusOptions, undefined); assert.deepEqual(selections, ['one']); again.unmount();
});

test('late attached and replaced container refs detach all old listeners', () => {
    const h = harness(), ref = { current: null }, view = h.mount({ containerRef: ref });
    assert.equal(h.document.listeners.get('wheel')?.size || 0, 0);
    const first = h.element(); ref.current = first; view.render();
    assert.equal(first.listeners.get('scroll').size, 1);
    const next = h.element(); ref.current = next; view.render();
    assert.equal(first.listeners.get('scroll').size, 0); assert.equal(next.listeners.get('scroll').size, 1); view.unmount();
});

test('a permanently hidden active container stops retrying at the bounded deadline', () => {
    const h = harness(), container = h.element(); container.clientHeight = 0;
    const view = h.mount({ container }); h.advance(3000);
    assert.equal(h.timers.size, 0); assert.equal(h.observers.filter(o => !o.disconnected).length, 0); view.unmount();
});

test('ordinary same-entry rerenders do not replay an earlier snapshot or retain queued work', () => {
    const h = harness(), view = h.mount(); h.userScroll(view, 300);
    view.container.scrollTop = 500; view.render({ contentVersion: 2 });
    assert.equal(view.container.scrollTop, 500); assert.equal(h.timers.size, 0); view.unmount();
});
