// Streamio catalogue-context regressions, 2026. GPL-2.0; see frontend/LICENSE.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const src = path.resolve(__dirname, '../src');
const base = 'https://anime.example/manifest.json';
const other = 'https://general.example/manifest.json';
const href = (transport, type, catalog, query = '') => '#/discover/' +
    [transport, type, catalog].map(encodeURIComponent).join('/') + query;
const protocol = value => 'stremio://' + value.slice(1);
const walk = node => !node || typeof node !== 'object' ? [] :
    [node, ...(node.props?.children || []).flat(Infinity).flatMap(walk)];

function preview({ type = 'series', genre = 'Mystery', options, links, mobile = false, transport = base, catalog = 'seasonal', query = '', extra } = {}) {
    let queryParams = new URLSearchParams(query);
    const setQueryParams = (next) => { queryParams = new URLSearchParams(typeof next === 'function' ? next(queryParams) : next); };
    const noop = () => {};
    // Static link/filter output does not commit effects. Actual route and sheet
    // lifecycles are exercised by discoverPaginationLifecycle.test.cjs.
    const React = {
        createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
        Fragment: Symbol('Fragment'), useMemo: fn => fn(), useCallback: fn => fn,
        useState: initial => [typeof initial === 'function' ? initial() : initial, noop],
        useRef: current => ({ current }), useEffect: noop, useLayoutEffect: noop,
    };
    const MetaPreview = Symbol('MetaPreview');
    const selected = { request: { base: transport, path: { type, id: catalog, extra: [['sort', 'popular']] } } };
    const native = href(transport, type, catalog, '?sort=popular&genre=' + encodeURIComponent(genre));
    const original = [
        { category: 'Genres', name: genre, url: protocol(href(other, type, 'top', '?genre=' + encodeURIComponent(genre))) },
        { category: 'Cast', name: 'Example actor', url: 'stremio:///search?search=Example%20actor' },
        { category: 'imdb', name: '8.5', url: 'https://imdb.com/title/tt9000001' },
    ];
    const discover = {
        selected,
        selectable: { catalogs: [], types: [], extra: extra ?? [{ name: 'genre', options: options ?? [
            { value: genre, deepLinks: { discover: native } },
        ] }] },
        catalog: { installed: true, content: { type: 'Ready', content: [{
            type, id: 'fixture-title', name: 'Fixture title', trailerStreams: [],
            links: links ?? original, deepLinks: { metaDetailsVideos: '#/detail/' + type + '/fixture-title' },
        }] } },
    };
    const styles = new Proxy({}, { get: (_, key) => key });
    const dependencies = {
        react: React,
        'react-i18next': { useTranslation: () => ({ t: (value, options) => options?.defaultValue ?? value }) },
        'react-router': { useParams: () => ({ type, transportUrl: transport, catalogId: catalog }),
            useLocation: () => ({ key: 'catalogue-context', pathname: href(transport, type, catalog).slice(1), search: queryParams.size ? '?' + queryParams : '' }) },
        'stremio/common/useBrowseMemory': noop,
        'stremio/common/browseRouteIdentity': require('../src/common/browseRouteIdentity'),
        'stremio/core/accountStorage': { getActiveAccountId: () => 'catalogue-context', isWebsiteGuest: () => false },
        'react-router-dom': { useSearchParams: () => [queryParams, setQueryParams] },
        '@stremio/stremio-icons/react': { default: Symbol('Icon') },
        'stremio/core': { useCore: () => ({ transport: { dispatch: noop } }) },
        'stremio/common': { CONSTANTS: { CATALOG_PAGE_SIZE: 100 }, useBinaryState: () => [false, noop, noop],
            useMediaQuery: () => mobile, useOnScrollToBottom: () => noop,
            withCoreSuspender: component => component, useProfile: () => ({ addons: [] }) },
        'stremio/common/EPG': { epgDateKey: noop, parseEpgDate: () => null },
        'stremio/common/screen-sizes.less': { xsmall: '900px', 'phone-landscape-size': '500px' },
        'stremio/common/getMetaDetailsHref': { default: links => links?.metaDetailsVideos ?? null },
        'stremio/common/useRouteFocused': { useRouteActive: () => true },
        'stremio-router': { useNavigateWithOrigin: () => ({ navigateWithOrigin: noop }) },
        'stremio/components': { MetaPreview, ...Object.fromEntries(['AddonDetailsModal', 'Button', 'DelayedRenderer',
            'Image', 'MainNavBars', 'MetaItem', 'ModalDialog', 'MultiselectMenu'].map(name => [name, Symbol(name)])) },
        'stremio/components/MetaPreviewSheet': { default: Symbol('MetaPreviewSheet') },
        'stremio/components/WatchCategoryNav/WatchCategoryNav': Symbol('WatchCategoryNav'),
        'stremio/common/watchCategories': { getWatchCategoryLinks: () => [], watchCategoryForRequest: () => type },
        './DiscoveryTools/DiscoveryTools': Symbol('DiscoveryTools'),
        './useDiscover': () => [discover, noop],
        './useSelectableInputs': () => [[{ options: [], value: null }, { options: [], value: null }], false],
        './FiltersSheet': { default: Symbol('FiltersSheet') }, './Guide': { default: Symbol('Guide') },
        './Guide/DaySelector': { default: Symbol('DaySelector') }, './Guide/ProgramPreview': { default: Symbol('ProgramPreview') },
        './useLiveTvGuide': { default: () => ({ channels: [], programs: {} }) }, './styles': styles,
    };
    const filename = path.join(src, 'routes/Discover/Discover.js');
    const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        fileName: filename + 'x', compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React },
    }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(compiled, { module, exports: module.exports, URL, URLSearchParams,
        require(name) {
            if (Object.hasOwn(dependencies, name)) return dependencies[name];
            if (name === './catalogContext') return require(path.join(src, 'routes/Discover/catalogContext.js'));
            return require(name);
        },
    }, { filename });
    const tree = module.exports();
    return { previews: walk(tree).filter(node => node.type === MetaPreview), original, native, tree,
        query: () => new URLSearchParams(queryParams), render: () => module.exports() };
}

