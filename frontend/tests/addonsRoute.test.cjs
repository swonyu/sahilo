const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
const filename = require.resolve('../src/routes/Addons/index.js');
const source = babel.transformSync(fs.readFileSync(process.env.ADDONS_ROUTE_SOURCE || filename, 'utf8'), {
    configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')], filename,
}).code;

function harness({ website = true, initial = null } = {}) {
    let access = initial, cursor = 0, effects = [], updates = 0, requests = 0, resolve, reject;
    const slots = [], navigations = [], Addons = () => null;
    const pending = new Promise((yes, no) => { resolve = yes; reject = no; });
    pending.catch(() => {}); // A baseline with no request subscriber must not leak a fixture rejection.
    const navigate = (...args) => navigations.push(args);
    const react = {
        createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
        useState(value) {
            const i = cursor++;
            if (!(i in slots)) slots[i] = { value };
            return [slots[i].value, next => { updates++; slots[i].value = next; }];
        },
        useEffect(fn, deps) {
            const i = cursor++, old = slots[i];
            if (!old || deps.some((value, n) => value !== old.deps[n])) effects.push(() => {
                old?.cleanup?.(); slots[i] = { deps, cleanup: fn() };
            });
        },
    };
    const mod = { exports: {} };
    vm.runInNewContext(source, { module: mod, require(name) {
        if (name === 'react') return react;
        if (name === 'react-i18next') return { useTranslation: () => ({ t: (_key, options) => options.defaultValue }) };
        if (name === 'react-router') return { useNavigate: () => navigate };
        if (name === './Addons') return Addons;
        if (name === 'stremio/common/useWorkspaceAccess') return { default: () => access };
        if (name === 'stremio/core/accountStorage') return { isWebsiteAccount: () => website };
        if (name === 'stremio/common/addonsAccess') return require('../src/common/addonsAccess');
        if (name === 'stremio/common/workspaceAccessRequest') return {
            getWorkspaceAccess() { requests++; return pending; },
        };
        throw new Error(`Unexpected dependency: ${name}`);
    } }, { filename });
    const render = () => { cursor = 0; effects = []; const tree = mod.exports(); effects.forEach(fn => fn()); return tree; };
    return { render, navigations, Addons, get requests() { return requests; }, get updates() { return updates; },
        async settle(value, failed = false) { access = value; if (failed) reject(new Error('network')); else resolve(value); await Promise.resolve(); return render(); },
        setAccess(value) { access = value; return render(); },
        dispose() { slots.forEach(slot => slot?.cleanup?.()); },
        async resolveAfterUnmount(value) { resolve(value); await Promise.resolve(); },
    };
}

test('cold owner route waits for access instead of redirecting Home', async () => {
    const h = harness();
    assert.equal(h.render().props.role, 'status');
    assert.equal(h.navigations.length, 0);
    assert.equal(h.requests, 1);
    assert.equal((await h.settle({ atlas: true })).type, h.Addons);
    assert.equal(h.navigations.length, 0); h.dispose();
});

for (const [label, value, failed] of [['viewer', { atlas: false }, false], ['unavailable', null, false], ['rejected', null, true]]) {
    test(`${label} access closes the pending route without rendering Addons`, async () => {
        const h = harness(); h.render();
        assert.equal(await h.settle(value, failed), null);
        assert.equal(h.navigations.length, 1);
        assert.equal(h.navigations[0][0], '/');
        assert.equal(h.navigations[0][1].replace, true); h.dispose();
    });
}

test('cached owner permission is removed immediately when the hook reports a viewer', () => {
    const h = harness({ initial: { atlas: true } });
    assert.equal(h.render().type, h.Addons);
    assert.equal(h.setAccess({ atlas: false }), null);
    assert.equal(h.navigations.length, 1); h.dispose();
});

test('unmounted pending route ignores settlement and personal accounts need no website check', async () => {
    const pending = harness(); pending.render(); pending.dispose();
    await pending.resolveAfterUnmount({ atlas: true }); assert.equal(pending.updates, 0);
    const personal = harness({ website: false });
    assert.equal(personal.render().type, personal.Addons);
    assert.equal(personal.requests, 0); assert.equal(personal.navigations.length, 0); personal.dispose();
});
