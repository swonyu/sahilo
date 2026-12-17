const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
const filename = require.resolve('../src/routes/Books/DevicePdf');
const source = babel.transformSync(fs.readFileSync(filename, 'utf8'), { configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')] }).code;
const nodes = value => Array.isArray(value) ? value.flatMap(nodes) : value && typeof value === 'object' ? [value, ...nodes(value.children)] : [];
function harness(name, preparePdfRuntime = async () => ({})) {
    const slots = [], listeners = new Map();
    let cursor = 0, jobs = [];
    const react = {
        createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
        useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }]; },
        useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
        useCallback(fn, deps) { const i = cursor++; if (!slots[i] || deps.some((value, n) => value !== slots[i].deps[n])) slots[i] = { fn, deps }; return slots[i].fn; },
        useEffect(fn, deps) { const i = cursor++; if (!slots[i] || deps.some((value, n) => value !== slots[i].deps[n])) jobs.push(() => { slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; }); },
    };
    const module = { exports: {} };
    vm.runInNewContext(source, { module, AbortController, window: {
        addEventListener: (type, fn) => listeners.set(type, fn), removeEventListener: type => listeners.delete(type),
    }, require(id) {
        if (id === 'react') return react;
        if (id === './PdfReader') return 'PdfReader';
        if (id === './booksPolicy') return require('../src/routes/Books/booksPolicy');
        if (id === './booksPdfRuntime') return { preparePdfRuntime };
        if (id === './Books.less') return {};
        if (id === './booksCopy') return require('../src/routes/Books/booksCopy');
        throw Error(id);
    } });
    const render = () => { cursor = 0; const tree = module.exports[name](); while (jobs.length) jobs.shift()(); return tree; };
    return { render, listeners, close() { slots.forEach(slot => slot?.cleanup?.()); } };
}

test('device reader requires an explicit valid File and never receives an account identity', t => {
    const h = harness('DevicePdf'); t.after(h.close);
    let tree = h.render();
    assert.equal(nodes(tree).some(node => node.type === 'PdfReader'), false);
    const select = file => nodes(tree).find(node => node.type === 'input').props.onChange({ target: { files: [file], value: 'selected' } });
    select({ name: 'too-large.pdf', size: 64 * 1024 * 1024 + 1 }); tree = h.render();
    assert.ok(nodes(tree).some(node => node.props.role === 'alert'));
    const file = { name: 'My local book.pdf', size: 20 };
    select(file); tree = h.render();
    assert.equal(tree.type, 'PdfReader');
    assert.equal(tree.props.book.file, file);
    assert.equal(tree.props.deviceOnly, true); assert.equal(tree.props.identity, null);
    assert.equal(tree.props.onDownload, undefined);
    h.listeners.get('storage')({ key: 'unrelated' }); assert.equal(h.render().type, 'PdfReader');
    h.listeners.get('storage')({ key: 'streamio-account' }); tree = h.render();
    assert.equal(nodes(tree).some(node => node.type === 'PdfReader'), false);
    h.close(); assert.equal(h.listeners.size, 0);
});

test('preparation is explicit, single-flight, reports failure and can retry', async t => {
    let calls = 0, reject, resolve;
    const h = harness('PrepareDevicePdf', () => { calls++; return new Promise((yes, no) => { resolve = yes; reject = no; }); });
    t.after(h.close);
    let tree = h.render(); assert.equal(calls, 0);
    const click = () => nodes(tree).find(node => node.type === 'button').props.onClick();
    click(); click(); tree = h.render(); assert.equal(calls, 1);
    assert.equal(nodes(tree).find(node => node.type === 'button').props.disabled, true);
    reject(new Error('offline')); await new Promise(setImmediate); tree = h.render();
    assert.ok(nodes(tree).some(node => node.props.role === 'alert'));
    click(); assert.equal(calls, 2); resolve({}); await new Promise(setImmediate); tree = h.render();
    assert.ok(nodes(tree).some(node => node.props.role === 'status'));
});

test('unmount aborts preparation and ignores late success', async () => {
    let signal, resolve;
    const h = harness('PrepareDevicePdf', options => { signal = options.signal; return new Promise(yes => { resolve = yes; }); });
    const tree = h.render(); nodes(tree).find(node => node.type === 'button').props.onClick();
    h.close(); assert.equal(signal.aborted, true);
    resolve({}); await new Promise(setImmediate);
    assert.equal(nodes(h.render()).some(node => node.props.role === 'status'), false);
});