for (const type of ['movie', 'series', 'anime']) {
    test(type + ' preview genre stays in the exact current catalogue and preserves native extras', () => {
        const result = preview({ type });
        assert.ok(result.previews.length);
        for (const node of result.previews) {
            assert.equal(node.props.links[0].url, protocol(result.native));
            assert.equal(node.props.links[0].name, 'Mystery');
            assert.equal(node.props.links.at(-1).url, result.original.at(-1).url);
        }
        assert.equal(result.original[0].url.includes(encodeURIComponent(other)), true, 'Provider metadata is immutable');
    });
}

test('phone preview keeps the same genre context while omitting only its existing cast/director groups', () => {
    const result = preview({ mobile: true });
    assert.equal(result.previews.length, 1);
    assert.equal(result.previews[0].props.links[0].url, protocol(result.native));
    assert.equal(result.previews[0].props.links.some(link => link.category === 'Cast'), false);
});

test('unsupported genre honestly identifies navigation to another catalogue', () => {
    const result = preview({ options: [] });
    assert.equal(result.previews[0].props.links[0].name, 'Mystery · Other catalogue');
    assert.equal(result.previews[0].props.links[0].url, result.original[0].url);
});

test('an unrelated provider option cannot be substituted as if it belonged to this catalogue', () => {
    const result = preview({ options: [{ value: 'Mystery', deepLinks: { discover: href(other, 'series', 'seasonal', '?genre=Mystery') } }] });
    assert.equal(result.previews[0].props.links[0].name, 'Mystery · Other catalogue');
    assert.equal(result.previews[0].props.links[0].url, result.original[0].url);
});

test('mismatched genre values and malformed routes never invent a native filter', () => {
    for (const target of [
        href(base, 'series', 'different', '?genre=Mystery'),
        href(base, 'movie', 'seasonal', '?genre=Mystery'),
        href(base, 'series', 'seasonal', '?genre=Drama'),
        href(base, 'series', 'seasonal', '?genre=Mystery&genre=Drama'),
        'https://untrusted.example/', 'javascript:alert(1)',
    ]) {
        const result = preview({ options: [{ value: 'Mystery', deepLinks: { discover: target } }] });
        assert.equal(result.previews[0].props.links[0].url, result.original[0].url);
    }
});

test('a genre already linked to this catalogue retains its original label and URL', () => {
    const link = { category: 'Genres', name: 'Mystery', url: protocol(href(base, 'series', 'seasonal', '?genre=Mystery')) };
    const result = preview({ options: [], links: [link] });
    assert.deepEqual(result.previews[0].props.links[0], link);
});

test('literal encoded slashes cannot change the catalogue identity through the installed router', () => {
    const { matchRoutes } = require('react-router-dom');
    for (const options of [{ transport: 'https://anime.example/config%2Fname/manifest.json' }, { catalog: 'season%2Fspecial' }]) {
        const result = preview(options);
        const matched = matchRoutes([{ path: '/discover/:transportUrl/:type/:catalogId' }], result.native.slice(1))[0].params;
        assert.ok(matched.transportUrl !== (options.transport || base) || matched.catalogId !== (options.catalog || 'seasonal'),
            'The counterexample must alter identity in the actual installed router');
        assert.equal(result.previews[0].props.links[0].url, result.original[0].url);
        assert.equal(result.previews[0].props.links[0].name, 'Mystery · Other catalogue');
    }
});

