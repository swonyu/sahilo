const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('@babel/core');

// Exercise UI lifecycle without loading the provider widget or accessing a microphone.
const source = transformSync(fs.readFileSync(path.join(__dirname, '../src/App/WorkspaceAssistant.js'), 'utf8'), {
    babelrc: false, configFile: false, presets: [require.resolve('@babel/preset-react')]
}).code;
const sessionSource = fs.readFileSync(path.join(__dirname, '../src/App/assistantSession.js'), 'utf8');

function harness(owner = true) {
    let access = { atlas: owner };
    let cursor = 0;
    let dirty = false;
    let tree;
    let effects = [];
    let calls = 0;
    let focusRestored = 0;
    let response;
    let sessionHelpers;
    let timerSequence = 0;
    const slots = [];
    const nodes = new Map();
    const timers = new Map();
    const listeners = new Map();
    const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
    const React = {
        Fragment: 'fragment',
        createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
        useState(initial) {
            const i = cursor++;
            if (!slots[i]) slots[i] = { value: typeof initial === 'function' ? initial() : initial };
            return [slots[i].value, (value) => {
                const next = typeof value === 'function' ? value(slots[i].value) : value;
                if (!Object.is(next, slots[i].value)) { slots[i].value = next; dirty = true; }
            }];
        },
        useRef(value) {
            const i = cursor++;
            return (slots[i] ||= { current: value });
        },
        useCallback(fn, deps) {
            const i = cursor++;
            if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { fn, deps };
            return slots[i].fn;
        },
        useEffect(fn, deps) {
            const i = cursor++;
            if (!slots[i] || !same(slots[i].deps, deps)) {
                const old = slots[i];
                slots[i] = { deps };
                effects.push(() => { old?.cleanup?.(); slots[i].cleanup = fn(); });
            }
        }
    };
    const styles = new Proxy({}, { get: (_, key) => key });
    const core = {};
    const navigate = () => undefined;
    const location = { pathname: '/' };
    const requireMock = (name) => {
        if (name === 'react') return React;
        if (name === 'react-i18next') return { useTranslation: () => ({ i18n: { language: 'en' } }) };
        if (name === 'stremio/common/workspaceUiCopy') return require('../src/common/workspaceUiCopy');
        if (name === 'react-dom') return { createPortal: (value) => value };
        if (name === 'react-router') return { useNavigate: () => navigate, useLocation: () => location };
        if (name === 'stremio/core') return { useCore: () => core };
        if (name.includes('useWorkspaceAccess')) return { default: () => access };
        if (name.includes('stremio-icons')) return { default: 'icon' };
        if (name === 'stremio/router/Modal') return 'dialog';
        if (name.endsWith('.less')) return styles;
        if (name === './assistantActions') return require('../src/App/assistantActions');
        if (name === './assistantSession') return sessionHelpers;
        if (name === './assistantSearch') return { collectAssistantSearch: async () => [] };
        if (name === './assistantPlayback') return { createPlayback: () => ({}) };
        if (name === '../routes/MetaDetails/StreamsList/streamListState') return require('../src/routes/MetaDetails/StreamsList/streamListState');
        throw Error('Unexpected import: ' + name);
    };
    const context = {
        require: requireMock, module: { exports: {} }, URL, AbortController, AbortSignal,
        customElements: { get: () => function MockWidget() { return undefined; } },
        document: {
            activeElement: { focus: () => { focusRestored++; } },
            getElementById: (id) => nodes.get(id),
            createElement: (tag) => {
                const node = { tag, attributes: {}, events: {}, setAttribute(k, v) { this.attributes[k] = v; },
                    addEventListener(k, v) { this.events[k] = v; }, remove() { nodes.delete(this.id); } };
                return node;
            },
            body: { appendChild: (node) => nodes.set(node.id, node) }
        },
        window: { location: { hostname: 'sahilo.example', origin: 'https://sahilo.example' },
            addEventListener: (name, fn) => listeners.set(name, fn),
            removeEventListener: (name) => listeners.delete(name) },
        localStorage: { getItem: () => null },
        navigator: { onLine: true },
        fetch: () => { calls++; return response || Promise.resolve({ ok: true, json: async () => ({
            agentId: 'agent_test', signedUrl: 'wss://api.elevenlabs.io/v1/convai/conversation?agent_id=agent_test&conversation_signature=fixture&conversation_id=fixture'
        }) }); },
        setTimeout: (fn, ms) => { const id = ++timerSequence; timers.set(id, { fn, ms }); return id; },
        clearTimeout: (id) => timers.delete(id),
        setInterval: (fn, ms) => { const id = ++timerSequence; timers.set(id, { fn, ms }); return id; },
        clearInterval: (id) => timers.delete(id)
    };
    const helperContext = { ...context, module: { exports: {} } };
    vm.runInNewContext(sessionSource, helperContext, { filename: 'assistantSession.js' });
    sessionHelpers = helperContext.module.exports;
    vm.runInNewContext(source, context, { filename: 'WorkspaceAssistant.js' });
    const Component = context.module.exports;
    function render() {
        for (let attempts = 0; attempts < 6; attempts++) {
            dirty = false; cursor = 0; effects = [];
            tree = Component();
            effects.forEach((fn) => fn());
            if (!dirty) return tree;
        }
        throw Error('Unexpected render loop');
    }
    function find(predicate, node = tree) {
        if (Array.isArray(node)) return node.flatMap((child) => find(predicate, child));
        if (!node || typeof node !== 'object') return [];
        return [...(predicate(node) ? [node] : []), ...find(predicate, node.props?.children)];
    }
    const button = (label) => find((node) => node.type === 'button' && node.props['aria-label'] === label)[0];
    render();
    return { render, find, button, nodes, timers, listeners, calls: () => calls, focusRestored: () => focusRestored,
        setOwner: (value) => { access = { atlas: value }; render(); },
        delayResponse: (promise) => { response = promise; },
        open: () => { button('Open Brit. Sal voice and chat').props.onClick(); render(); },
        prepare: () => find((node) => node.type === 'button' && node.props.className === 'primary-action')[0].props.onClick() };
}

