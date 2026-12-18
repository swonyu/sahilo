const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Run the production Discover component and scroll hook. Only browser geometry,
// core data and surrounding views are controlled; no application logic is copied.
function fixture({ mobile = false, active = true, next = true, epg = false, observer = true,
    height = 500, scrollHeight = 1200 } = {}) {
    const slots = [], effects = [], listeners = new Map(), observers = [], navigation = [];
    const geometry = { clientWidth: 600, clientHeight: height, scrollHeight, scrollTop: 0 };
    let cursor = 0, tree, loads = 0, activeRoute = active, isMobile = mobile, hasNext = next, isEpg = epg;
    let params = { type: 'movie', transportUrl: 'https://owned.invalid/manifest.json', catalogId: 'first' };
    let query = new URLSearchParams(), selection = { request: { base: params.transportUrl, path: { type: 'movie', id: 'first' } } };
    const entries = count => Array.from({ length: count }, (_, i) => ({
        id: 'owned-' + i, type: 'movie', name: 'Owned title ' + i, links: [], trailerStreams: [],
        deepLinks: { metaDetailsStreams: '#/detail/movie/owned-' + i },
    }));
    let catalog = { installed: true, content: { type: 'Ready', content: entries(20) } };
    const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
    const React = {
        Fragment: 'Fragment',
        createElement(type, attrs, ...children) {
            if (type === 'div' && attrs?.ref && String(attrs.className).includes('meta-items-container')) attrs.ref.current = geometry;
            return { type, attrs: attrs || {}, children };
        },
        useRef(initial) { return slots[cursor++] ??= { current: initial }; },
        useState(initial) {
            const i = cursor++;
            if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
            return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
        },
        useMemo(fn, deps) {
            const i = cursor++;
            if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { deps, value: fn() };
            return slots[i].value;
        },
        useCallback(fn, deps) { return React.useMemo(() => fn, deps); },
        useEffect(fn, deps) {
            const i = cursor++;
            if (!slots[i] || !same(slots[i].deps, deps)) effects.push(() => {
                slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: fn() };
            });
        },
        useLayoutEffect(fn, deps) { React.useEffect(fn, deps); },
    };
    const window = {
        addEventListener(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn); },
        removeEventListener(name, fn) { listeners.get(name)?.delete(fn); },
        location: { reload() { throw Error('unexpected reload'); } },
    };
    class ResizeObserver {
        constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this); }
        observe(target) { assert.equal(target, geometry); }
        disconnect() { this.disconnected = true; }
    }
    const nil = () => {}, loadNextPage = () => { loads++; };
    const load = (relative, mocks) => {
        const filename = path.resolve(__dirname, '../src', relative);
        const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
            fileName: filename.replace(/\.js$/, '.tsx'),
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
        }).outputText;
        const module = { exports: {} };
        vm.runInNewContext(code, { module, exports: module.exports, URLSearchParams, window,
            ...(observer ? { ResizeObserver } : {}),
            require(name) {
                if (Object.hasOwn(mocks, name)) return mocks[name];
                if (name.endsWith('.less') || name === './styles') return new Proxy({}, { get: (_, key) => key });
                throw Error('Uncontrolled Discover fixture dependency: ' + name);
            } }, { filename });
        return module.exports.default ?? module.exports;
    };
    const useOnScrollToBottom = load('common/useOnScrollToBottom.js', { react: React });
    const navigateWithOrigin = href => navigation.push(href);
    const profile = { addons: [], settings: {} };
    const Discover = load('routes/Discover/Discover.js', {
        react: React, 'react-i18next': { useTranslation: () => ({ t: key => key }) },
        'react-router': { useParams: () => params,
            useLocation: () => ({ key: JSON.stringify([params, query.toString()]), pathname: '/discover', search: query.size ? '?' + query : '' }) },
        // Keep pagination/preview lifecycle isolated; browse-memory restoration has its own DOM controller tests.
        'stremio/common/useBrowseMemory': nil,
        'stremio/common/browseRouteIdentity': require('../src/common/browseRouteIdentity'),
        'stremio/core/accountStorage': { getActiveAccountId: () => 'pagination-fixture', isWebsiteGuest: () => false },
        'react-router-dom': { useSearchParams: () => [query, nil] },
        classnames: (...values) => values.filter(v => typeof v === 'string').join(' '),
        '@stremio/stremio-icons/react': { default: 'Icon' },
        'stremio/core': { useCore: () => ({ transport: { dispatch: nil } }) },
        'stremio/common': { CONSTANTS: { CATALOG_PAGE_SIZE: 10 },
            useBinaryState(initial) {
                const [value, setValue] = React.useState(initial);
                const open = React.useCallback(() => setValue(true), []);
                const close = React.useCallback(() => setValue(false), []);
                return [value, open, close];
            },
            useMediaQuery: () => isMobile, useOnScrollToBottom,
            withCoreSuspender: component => component, useProfile: () => profile },
        'stremio/common/EPG': { parseEpgDate: () => null, epgDateKey: () => '' },
        'stremio/common/getMetaDetailsHref': { default: links => links?.metaDetailsStreams ?? null },
        'stremio/common/useRouteFocused': { useRouteActive: () => activeRoute },
        'stremio-router': { useNavigateWithOrigin: () => ({ navigateWithOrigin }) },
        'stremio/components': Object.fromEntries(['AddonDetailsModal', 'Button', 'DelayedRenderer', 'Image',
            'MainNavBars', 'MetaItem', 'MetaPreview', 'ModalDialog', 'MultiselectMenu'].map(name => [name, name])),
        'stremio/components/WatchCategoryNav/WatchCategoryNav': 'WatchCategoryNav',
        'stremio/common/watchCategories': { getWatchCategoryLinks: () => [], watchCategoryForRequest: () => null },
        'stremio/components/MetaPreviewSheet': { default: 'MetaPreviewSheet' },
        './catalogContext': { contextualizeGenreLinks: () => [], unrepresentedCatalogFilters: () => [], clearCatalogFilter: nil },
        './DiscoveryTools/DiscoveryTools': 'DiscoveryTools',
        './useDiscover': () => [{ catalog, selected: selection,
            selectable: { catalogs: [{ selected: true, isEpgGuide: isEpg }], types: [], extra: [] } }, loadNextPage],
        './useSelectableInputs': () => [[{ options: [] }, { options: [] }], hasNext],
        './FiltersSheet': { default: 'FiltersSheet' }, './Guide': { default: 'Guide' },
        './Guide/DaySelector': { default: 'DaySelector' }, './Guide/ProgramPreview': { default: 'ProgramPreview' },
        './useLiveTvGuide': { default: () => ({ channels: [], programs: {}, now: new Date() }) },
    });
    const nodes = node => Array.isArray(node) ? node.flatMap(nodes)
        : node && typeof node === 'object' ? [node, ...nodes(node.children)] : [];
    const find = predicate => {
        const result = nodes(tree).find(predicate); assert.ok(result, 'expected rendered component'); return result;
    };
    const render = () => { cursor = 0; effects.length = 0; tree = Discover(); effects.splice(0).forEach(fn => fn()); return tree; };
    const resize = dimensions => {
        Object.assign(geometry, dimensions);
        for (const fn of Array.from(listeners.get('resize') || [])) fn();
        for (const item of observers) if (!item.disconnected) item.callback();
    };
    render(); render();
    return {
        geometry, observers, navigation, loads: () => loads, render, resize, find,
        modelSelection: () => selection,
        changeRouteOnly(value) { params = { ...params, ...value }; render(); render(); },
        changeQueryOnly(value) { query = new URLSearchParams(value); render(); render(); },
        scroll() { find(node => typeof node.attrs.onScroll === 'function').attrs.onScroll({ currentTarget: geometry, target: geometry }); },
        setActive(value) { activeRoute = value; render(); render(); },
        setMobile(value) { isMobile = value; render(); render(); },
        setNext(value) { hasNext = value; render(); render(); },
        updateItems(count, contentHeight = geometry.scrollHeight) {
            geometry.scrollHeight = contentHeight; catalog = { ...catalog, content: { type: 'Ready', content: entries(count) } }; render(); render();
        },
        changeCatalog(id) {
            params = { ...params, catalogId: id };
            selection = { request: { base: params.transportUrl, path: { type: 'movie', id } } };
            catalog = { ...catalog, content: { ...catalog.content } }; render(); render();
        },
        show() { find(node => node.type === 'MetaPreview').attrs.show.onClick({ preventDefault() {} }); render(); render(); },
        exit() { find(node => node.type === 'MetaPreviewSheet').attrs.onExited(); },
        unmount() { for (const slot of slots) slot?.cleanup?.(); },
    };
}

