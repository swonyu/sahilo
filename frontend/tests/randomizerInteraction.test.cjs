const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
const source = babel.transformSync(fs.readFileSync(process.env.RANDOMIZER_COMPONENT || require.resolve('../src/routes/Board/SurpriseMe.js'), 'utf8'), {
    configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')],
}).code;
const policy = require('../src/routes/Board/discoveryPolicy');
const title = (id, extra = {}) => ({ id, name: id, type: 'movie', imdbRating: '8.2', ...extra });
const nodes = (value) => Array.isArray(value) ? value.flatMap(nodes) : value && typeof value === 'object' ? [value, ...nodes(value.children)] : [];
const text = (value) => Array.isArray(value) ? value.map(text).join('') : value && typeof value === 'object' ? text(value.children) : value || '';
function harness(pool, language = 'en') {
    const slots = [], navigations = [];
    let cursor = 0, tree;
    const module = { exports: {} };
    vm.runInNewContext(source, { module, require(name) {
        if (name.endsWith('/artworkFallback')) return require('../src/common/artworkFallback');
        if (name === 'react') return {
            createElement: (type, attrs, ...children) => ({ type, attrs: attrs || {}, children }),
            useRef(initial) { const index = cursor++; if (!(index in slots)) slots[index] = { current: initial }; return slots[index]; },
            useState(initial) { const index = cursor++; if (!(index in slots)) slots[index] = initial; return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }]; },
        };
        if (name === 'react-i18next') return { useTranslation: () => ({ i18n: { language } }) };
        if (name === 'stremio/components') return { Image: 'Image' };
        if (name === 'stremio-router') return { useNavigateWithOrigin: () => ({ navigateWithOrigin: href => navigations.push(href) }) };
        if (name === './SurpriseMe.less') return new Proxy({}, { get: (_, key) => key });
        if (name === './discoveryPolicy') return { ...policy, pickRandom: (items, previous) => policy.pickRandom(items, previous, () => 0) };
        if (name === './discoveryCopy') return require('../src/routes/Board/discoveryCopy');
        return require(name);
    } });
    const render = (nextPool = pool) => { pool = nextPool; cursor = 0; tree = module.exports({ pool, sections: [], loading: false, failures: 0, onRetry() {} }); return tree; };
    render();
    return { navigations, render, get tree() { return tree; },
        button: () => nodes(tree).find(node => node.type === 'button'),
        details: () => nodes(tree).find(node => node.type === 'a'),
        status: () => text(nodes(tree).find(node => node.attrs.role === 'status')),
        press() { this.button().attrs.onClick(); render(); },
    };
}
test('repeated native button activation changes the Home suggestion; navigation is only deliberate details', () => {
    const h = harness([title('tt1'), title('tt2'), title('tt3')]);
    const seen = [];
    for (let i = 0; i < 12; i++) {
        assert.equal(h.button().attrs.type, 'button');
        assert.equal(h.button().attrs.tabIndex, 0, 'Gamepad selector must include Surprise me');
        assert.equal(h.button().attrs.disabled, false);
        h.press();
        assert.equal(h.details().attrs.tabIndex, 0, 'Gamepad selector must include Details');
        const href = h.details().attrs.href;
        assert.notEqual(href, seen.at(-1)); seen.push(href);
        assert.match(h.status(), new RegExp(`Suggestion ${i + 1}:`));
        assert.deepEqual(h.navigations, []);
    }
    let prevented = false;
    h.details().attrs.onClick({ button: 0, preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.deepEqual(h.navigations, [seen.at(-1)]);
    h.details().attrs.onClick({ button: 0, ctrlKey: true, preventDefault() { assert.fail('modified click must retain native link behavior'); } });
    assert.equal(h.navigations.length, 1);
});
test('empty or ineligible pool disables selection and explains why without a details link', () => {
    for (const pool of [[], [title('tt1', { imdbRating: '7.5' })]]) {
        const h = harness(pool);
        assert.equal(h.button().attrs.disabled, true);
        assert.equal(h.details(), undefined);
        assert.match(h.status(), /No titles/);
    }
});
test('single unique title remains usable and explicitly explains limited choice', () => {
    const first = title('tt1');
    const h = harness([first, { ...first }]);
    h.press(); assert.match(h.status(), /Only one matching title/);
    h.press(); assert.match(h.status(), /Suggestion 2:/);
    assert.equal(h.details().attrs.href, '#/detail/movie/tt1');
    assert.deepEqual(h.navigations, []);
    h.render([]);
    assert.equal(h.details(), undefined);
    assert.match(h.status(), /No titles/);
});
test('Arabic selection announces in an atomic polite region and preserves RTL and details name', () => {
    const h = harness([title('tt1', { name: 'عنوان عربي' }), title('tt2')], 'ar-SA');
    h.press();
    assert.equal(h.tree.attrs.dir, 'rtl');
    assert.match(h.status(), /الاقتراح 1: عنوان عربي/);
    const status = nodes(h.tree).find(node => node.attrs.role === 'status');
    assert.equal(status.attrs['aria-live'], 'polite');
    assert.equal(status.attrs['aria-atomic'], 'true');
    assert.match(h.details().attrs['aria-label'], /عنوان عربي/);
    assert.match(text(h.details()), /فتح التفاصيل/);
});
test('rapid repeated activations before render still exclude the last picked identity', () => {
    const h = harness([title('tt1'), title('tt2')]);
    const activate = h.button().attrs.onClick;
    activate(); activate(); h.render();
    assert.equal(h.details().attrs.href, '#/detail/movie/tt2');
    assert.match(h.status(), /Suggestion 2:/);
    assert.deepEqual(h.navigations, []);
});
