const test = require('node:test');
const assert = require('node:assert/strict');
const { loadActualModule, mountActualComponent, nodes, findNode } = require('./helpers/actualModuleHarness.cjs');

const react = {
    createElement: (type, attrs, ...children) => ({ type, attrs: attrs || {}, children }),
    Suspense: 'Suspense',
};
const routes = new Proxy({}, { get: (_, key) => key === '__esModule' ? false : String(key) });
const routerPaths = loadActualModule('router/routerPaths.tsx', {
    react, 'stremio/routes': routes, './getBackFallback': loadActualModule('router/getBackFallback.ts'),
}).default;
const catalogA = '/discover/https%3A%2F%2Fa.example%2Fmanifest.json/movie/popular';
const catalogB = '/discover/https%3A%2F%2Fb.example%2Fmanifest.json/movie/top';
const catalogC = '/discover/https%3A%2F%2Fc.example%2Fmanifest.json/anime/airing';

function summaries(tree) {
    return nodes(tree).filter((node) => node.type === 'RRoutes').map((node) => {
        const route = findNode(node, (child) => child.type === 'RRoute');
        return { path: node.attrs.location.pathname, key: node.attrs.location.key,
            pattern: route.attrs.path, focused: route.attrs.element.attrs.focused };
    });
}

function fixture(initialPath = catalogA, { reducedMotion = false } = {}) {
    let location = { pathname: initialPath, search: '', hash: '', state: null, key: 'initial' };
    let navigationType = 'POP';
    const pending = [];
    const render = mountActualComponent('router/Routes.tsx', {
        'react-dom': { flushSync: (fn) => fn() },
        'react-router': {
            Routes: 'RRoutes', Route: 'RRoute', useLocation: () => location,
            useNavigate: () => () => assert.fail('unexpected auth navigation'),
            useNavigationType: () => navigationType, matchPath: require('react-router').matchPath,
        },
        'stremio/common': { useProfile: () => ({ auth: null }) },
        'stremio/common/Platform/device': { supportsViewTransitions: true },
        'stremio/common/useWorkspaceAccess': () => ({ accountId: 'owned-fixture' }),
        './Route': 'RouteContent', './routerPaths': routerPaths,
    }, {
        document: { startViewTransition(update) {
            pending.push(update);
            return { ready: Promise.resolve() };
        } },
        window: { matchMedia: () => ({ matches: reducedMotion }) },
    });
    render();
    render();
    return {
        pending,
        render: () => summaries(render()),
        navigate(pathname, key, search = '') {
            navigationType = 'PUSH';
            location = { pathname, search, hash: '', state: null, key };
            return summaries(render());
        },
        finish(index = pending.length - 1) {
            pending[index]();
            return summaries(render());
        },
    };
}

// Feed the route's real activity result into the real BottomSheet component.
// Its close callback, rather than an assertion about a boolean alone, proves
// the user-visible filter overlay remains open or closes on actual departure.
function sheetCloseCount(nextActive) {
    let active = true, close = 0;
    const frames = [], reset = () => {};
    const render = mountActualComponent('components/BottomSheet/BottomSheet.tsx', {
        'stremio-router': { Modal: 'Modal', useModalsContainer: () => null },
        'stremio/common/useRouteFocused': { __esModule: true, default: () => active, useRouteActive: () => active },
        'stremio/common/useOrientation': () => 'portrait',
        './useSheetDrag': () => ({ offset: 0, dragging: false, reset }),
    }, {
        HTMLElement: class HTMLElement {},
        requestAnimationFrame: (fn) => { frames.push(fn); return frames.length; },
        window: {
            cancelAnimationFrame() {}, setTimeout() { return 1; }, clearTimeout() {},
            addEventListener() {}, removeEventListener() {},
        },
    });
    const props = { show: true, onCloseRequest() { close += 1; }, children: 'Owned filter content' };
    render(props);
    render(props);
    frames.splice(0).forEach((fn) => fn());
    render(props);
    active = nextActive;
    render(props);
    render.unmount();
    return close;
}

test('Discover catalog changes keep the open filter sheet active during a pending transition', () => {
    const h = fixture(), rows = h.navigate(catalogB, 'b');
    assert.equal(sheetCloseCount(rows.at(-1).focused), 0);
    assert.equal(rows.at(-1).focused, true);
    assert.equal(h.finish().at(-1).key, 'b');
});

test('Discover query changes keep the open filter sheet active', () => {
    const h = fixture(), rows = h.navigate(catalogA, 'genre', '?genre=Drama');
    assert.equal(sheetCloseCount(rows.at(-1).focused), 0);
    assert.equal(rows.at(-1).focused, true);
});

test('rapid Discover changes retain one active view and ignore stale transition callbacks', () => {
    const h = fixture();
    const b = h.navigate(catalogB, 'b'), c = h.navigate(catalogC, 'c');
    assert.equal(h.finish(1).at(-1).key, 'c');
    h.finish(0);
    assert.equal(h.render().at(-1).key, 'c');
    assert.equal(b.filter((row) => row.focused).length, 1);
    assert.equal(c.filter((row) => row.focused).length, 1);
});

test('actual route departure still closes the filter sheet and never exposes two active views', () => {
    const h = fixture(), rows = h.navigate('/detail/movie/tt-owned', 'details');
    assert.equal(rows.filter((row) => row.focused).length, 0);
    assert.equal(sheetCloseCount(rows.at(-1).focused), 1);
    assert.equal(h.finish().filter((row) => row.focused).length, 1);
});

test('cached Discover stays inactive while a higher Details view is leaving', () => {
    const h = fixture();
    h.navigate('/detail/movie/tt-owned', 'details');
    h.finish();
    const rows = h.navigate(catalogB, 'back');
    assert.equal(rows.filter((row) => row.focused).length, 0);
    assert.equal(h.finish().filter((row) => row.focused).length, 1);
});

test('Details identity changes immediately deactivate the route for pending-autoplay cancellation', () => {
    const h = fixture('/detail/series/tt-a/tt-a:1:1');
    assert.equal(h.navigate('/detail/series/tt-b/tt-b:1:1', 'details-b').at(-1).focused, false);
});

test('Player stream identity changes immediately deactivate the route', () => {
    const h = fixture('/player/stream-a');
    assert.equal(h.navigate('/player/stream-b', 'player-b').at(-1).focused, false);
});

test('reduced-motion Discover navigation never creates a false route departure', () => {
    const h = fixture(catalogA, { reducedMotion: true });
    const rows = h.navigate(catalogB, 'b');
    assert.equal(h.pending.length, 0);
    assert.equal(rows.at(-1).focused, true);
    assert.equal(h.render().at(-1).key, 'b');
});
