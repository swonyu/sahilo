const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Execute the actual component with retained hooks, ref commits, passive effects,
// and controlled browser events/timers. Native CSS geometry is tested separately.
const filename = path.join(__dirname, '../src/components/Transition/Transition.tsx');
const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;

function harness({ timing = {}, duration } = {}) {
    const slots = [], timers = new Map(), frames = new Map(), listeners = new Map();
    let cursor = 0, now = 0, nextId = 0, dirty = false, pending = new Map();
    let tree, attached = false, writes = 0, stopped = false;
    let props = { children: { type: 'div', props: { className: 'menu' } }, when: true, name: 'fade', duration };
    const same = (a, b) => a && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
    const react = {
        cloneElement: (child, extra) => ({ ...child, props: { ...child.props, ...extra } }),
        useState(initial) {
            const index = cursor++;
            const slot = slots[index] ??= { value: initial };
            return [slot.value, (next) => {
                const value = typeof next === 'function' ? next(slot.value) : next;
                if (!Object.is(slot.value, value)) { slot.value = value; dirty = true; writes++; }
            }];
        },
        useRef(initial) { return slots[cursor++] ??= { current: initial }; },
        useMemo(factory, deps) {
            const index = cursor++;
            if (!same(slots[index]?.deps, deps)) slots[index] = { deps, value: factory() };
            return slots[index].value;
        },
        useCallback(callback, deps) { return react.useMemo(() => callback, deps); },
        useEffect(effect, deps) {
            const index = cursor++;
            if (!same(slots[index]?.deps, deps)) pending.set(index, { effect, deps });
        },
    };
    const element = {
        addEventListener(type, listener) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(listener);
        },
        removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
    };
    const module = { exports: {} };
    vm.runInNewContext(compiled, {
        module, exports: module.exports,
        require: (name) => name === 'react' ? react : require(name),
        requestAnimationFrame: (callback) => { const id = ++nextId; frames.set(id, callback); return id; },
        cancelAnimationFrame: (id) => frames.delete(id),
        setTimeout: (callback, delay) => {
            const id = ++nextId;
            timers.set(id, { callback, at: now + Math.max(0, delay) });
            return id;
        },
        clearTimeout: (id) => timers.delete(id),
        getComputedStyle: () => ({
            transitionProperty: 'opacity', transitionDuration: '100ms', transitionDelay: '0s',
            ...timing, ...(tree?.props.style ?? {}),
        }),
    }, { filename });
    function renderOnce() {
        cursor = 0; dirty = false;
        tree = module.exports.default(props);
        if (!!tree !== attached) {
            attached = !!tree;
            // React commits the ref before passive effects.
            if (tree) tree.props.ref(element);
            else slots.ref?.(null);
        }
        if (tree) slots.ref = tree.props.ref;
        return tree;
    }
    function flush() {
        let rounds = 0;
        while ((pending.size || dirty) && !stopped) {
            assert.ok(++rounds < 30, 'Hooks must settle');
            const effects = pending; pending = new Map();
            for (const [index, entry] of effects) {
                slots[index]?.cleanup?.();
                slots[index] = { deps: entry.deps, cleanup: entry.effect() };
            }
            if (dirty) renderOnce();
        }
        return tree;
    }
    const api = {
        element,
        get tree() { return tree; },
        get writes() { return writes; },
        get timerCount() { return timers.size; },
        get frameCount() { return frames.size; },
        listeners: () => [...(listeners.get('transitionend') ?? [])],
        callbacks: () => [...timers.values()].map((timer) => timer.callback),
        render(changes = {}, effects = true) {
            props = { ...props, ...changes }; renderOnce();
            return effects ? flush() : tree;
        },
        flush,
        frame() {
            const scheduled = [...frames.values()]; frames.clear();
            scheduled.forEach((callback) => callback(now)); return flush();
        },
        end(target = element) {
            api.listeners().forEach((listener) => listener({ target, propertyName: 'opacity' }));
            return flush();
        },
        advance(ms) {
            const until = now + ms;
            for (;;) {
                const due = [...timers].filter(([, timer]) => timer.at <= until)
                    .sort((a, b) => a[1].at - b[1].at)[0];
                if (!due) break;
                const [id, timer] = due; now = timer.at; timers.delete(id); timer.callback(); flush();
            }
            now = until; return tree;
        },
        unmount() {
            stopped = true; pending.clear();
            slots.forEach((slot) => slot?.cleanup?.());
        },
    };
    api.render();
    return api;
}

