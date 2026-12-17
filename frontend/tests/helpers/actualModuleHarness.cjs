const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const ts = require('typescript');

const sourcePath = (file) => path.resolve(__dirname, '../../src', file);
const styles = new Proxy({}, { get: (_, key) => key });

// Transpile the real source on every load. Tests replace boundaries, never the
// implementation or source text, so the same assertions detect baseline defects.
function loadActualModule(file, mocks = {}, globals = {}) {
    const filename = sourcePath(file);
    const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        fileName: filename,
        compilerOptions: {
            module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
            jsx: ts.JsxEmit.React, esModuleInterop: true,
        },
        reportDiagnostics: true,
    });
    assert.equal(result.diagnostics.filter((item) => item.category === ts.DiagnosticCategory.Error).length, 0);
    const module = { exports: {} };
    const requireFromSource = createRequire(filename);
    vm.runInNewContext(result.outputText, {
        module, exports: module.exports, Buffer, TextDecoder, Event, ...globals,
        require(name) {
            if (Object.hasOwn(mocks, name)) return mocks[name];
            if (name === 'react-i18next') return {
                useTranslation: () => ({ t: (key) => key, i18n: { language: 'en' } }),
            };
            if (name.endsWith('.less')) return styles;
            return requireFromSource(name);
        },
    }, { filename });
    return module.exports;
}

const nodes = (tree) => Array.isArray(tree) ? tree.flatMap(nodes)
    : tree && typeof tree === 'object' ? [tree, ...nodes(tree.children)] : [];

function findNode(tree, predicate) {
    const node = nodes(tree).find(predicate);
    assert.ok(node, 'expected a rendered element');
    return node;
}

// Match the project's existing controlled-hook fixtures. Effects commit after
// each render; callbacks can be held to reproduce pending route transitions.
// This is component/lifecycle coverage, not native DOM or browser coverage.
function mountActualComponent(file, mocks = {}, globals = {}) {
    const slots = [];
    let cursor = 0;
    let pendingEffects = [];
    const changed = (slot, deps) => !slot || !deps
        || deps.length !== slot.deps.length || deps.some((value, index) => !Object.is(value, slot.deps[index]));
    const react = {
        createElement: (type, attrs, ...children) => ({ type, attrs: attrs || {}, children }),
        Fragment: Symbol('Fragment'),
        Suspense: 'Suspense',
        lazy: () => Symbol('Lazy route'),
        memo: (component) => component,
        useRef(initial) {
            const index = cursor++;
            return slots[index] ??= { current: initial };
        },
        useState(initial) {
            const index = cursor++;
            if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
            return [slots[index], (value) => {
                slots[index] = typeof value === 'function' ? value(slots[index]) : value;
            }];
        },
        useMemo(makeValue, deps) {
            const index = cursor++;
            if (changed(slots[index], deps)) slots[index] = { deps, value: makeValue() };
            return slots[index].value;
        },
        useCallback(callback, deps) {
            return react.useMemo(() => callback, deps);
        },
        useEffect(effect, deps) {
            const index = cursor++;
            if (changed(slots[index], deps)) {
                pendingEffects.push(() => {
                    slots[index]?.cleanup?.();
                    slots[index] = { deps, cleanup: effect() };
                });
            }
        },
        useLayoutEffect(effect, deps) {
            react.useEffect(effect, deps);
        },
    };
    const Component = loadActualModule(file, { ...mocks, react }, globals).default;
    const render = (props) => {
        cursor = 0;
        pendingEffects = [];
        const tree = Component(props);
        for (const effect of pendingEffects) effect();
        return tree;
    };
    render.unmount = () => {
        for (const slot of slots) slot?.cleanup?.();
    };
    return render;
}

module.exports = { loadActualModule, mountActualComponent, nodes, findNode };