test('Discover fills newly available space after a viewport grows without a scroll event', () => {
    const h = fixture(); assert.equal(h.loads(), 0);
    h.resize({ clientHeight: 1300 }); assert.equal(h.loads(), 1);
    h.resize({ clientHeight: 1300 }); assert.equal(h.loads(), 1, 'identical observer events must not request duplicate pages');
    h.unmount();
});
test('Discover handles a width reflow and the window-resize fallback', () => {
    for (const observer of [true, false]) {
        const h = fixture({ observer }); h.resize({ clientWidth: 1000, scrollHeight: 600 });
        assert.equal(h.loads(), 1); h.unmount();
    }
});
test('initial underfill and a short next page each request once even if geometry stays unchanged', () => {
    const h = fixture({ scrollHeight: 600 });
    assert.equal(h.loads(), 1);
    h.resize({}); h.render(); assert.equal(h.loads(), 1);
    h.updateItems(22); assert.equal(h.loads(), 2);
    h.resize({}); assert.equal(h.loads(), 2); h.unmount();
});
test('a different catalogue with matching geometry gets its own pagination request', () => {
    const h = fixture({ scrollHeight: 600 });
    assert.equal(h.loads(), 1); h.changeCatalog('second'); assert.equal(h.loads(), 2); h.unmount();
});
test('inactive, EPG and exhausted catalogues do not load from viewport changes', () => {
    for (const config of [{ active: false }, { epg: true }, { next: false }]) {
        const h = fixture({ ...config, scrollHeight: 600 });
        h.resize({ clientHeight: 1400 }); assert.equal(h.loads(), 0); h.unmount();
    }
});
test('leaving Discover cancels observer callbacks and resuming measures the visible container', () => {
    const h = fixture(), queued = h.observers.map(item => item.callback);
    h.setActive(false); h.geometry.clientHeight = 1300; queued.forEach(callback => callback());
    assert.equal(h.loads(), 0); h.setActive(true); assert.equal(h.loads(), 1); h.unmount();
});
test('manual scroll remains bounded until new data or geometry permits the next page', () => {
    const h = fixture(); h.geometry.scrollTop = 500; h.scroll(); h.scroll();
    assert.equal(h.loads(), 1); h.updateItems(40, 1800); h.geometry.scrollTop = 1200; h.scroll(); h.scroll();
    assert.equal(h.loads(), 2); h.unmount();
});
test('ordinary mobile Show navigates exactly once after its sheet exits', () => {
    const h = fixture({ mobile: true }); h.show(); assert.deepEqual(h.navigation, []);
    h.exit(); h.exit(); assert.deepEqual(h.navigation, ['#/detail/movie/owned-0']); h.unmount();
});
test('leaving a cached Discover cancels its queued mobile preview navigation', () => {
    const h = fixture({ mobile: true }); h.show(); h.setActive(false); h.exit();
    assert.deepEqual(h.navigation, []); h.setActive(true); h.exit(); assert.deepEqual(h.navigation, []); h.unmount();
});
test('changing catalogue or leaving phone layout cancels a queued preview destination', () => {
    for (const change of [h => h.changeCatalog('second'), h => h.setMobile(false)]) {
        const h = fixture({ mobile: true }); h.show(); change(h); h.exit();
        assert.deepEqual(h.navigation, []); h.unmount();
    }
});
test('dismissing a preview without Show never opens a title', () => {
    const h = fixture({ mobile: true }); h.exit(); assert.deepEqual(h.navigation, []); h.unmount();
});