test('a root transition end completes an exit and releases its fallback', () => {
    const h = harness(); h.frame(); h.end();
    assert.ok(h.tree, 'An entrance completion must retain the panel');
    h.render({ when: false }); h.end();
    assert.equal(h.tree, false);
    assert.equal(h.timerCount, 0);
    assert.equal(h.listeners().length, 0);
});

test('a descendant transition end cannot close the exiting panel', () => {
    const h = harness(); h.frame(); h.render({ when: false });
    h.end({ parentElement: h.element });
    assert.ok(h.tree);
    h.end(); assert.equal(h.tree, false);
});

test('missing transitionend still removes the panel after its CSS duration and delay', () => {
    const h = harness({ timing: { transitionDuration: '125ms', transitionDelay: '.075s' } });
    h.frame(); h.render({ when: false });
    h.advance(199); assert.ok(h.tree, 'The exit must retain its full CSS timing');
    h.advance(101); assert.equal(h.tree, false);
    assert.equal(h.timerCount, 0);
});

test('the exit deadline follows CSS property list repetition and negative delays', () => {
    const h = harness({ timing: {
        transitionProperty: 'opacity, transform, color',
        transitionDuration: '.1s, 200ms',
        transitionDelay: '-50ms, .1s, .4s',
    } });
    h.frame(); h.render({ when: false });
    h.advance(499); assert.ok(h.tree);
    h.advance(101); assert.equal(h.tree, false);
});

test('unused extra CSS durations do not extend the exit indefinitely', () => {
    const h = harness({ timing: { transitionProperty: 'opacity', transitionDuration: '.1s, 5s' } });
    h.frame(); h.render({ when: false }); h.advance(200);
    assert.equal(h.tree, false);
});

test('opening and closing before the activation frame cannot leave an invisible mounted panel', () => {
    const h = harness();
    assert.match(h.tree.props.className, /fade-enter/);
    assert.doesNotMatch(h.tree.props.className, /fade-active/);
    h.render({ when: false });
    assert.match(h.tree.props.className, /fade-exit/);
    h.advance(200);
    assert.equal(h.tree, false, 'No transition event or activation frame was delivered');
});

test('zero timing and transition none remove the panel without an event', () => {
    for (const timing of [
        { transitionDuration: '0s', transitionDelay: '0s' },
        { transitionProperty: 'none', transitionDuration: '5s', transitionDelay: '2s' },
        { transitionDuration: '100ms', transitionDelay: '-200ms' },
    ]) {
        const h = harness({ timing }); h.frame(); h.render({ when: false }); h.advance(0);
        assert.equal(h.tree, false);
    }
});

test('an explicit zero duration overrides the CSS duration', () => {
    const h = harness({ duration: 0 });
    assert.equal(h.tree.props.style.transitionDuration, '0ms');
    h.frame(); h.render({ when: false }); h.advance(0);
    assert.equal(h.tree, false);
});

test('reduced-motion timing also cleans up when transitionend is absent', () => {
    const h = harness({ timing: { transitionDuration: '1ms' } });
    h.frame(); h.render({ when: false }); h.advance(100);
    assert.equal(h.tree, false);
});

test('reopening cancels the pending exit and ignores callbacks from that exit', () => {
    const h = harness(); h.frame(); h.render({ when: false });
    const callbacks = h.callbacks(), events = h.listeners();
    assert.equal(callbacks.length, 1);
    h.advance(40); h.render({ when: true });
    assert.equal(h.timerCount, 0);
    callbacks.forEach((callback) => callback());
    events.forEach((listener) => listener({ target: h.element }));
    h.flush(); h.advance(1000); assert.ok(h.tree);
    h.render({ when: false }); h.advance(99); assert.ok(h.tree);
    h.advance(101); assert.equal(h.tree, false, 'A later close gets its own deadline');
});

test('reopening is protected even before the previous passive effect is cleaned up', () => {
    const h = harness(); h.frame(); h.render({ when: false });
    const callbacks = h.callbacks(), events = h.listeners();
    h.render({ when: true }, false);
    callbacks.forEach((callback) => callback());
    events.forEach((listener) => listener({ target: h.element }));
    assert.ok(h.render({}, false), 'A stale exit cannot unmount a newly reopened panel');
    h.flush(); h.advance(1000); assert.ok(h.tree);
});

test('unmount releases timers, frames and listeners and stale callbacks do not set state', () => {
    const h = harness(); h.render({ when: false });
    const callbacks = h.callbacks(), events = h.listeners();
    h.unmount();
    assert.equal(h.timerCount, 0);
    assert.equal(h.frameCount, 0);
    assert.equal(h.listeners().length, 0);
    const writes = h.writes;
    callbacks.forEach((callback) => callback());
    events.forEach((listener) => listener({ target: h.element }));
    assert.equal(h.writes, writes);
});