test('viewer has no voice controls; opening setup does not request a provider session', () => {
    const viewer = harness(false);
    assert.equal(viewer.find((node) => node.type === 'button').length, 0);
    assert.equal(viewer.calls(), 0);
    const owner = harness();
    owner.open();
    assert.equal(owner.find((node) => node.type === 'dialog').length, 1);
    assert.equal(owner.calls(), 0);
    owner.button('Close assistant setup').props.onClick();
    owner.render();
    assert.equal(owner.find((node) => node.type === 'dialog').length, 0);
    assert.equal(owner.focusRestored(), 1);
});

test('duplicate preparation is ignored and closing cancels a late provider response', async () => {
    const app = harness();
    let resolve;
    app.delayResponse(new Promise((done) => { resolve = done; }));
    app.open();
    const pending = app.prepare();
    await app.prepare();
    assert.equal(app.calls(), 1);
    app.button('Close assistant setup').props.onClick();
    resolve({ ok: true });
    await pending;
    app.render();
    assert.equal(app.nodes.size, 0);
    assert.ok(app.button('Open Brit. Sal voice and chat'));
});

test('ready controls keep a visible Stop action; explicit call retains five-minute termination', async () => {
    const app = harness();
    app.open();
    await app.prepare();
    app.render();
    const widget = app.nodes.get('streamio-assistant-widget');
    assert.equal(widget.attributes.placement, 'bottom-right');
    assert.equal([...app.timers.values()].some((timer) => timer.ms === 5 * 60 * 1000), false, 'opening controls is not a voice call');
    assert.ok(app.button('Stop Brit. Sal assistant'));
    const event = { detail: { config: {} } };
    widget.events['elevenlabs-convai:call'](event);
    event.detail.config.onConnect();
    const deadline = [...app.timers.values()].find((timer) => timer.ms === 5 * 60 * 1000);
    assert.equal(deadline.ms, 5 * 60 * 1000);
    deadline.fn();
    app.render();
    assert.equal(app.nodes.size, 0);
    assert.ok(app.button('Open Brit. Sal voice and chat'));
});

test('loss of owner access and leaving the page dispose of the widget', async () => {
    const app = harness();
    app.open();
    await app.prepare();
    app.render();
    app.setOwner(false);
    assert.equal(app.nodes.size, 0);
    assert.equal(app.find((node) => node.type === 'button').length, 0);
    const leaving = harness();
    leaving.open();
    await leaving.prepare();
    leaving.render();
    leaving.listeners.get('pagehide')();
    assert.equal(leaving.nodes.size, 0);
});