const clearButtons = tree => walk(tree).filter(node => node.type === 'button' && /^Clear (genre filter|catalogue search)$/.test(node.props['aria-label']));
const values = tree => walk(tree).filter(node => node.type === 'bdi').map(node => node.props.children.flat(Infinity).join(''));

for (const mobile of [false, true]) {
    test((mobile ? 'phone' : 'desktop') + ' active genre/search queries stay visible and clear through actual Discover callbacks without metadata', () => {
        const result = preview({ mobile, extra: [], query: 'genre=Action&search=Interstellar&skip=100&sort=popular&epg_date=2026-11-17' });
        assert.deepEqual(values(result.tree), ['Action', 'Interstellar']);
        const buttons = clearButtons(result.tree);
        assert.equal(buttons.length, 2, 'a working deep link must never hide its active filters');
        buttons.find(node => node.props['aria-label'] === 'Clear genre filter').props.onClick();
        assert.equal(result.query().has('genre'), false);
        assert.equal(result.query().has('skip'), false);
        assert.equal(result.query().get('search'), 'Interstellar');
        assert.equal(result.query().get('sort'), 'popular');
        assert.equal(result.query().get('epg_date'), '2026-11-17');
        assert.deepEqual(values(result.render()), ['Interstellar']);
        clearButtons(result.render())[0].props.onClick();
        assert.equal(result.query().has('search'), false);
        assert.equal(result.query().get('sort'), 'popular');
        assert.equal(result.query().get('epg_date'), '2026-11-17');
        assert.equal(clearButtons(result.render()).length, 0);
    });
}

test('working native genre options avoid duplicate controls, while an unrepresented search remains clearable', () => {
    const result = preview({ query: 'genre=Action&search=Owned', extra: [{ name: 'genre', isRequired: false, options: [
        { value: 'Action', selected: true, deepLinks: { discover: href(base, 'series', 'seasonal', '?genre=Action') } },
        { value: null, selected: false, deepLinks: { discover: href(base, 'series', 'seasonal') } },
    ] }] });
    assert.deepEqual(values(result.tree), ['Owned']);
    assert.deepEqual(clearButtons(result.tree).map(node => node.props['aria-label']), ['Clear catalogue search']);
});

test('unknown and duplicate active genre values remain visible instead of borrowing another selected option', () => {
    const result = preview({ query: 'genre=%D8%AF%D8%B1%D8%A7%D9%85%D8%A7&genre=Action', extra: [{ name: 'genre', options: [
        { value: 'Action', selected: true }, { value: null, deepLinks: { discover: href(base, 'series', 'seasonal') } },
    ] }] });
    assert.deepEqual(values(result.tree), ['دراما, Action']);
    assert.equal(walk(result.tree).find(node => node.type === 'bdi').props.dir, 'auto');
    clearButtons(result.tree)[0].props.onClick();
    assert.equal(result.query().has('genre'), false, 'remove all values for this one active filter');
});

test('a declared required filter is described but never offered an invalid clear action', () => {
    const result = preview({ query: 'genre=Unlisted', extra: [{ name: 'genre', isRequired: true, options: [] }] });
    assert.deepEqual(values(result.tree), ['Unlisted']);
    assert.equal(clearButtons(result.tree).length, 0);
});

test('fallback helpers preserve query ownership and do not invent filters from unrelated parameters', () => {
    const { unrepresentedCatalogFilters, clearCatalogFilter } = require('../src/routes/Discover/catalogContext');
    const query = new URLSearchParams('genre=Action&search=%D8%B9%D8%B1%D8%A8%D9%8A&skip=100&epg_date=2026-11-17&sort=popular');
    const original = query.toString();
    for (const name of ['__proto__', 'constructor', 'epg_date', 'sort', 'skip']) {
        assert.equal(clearCatalogFilter(query, name).toString(), original);
    }
    assert.equal(query.toString(), original);
    assert.deepEqual(unrepresentedCatalogFilters(new URLSearchParams('sort=popular&genre=&search=+'), []), []);
    assert.deepEqual(unrepresentedCatalogFilters(query, []).map(({ name }) => name), ['genre', 'search']);
    assert.equal(clearCatalogFilter(query, 'search').get('genre'), 'Action');
    assert.equal(clearCatalogFilter(query, 'search').has('skip'), false);
    assert.equal(query.toString(), original, 'clearing produces a new query and never mutates the source URL');
});