test('a URL catalogue change cancels Show before the asynchronous model selection updates', () => {
    const h = fixture({ mobile: true }), previousModel = h.modelSelection();
    h.show(); h.changeRouteOnly({ catalogId: 'second' });
    assert.equal(h.modelSelection(), previousModel, 'The old core selection deliberately remains visible');
    h.exit(); assert.deepEqual(h.navigation, []); h.unmount();
});
test('a URL filter change cancels Show while the model still contains its previous catalogue', () => {
    const h = fixture({ mobile: true }), previousModel = h.modelSelection();
    h.show(); h.changeQueryOnly('genre=Drama');
    assert.equal(h.modelSelection(), previousModel, 'No core update may be needed to cancel stale navigation');
    h.exit(); assert.deepEqual(h.navigation, []); h.unmount();
});
test('equivalent URL objects retain ordinary Show until the sheet exits', () => {
    const h = fixture({ mobile: true });
    h.show(); h.changeRouteOnly({ catalogId: 'first' }); h.changeQueryOnly('');
    h.exit(); assert.deepEqual(h.navigation, ['#/detail/movie/owned-0']); h.unmount();
});


test('Discover keeps the selected title across phone/desktop resize and a refreshed catalogue', () => {
    const h = fixture();
    const card = h.find(node => node.type === 'MetaItem' && node.attrs['data-index'] === 7);
    h.find(node => typeof node.attrs.onFocusCapture === 'function').attrs.onFocusCapture({ target: {
        dataset: { index: '7', browseKey: card.attrs['data-browse-key'] },
    } });
    h.render(); h.render();
    const selectedHref = () => h.find(node => node.type === 'MetaPreview').attrs.show.href;
    assert.equal(selectedHref(), '#/detail/movie/owned-7');
    h.setMobile(true);
    assert.equal(selectedHref(), '#/detail/movie/owned-7');
    h.updateItems(40);
    assert.equal(selectedHref(), '#/detail/movie/owned-7');
    h.setMobile(false);
    assert.equal(selectedHref(), '#/detail/movie/owned-7');
    h.unmount();
});
