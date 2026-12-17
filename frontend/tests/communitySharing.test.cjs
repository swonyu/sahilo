const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const tick = () => new Promise(setImmediate);

function harness(accountId = 'a'.repeat(64)) {
    const slots = [], cleanups = new Map(), requests = [], events = [];
    let cursor = 0, effects = [], mounted = true, lateWrites = 0;
    const react = { ...React,
        useRef(value) { const index = cursor++; return slots[index] ||= { current: value }; },
        useState(value) {
            const index = cursor++; if (!(index in slots)) slots[index] = value;
            return [slots[index], next => {
                if (!mounted) lateWrites++;
                slots[index] = typeof next === 'function' ? next(slots[index]) : next;
            }];
        },
        useEffect(fn, deps) {
            const index = cursor++;
            if (!slots[index] || deps.some((value, i) => !Object.is(value, slots[index][i]))) {
                slots[index] = deps;
                effects.push(() => { cleanups.get(index)?.(); cleanups.set(index, fn()); });
            }
        },
    };
    const filename = path.resolve(__dirname, '../src/routes/Settings/Account/CommunitySharing.tsx');
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
        module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true,
    } }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(code, { module, exports: module.exports, AbortController, Event, setTimeout, clearTimeout,
        fetch(url, options) { return new Promise((resolve, reject) => requests.push({ url, options, resolve, reject })); },
        window: { dispatchEvent: event => events.push(event.type) },
        require(name) {
            if (name === 'react') return react;
            if (name === 'stremio/components') return { Toggle: 'toggle' };
            if (name === '../components') return { Group: 'group', Row: 'row', RowButton: 'button' };
            throw new Error(name);
        },
    }, { filename });
    const render = () => {
        cursor = 0; effects = [];
        const tree = module.exports.default({ accountId }); effects.forEach(fn => fn()); return tree;
    };
    const find = (tree, type) => {
        if (!tree || typeof tree !== 'object') return null;
        if (tree.type === type) return tree;
        return React.Children.toArray(tree.props?.children).map(child => find(child, type)).find(Boolean) || null;
    };
    render();
    return { requests, events, render, control: type => find(render(), type),
        respond(index, data, ok = true) { requests[index].resolve({ ok, json: async () => data }); },
        unmount() { mounted = false; cleanups.forEach(fn => fn?.()); }, lateWrites: () => lateWrites,
    };
}

test('sharing stays off until validated profile and confirmed save; duplicate clicks send one account-bound request', async () => {
    const id = 'a'.repeat(64), h = harness(id);
    assert.equal(h.control('toggle'), null);
    h.respond(0, { accountId: id, communitySharing: false }); await tick();
    assert.equal(h.control('toggle').props.checked, false);
    const save = h.control('toggle').props.onClick(); h.control('toggle').props.onClick();
    assert.equal(h.requests.length, 2);
    assert.equal(h.requests[1].options.headers['X-Streamio-Account'], id);
    assert.deepEqual(JSON.parse(h.requests[1].options.body), { enabled: true });
    assert.equal(h.control('toggle').props.checked, false);
    h.respond(1, { accountId: id, communitySharing: true }); await save;
    assert.equal(h.control('toggle').props.checked, true);
    assert.deepEqual(h.events, ['streamio:community-sharing-updated']); h.unmount();
});

test('wrong-account responses fail closed and failed writes require reloading actual preference', async () => {
    const id = 'a'.repeat(64), h = harness(id);
    h.respond(0, { accountId: 'b'.repeat(64), communitySharing: true }); await tick();
    assert.equal(h.control('toggle'), null);
    h.control('button').props.onClick(); h.render();
    h.respond(1, { accountId: id, communitySharing: true }); await tick();
    const save = h.control('toggle').props.onClick();
    h.respond(2, {}, false); await save;
    assert.equal(h.control('toggle'), null); assert.deepEqual(h.events, []);
    h.control('button').props.onClick(); h.render();
    h.respond(3, { accountId: id, communitySharing: false }); await tick();
    assert.equal(h.control('toggle').props.checked, false); h.unmount();
});

test('unmount cancels pending preference writes and ignores a late response that disregards abort', async () => {
    const id = 'a'.repeat(64), h = harness(id);
    h.respond(0, { accountId: id, communitySharing: false }); await tick();
    const save = h.control('toggle').props.onClick(); h.unmount();
    assert.equal(h.requests[1].options.signal.aborted, true);
    h.respond(1, { accountId: id, communitySharing: true }); await save;
    assert.deepEqual(h.events, []); assert.equal(h.lateWrites(), 0);
});
