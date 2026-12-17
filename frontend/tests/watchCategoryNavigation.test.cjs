// Streamio category return-navigation regressions, 2026. GPL-2.0; see frontend/LICENSE.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '../src');
const walk = node => !node || typeof node !== 'object' ? [] : [node, ...(node.props?.children ?? []).flat(Infinity).flatMap(walk)];

function fixture({ type = 'movie', query = '', inherited = false } = {}) {
    let location = { pathname: '/', search: '?home=1', key: 'home', state: inherited ? { from: '/search?search=older' } : null };
    const navigations = [];
    const navigate = (target, options = {}) => {
        navigations.push({ target, options });
        assert.equal(typeof target, 'string');
        const parsed = new URL(target, 'https://owned-fixture.invalid');
        location = { pathname: parsed.pathname, search: parsed.search, key: 'next-' + navigations.length, state: options.state ?? null };
    };
    const router = { useLocation: () => location, useNavigate: () => navigate };
    const react = { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }), useCallback: fn => fn };
    function load(relative, dependencies = {}) {
        const filename = path.join(root, relative);
        const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
            fileName: filename.replace(/\.js$/, '.tsx'), compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React },
        }).outputText;
        const module = { exports: {} };
        vm.runInNewContext(code, { module, exports: module.exports, URL, window: { history: { state: { idx: 1 } } }, require(name) {
            if (Object.hasOwn(dependencies, name)) return dependencies[name];
            if (name === 'react') return react;
            if (name === 'react-router' || name === 'react-router-dom') return router;
            if (name.endsWith('.less')) return new Proxy({}, { get: (_, key) => key });
            if (name === 'classnames' || name === 'prop-types') return require(name);
            throw Error('Unexpected category fixture dependency: ' + name);
        } }, { filename });
        return module.exports.default ?? module.exports;
    }
    const toPath = load('router/toPath.ts');
    const useOrigin = load('router/useNavigateWithOrigin.ts', { './toPath': { default: toPath } });
    const useBack = load('router/useGoBack.ts', { './getBackFallback': { default: () => '/' } });
    const Nav = load('components/WatchCategoryNav/WatchCategoryNav.js', {
        'react-i18next': { useTranslation: () => ({ i18n: { language: 'en' } }) },
        'stremio-router': { useNavigateWithOrigin: useOrigin },
        'stremio-router/toPath': { default: toPath },
    });
    const href = '#/discover/' + [ 'https://owned-fixture.invalid/manifest.json', type, 'top' ].map(encodeURIComponent).join('/') + query;
    const tree = Nav({ links: [{ id: type, label: type, href }], active: null, compact: false });
    const link = walk(tree).find(node => node.type === 'a');
    function click(modifiers = {}) {
        let prevented = false;
        link.props.onClick({ button: 0, ...modifiers, preventDefault() { prevented = true; } });
        return prevented;
    }
    return { link, href, click, navigations, location: () => location,
        openDetails: () => useOrigin().navigateWithOrigin('#/detail/' + type + '/owned-title'),
        back: () => useBack(useOrigin().getStoredOrigin())(),
    };
}

for (const type of ['movie', 'series', 'anime']) {
    test(type + ' Home category journey returns from details to its catalogue', () => {
        const h = fixture({ type });
        assert.equal(h.click(), true);
        assert.equal(h.location().pathname, h.href.slice(1));
        h.openDetails();
        h.back();
        assert.equal(h.location().pathname + h.location().search, h.href.slice(1));
    });
}

test('category entry clears inherited origins and keeps the exact filter query on return', () => {
    const h = fixture({ type: 'anime', query: '?genre=Mystery&sort=popular', inherited: true });
    h.click();
    assert.equal(h.location().state, null);
    h.openDetails();
    h.back();
    assert.equal(h.location().pathname + h.location().search, h.href.slice(1));
});

test('modified and non-primary category clicks keep native link behavior', () => {
    for (const modifiers of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { button: 1 }, { button: 2 }]) {
        const h = fixture();
        assert.equal(h.click(modifiers), false);
        assert.equal(h.navigations.length, 0);
        assert.equal(h.link.props.href, h.href);
    }
});

test('an already prevented category activation does not navigate again', () => {
    const h = fixture();
    assert.equal(h.click({ defaultPrevented: true }), false);
    assert.equal(h.navigations.length, 0);
});

test('ordinary category activation creates one navigation and preserves the original native href', () => {
    const h = fixture({ query: '?genre=%D8%A3%D9%86%D9%85%D9%8A' });
    assert.equal(h.click(), true);
    assert.equal(h.navigations.length, 1);
    assert.equal(h.link.props.href, h.href);
    assert.equal(h.location().pathname + h.location().search, h.href.slice(1));
});
