const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const tick = () => new Promise(setImmediate);
const OWNER = { accountId: 'a'.repeat(64), username: 'owner', owner: true, avatar: 'classic-0' };
const VIEWER = { accountId: 'b'.repeat(64), username: 'viewer', owner: false, avatar: 'classic-0' };

// Runs the actual component with a deterministic hook host. No browser/DOM,
// provider, password storage or physical-device acceptance is claimed.
function harness(initial = OWNER) {
    const slots = [], cleanups = new Map(), requests = [], listeners = new Map(), timers = new Map();
    let cursor = 0, effects = [], dirty = false, mounted = true, lateWrites = 0, tree, workspace = initial, timerId = 0;
    const React = {
        Fragment: Symbol('Fragment'),
        createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
        useRef(value) { const i = cursor++; return slots[i] ||= { current: value }; },
        useState(value) {
            const i = cursor++;
            if (!slots[i]) slots[i] = { value };
            return [slots[i].value, next => {
                if (!mounted) lateWrites++;
                const value = typeof next === 'function' ? next(slots[i].value) : next;
                if (!Object.is(value, slots[i].value)) { slots[i].value = value; dirty = true; }
            }];
        },
        useEffect(fn, deps) {
            const i = cursor++;
            if (!slots[i] || deps.some((value, j) => !Object.is(value, slots[i].deps[j]))) {
                slots[i] = { deps };
                effects.push(() => { cleanups.get(i)?.(); cleanups.set(i, fn()); });
            }
        },
    };
    const filename = path.join(__dirname, '../src/App/WorkspaceAccount.js');
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        fileName: 'WorkspaceAccount.tsx',
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
    }).outputText;
    const module = { exports: {} };
    const dependencies = {
        react: React,
        'react-i18next': { useTranslation: () => ({ i18n: { language: 'en' } }) },
        'stremio/common/workspaceUiCopy': {
            workspaceUiCopy: () => new Proxy({ direction: 'ltr' }, { get: (value, key) => value[key] || key }),
            localizeUiMessage: value => value,
        },
        'stremio/router/Modal': 'modal',
        './WorkspaceAccount.less': new Proxy({}, { get: (_, key) => key }),
        '../common/websiteAvatar': () => ({}),
        './RecoveryNotice': 'recovery',
        'react-router': { useLocation: () => ({ pathname: '/settings' }) },
        'stremio/common/useWorkspaceAccess': { default: () => workspace },
    };
    vm.runInNewContext(code, {
        module, URLSearchParams, AbortController,
        FormData: class extends Map { constructor(form) { super(Object.entries(form.values)); } },
        setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id; },
        clearTimeout(id) { timers.delete(id); },
        requestAnimationFrame(fn) { fn(); return 1; }, cancelAnimationFrame() {},
        document: { activeElement: { isConnected: true, focus() {} } },
        window: {
            addEventListener(name, fn) { listeners.set(name, fn); },
            removeEventListener(name, fn) { if (listeners.get(name) === fn) listeners.delete(name); },
        },
        fetch(url, options) { return new Promise((resolve, reject) => requests.push({ url, options, resolve, reject })); },
        require(name) {
            if (!Object.hasOwn(dependencies, name)) throw new Error('Unexpected dependency: ' + name);
            return dependencies[name];
        },
    }, { filename });
    const walk = (node, fn) => {
        if (!node || typeof node !== 'object') return;
        fn(node);
        for (const child of node.props.children.flat(Infinity)) walk(child, fn);
    };
    const render = () => {
        let remaining = 20;
        do {
            dirty = false; cursor = 0; effects = [];
            tree = module.exports();
            effects.forEach(fn => fn());
            assert.ok(remaining-- > 0, 'component effects settle');
        } while (dirty);
        return tree;
    };
    const find = predicate => {
        render(); let result;
        walk(tree, node => { if (!result && predicate(node)) result = node; });
        return result || null;
    };
    const form = () => find(node => node.type === 'form');
    const makeForm = () => {
        const hidden = find(node => node.type === 'input' && node.props.name === 'accountId');
        return { values: { accountId: hidden?.props.value, currentPassword: 'Synthetic-current-password', newPassword: 'Synthetic-new-password' }, resets: 0, reset() { this.resets++; } };
    };
    render();
    return {
        requests, render, form, makeForm, find,
        open() { listeners.get('streamio:account-open')(); render(); },
        close() { find(node => node.type === 'button' && node.props.className === 'close').props.onClick(); render(); },
        workspace(value) { workspace = value; render(); },
        async respond(index, value, ok = true) { requests[index].resolve({ ok, json: async () => value }); await tick(); render(); },
        async reject(index) { requests[index].reject(new Error('Synthetic network failure')); await tick(); render(); },
        submit(formValue) { return form().props.onSubmit({ preventDefault() {}, currentTarget: formValue }); },
        busy() { return find(node => node.type === 'button' && node.props.type === 'submit')?.props.disabled; },
        text() {
            render(); const text = [];
            walk(tree, node => { for (const child of node.props.children.flat(Infinity)) if (typeof child === 'string') text.push(child); });
            return text.join(' ');
        },
        unmount() { mounted = false; cleanups.forEach(fn => fn?.()); },
        lateWrites: () => lateWrites,
    };
}

