const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Execute the production control and its hook callbacks with a viewport geometry
// model. Native zoom/capture dispatch is independently checked in the compiled app.
function harness({ zoom = 1, initial = 175, left = 420, width = 300 } = {}) {
    const options = [75, 100, 125, 150, 175], slots = [], updates = [], focused = [], captures = [];
    let cursor = 0, value = initial, dirty = false, effects = [], tree;
    const changed = (slot, deps) => !slot || deps.some((x, i) => !Object.is(x, slot.deps[i]));
    const React = {
        createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
        useRef(initial) { return slots[cursor++] ||= { current: initial }; },
        useMemo(factory, deps) { const i = cursor++; if (changed(slots[i], deps)) slots[i] = { deps, value: factory() }; return slots[i].value; },
        useCallback(callback, deps) { return React.useMemo(() => callback, deps); },
        useState(initial) {
            const i = cursor++; slots[i] ||= { value: initial };
            return [slots[i].value, next => { if (!Object.is(next, slots[i].value)) { slots[i].value = next; dirty = true; } }];
        },
        useEffect(effect, deps) { const i = cursor++; if (changed(slots[i], deps)) { slots[i] = { deps }; effects.push(effect); } },
    };
    class Element {
        constructor(props) { Object.assign(this, props); }
    }
    const group = new Element({
        clientWidth: width, offsetLeft: left, offsetParent: null,
        getBoundingClientRect: () => ({ left, width: width * zoom }),
        setPointerCapture: id => captures.push(id),
        querySelectorAll: () => stops,
    });
    const stops = options.map((option, index) => new Element({
        dataset: { value: String(option) }, offsetLeft: width * index / options.length,
        offsetParent: group, focus: () => focused.push(option),
    }));
    const sourceRoot = process.env.STREAMIO_SCALE_SOURCE_ROOT || path.join(__dirname, '../src');
    const filename = path.join(sourceRoot, 'components/Scale/Scale.tsx');
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
    }).outputText;
    const translate = key => key;
    const dependencies = {
        react: React, 'react-i18next': { useTranslation: () => ({ t: translate }) },
        classnames: require('classnames'), 'stremio/components/Button': 'Button',
        './Scale.less': new Proxy({}, { get: (_, key) => key === '__esModule' ? false : key }),
    };
    const module = { exports: {} };
    vm.runInNewContext(code, { module, exports: module.exports, HTMLElement: Element, require(name) {
        assert.ok(Object.hasOwn(dependencies, name), 'expected production dependency ' + name); return dependencies[name];
    } }, { filename });
    const Component = module.exports.default, onChange = next => { updates.push(next); value = next; };
    function render() {
        let cycles = 0;
        do {
            assert.ok(++cycles < 10); cursor = 0; dirty = false; effects = [];
            tree = Component({ options, value, onChange }); tree.props.ref.current = group;
            for (const effect of effects) effect();
        } while (dirty);
        return tree;
    }
    function pointer(handler, fraction, { target = group, offsetX, ...extra } = {}) {
        const clientX = left + width * zoom * fraction;
        tree.props[handler]({ currentTarget: group, target, clientX, pointerId: 7,
            isPrimary: true, button: 0, nativeEvent: { offsetX: offsetX ?? clientX - left }, ...extra });
        render();
    }
    function key(key, option = value) {
        const event = { key, target: stops[options.indexOf(option)], prevented: false, stopped: false,
            preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
        tree.props.onKeyDown(event); render(); return event;
    }
    render();
    return { options, updates, focused, captures, stops, group, pointer, key, render,
        preview: () => options[tree.props.style['--index']], value: () => value,
        update: next => { value = next; render(); } };
}

for (const zoom of [0.75, 1, 1.25, 1.5, 1.75]) {
    test('pointer selection keeps the requested stop at interface zoom ' + zoom * 100 + '% after capture', () => {
        for (const [index, requested] of [75, 100, 125, 150, 175].entries()) {
            const h = harness({ zoom, initial: requested === 175 ? 100 : 175 });
            const fraction = (index + 0.5) / h.options.length;
            // The initial target can be a nested label. Pointer capture retargets
            // subsequent events to the group while viewport coordinates stay put.
            const label = { offsetLeft: 3, offsetParent: h.stops[index] };
            h.pointer('onPointerDown', fraction, { target: label, offsetX: 6 });
            assert.deepEqual(h.updates, [], 'previewing a pointer press does not persist it');
            h.pointer('onPointerUp', fraction);
            assert.deepEqual(h.updates, [requested], 'a pointer at the visible ' + requested + '% stop commits that value');
            assert.equal(h.preview(), requested);
            assert.deepEqual(h.focused, [requested]);
        }
    });
}

test('captured drag commits its release position and clamps beyond both ends', () => {
    for (const [fraction, expected] of [[0.5, 125], [-0.2, 75], [1.3, 175]]) {
        const h = harness({ zoom: 1.75, initial: 100, left: 37, width: 280 });
        h.pointer('onPointerDown', 0.3);
        h.pointer('onPointerMove', fraction);
        assert.equal(h.preview(), expected); assert.deepEqual(h.updates, []);
        h.pointer('onPointerUp', fraction);
        assert.deepEqual(h.updates, [expected]); assert.deepEqual(h.captures, [7]);
    }
});

test('secondary pointers and cancelled gestures cannot persist a different zoom', () => {
    const h = harness({ zoom: 1.75, initial: 100 });
    h.pointer('onPointerDown', 0.9, { isPrimary: false }); h.pointer('onPointerUp', 0.9);
    h.pointer('onPointerDown', 0.9, { button: 2 }); h.pointer('onPointerUp', 0.9);
    assert.deepEqual(h.updates, []);
    h.pointer('onPointerDown', 0.9); h.pointer('onPointerCancel', 0.9); h.pointer('onPointerUp', 0.9);
    assert.equal(h.preview(), 100); assert.deepEqual(h.updates, []);
});

test('keyboard zoom selection retains Home End arrow and Space behavior', () => {
    const h = harness({ zoom: 1.75, initial: 125 });
    for (const [key, expected] of [['Home', 75], ['ArrowRight', 100], ['End', 175], ['ArrowLeft', 150]]) {
        const event = h.key(key); assert.equal(event.prevented, true); assert.equal(event.stopped, true);
        assert.equal(h.value(), expected); assert.equal(h.focused.at(-1), expected);
    }
    h.key(' ', 100); assert.equal(h.value(), 100);
    const prior = [...h.updates]; assert.equal(h.key('Escape').prevented, false); assert.deepEqual(h.updates, prior);
});

test('controlled settings feedback refreshes the visible radio selection without a write', () => {
    const h = harness({ initial: 100 }); h.update(175);
    assert.equal(h.preview(), 175); assert.deepEqual(h.updates, []);
});