test('account form appears only for a profile matching the current workspace identity', async () => {
    const h = harness(); h.open();
    assert.equal(h.form(), null);
    await h.respond(0, VIEWER);
    assert.equal(h.form(), null);
    assert.match(h.text(), /account changed.*Reload/i);
    h.close(); h.open(); await h.respond(1, OWNER);
    assert.equal(h.find(node => node.props.name === 'accountId').props.value, OWNER.accountId);
    assert.equal(h.find(node => node.props.id === 'account-username').props.value, 'owner');
    h.unmount();
});

test('password request binds the validated profile and ignores duplicate submission', async () => {
    const h = harness(); h.open(); await h.respond(0, OWNER);
    const form = h.makeForm(); form.values.accountId = VIEWER.accountId;
    const first = h.submit(form); const second = h.submit(form);
    assert.equal(h.requests.length, 2);
    assert.equal(new URLSearchParams(h.requests[1].options.body).get('accountId'), OWNER.accountId);
    assert.equal(h.busy(), true);
    await h.respond(1, { message: 'Password updated.' });
    await Promise.all([first, second]);
    assert.equal(form.resets, 1); assert.equal(h.busy(), false);
    assert.match(h.text(), /Password updated/); h.unmount();
});

test('changed workspace hides the old form immediately and rejects a late old profile response', async () => {
    const h = harness(); h.open();
    h.workspace(VIEWER);
    assert.equal(h.form(), null); assert.equal(h.requests.length, 2);
    await h.respond(0, OWNER);
    assert.equal(h.form(), null);
    await h.respond(1, VIEWER);
    assert.equal(h.find(node => node.props.name === 'accountId').props.value, VIEWER.accountId);
    assert.equal(h.find(node => node.props.id === 'account-username').props.value, 'viewer');
    h.unmount();
});

test('a closed dialog password response cannot reset or report into a reopened active form', async () => {
    const h = harness(); h.open(); await h.respond(0, OWNER);
    const oldForm = h.makeForm(); const oldSubmit = h.submit(oldForm);
    h.close(); h.open(); await h.respond(2, OWNER);
    const newForm = h.makeForm(); const newSubmit = h.submit(newForm);
    assert.equal(h.busy(), true);
    await h.respond(1, { message: 'OLD SUCCESS MUST NOT APPEAR' }); await oldSubmit;
    assert.equal(oldForm.resets, 0);
    assert.equal(h.busy(), true);
    assert.doesNotMatch(h.text(), /OLD SUCCESS/);
    await h.respond(3, { message: 'The current password is incorrect.' }, false); await newSubmit;
    assert.equal(newForm.resets, 0); assert.equal(h.busy(), false);
    assert.match(h.text(), /current password is incorrect/); h.unmount();
});

test('missing workspace identity removes the bound form and blocks its old submit callback', async () => {
    const h = harness(); h.open(); await h.respond(0, OWNER);
    const callback = h.form().props.onSubmit, form = h.makeForm();
    h.workspace(null);
    assert.equal(h.form(), null); assert.match(h.text(), /sign in again/i);
    await callback({ preventDefault() {}, currentTarget: form });
    assert.equal(h.requests.length, 1); h.unmount();
});

test('unmounted account dialog ignores late password completion', async () => {
    const h = harness(); h.open(); await h.respond(0, OWNER);
    const form = h.makeForm(); const submit = h.submit(form); h.unmount();
    h.requests[1].resolve({ ok: true, json: async () => ({ message: 'ignored' }) });
    await submit;
    assert.equal(form.resets, 0); assert.equal(h.lateWrites(), 0);
});
