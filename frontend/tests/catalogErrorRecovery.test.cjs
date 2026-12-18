const test = require('node:test');
const { format } = require('node:util');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const sourceRoot = path.resolve(__dirname, '../src');
const load = (relative, dependencies, globals = {}) => {
    const filename = path.join(sourceRoot, relative);
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        fileName: filename.replace(/\.js$/, '.tsx'),
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
            jsx: ts.JsxEmit.React, esModuleInterop: true },
    }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(code, { module, exports: module.exports, URL, URLSearchParams, ...globals,
        require(name) {
            if (name === 'stremio/common/browseSourceIdentity') return require('../src/common/browseSourceIdentity');
            if (name.endsWith('/artworkFallback')) return require('../src/common/artworkFallback');
            if (name.endsWith('/readingDiscovery.en.json')) return require('../src/translations/readingDiscovery.en.json');
            if (Object.hasOwn(dependencies, name)) return dependencies[name];
            if (name.endsWith('.less') || name === './styles') return new Proxy({}, { get: (_, key) => key });
            if (name === '/assets/images/empty.png') return 'fixture-empty.png';
            throw Error(`Unexpected catalogue fixture dependency: ${name}`);
        },
    }, { filename });
    return module.exports.default ?? module.exports;
};
const section = ({ children }) => React.createElement('section', null, children);
const nil = () => null;
const Button = ({ children, onClick, ...props }) => React.createElement('button', { type: 'button', onClick, title: props.title }, children);
const MetaItem = ({ name }) => React.createElement('article', null, name);
const t = { string: key => key, stringWithPrefix: (_value, _prefix, fallback) => fallback, catalogTitle: catalog => catalog?.name ?? '' };
const providerError = { type: 'Env', content: { code: 503, message: 'https://private.invalid/token=secret upstream detail' } };
const catalog = (content, name = 'Movie catalogue') => ({ name, type: 'movie', id: name, installed: true, content,
    addon: { manifest: { id: 'fixture', name: 'Fixture' } }, deepLinks: { discover: '#/discover/fixture/movie/top' } });
const ready = catalog({ type: 'Ready', content: [{ id: 'tt1', name: 'Visible movie', type: 'movie', posterShape: 'poster' }] });

function fixture({ personalTools = false } = {}) {
    let reloads = 0;
    const actions = [];
    const metaActions = [];
    let previewOpens = 0;
    const window = { location: { hash: '#/discover/fixture/movie/top?genre=Drama', reload() { reloads++; } } };
    const react = { ...React, useLayoutEffect() {}, createElement(type, props, ...children) {
        if (type === 'button' && props?.onClick) actions.push({ props, children });
        if (type === MetaItem && props?.onClick) metaActions.push(props.onClick);
        return React.createElement(type, props, ...children);
    } };
    const MetaRow = load('components/MetaRow/MetaRow.js', {
        react, 'react-is': require('react-is'), 'prop-types': require('prop-types'), classnames: require('classnames'),
        '@stremio/stremio-icons/react': { default: nil }, 'stremio/components': { Button },
        'stremio/common/CONSTANTS': { CATALOG_PREVIEW_SIZE: 10 }, 'stremio/common/useTranslate': () => t,
        './MetaRowPlaceholder': nil,
    }, { window });
    const visible = load('common/useVisibleCatalogs.ts', {
        react, 'lodash.debounce': require('lodash.debounce'), './getVisibleChildrenRange': () => null,
        './useRouteFocused': { useRouteActive: () => true },
    });
    const owner = 'synthetic-test-account';
    const saved = { _id: 'tt123', type: 'movie', name: 'Actual saved library movie', state: {
        video_id: 'tt123', duration: 90 * 60000, timeOffset: 58 * 60000, timeWatched: 10 * 60000 } };
    window.localStorage = { getItem: (key) => key === 'streamio-account' ? owner
        : key === 'library_recent' ? JSON.stringify({ items: { tt123: saved } }) : null };
    const libraryTools = require('../src/routes/Discover/DiscoveryTools/libraryTools');
    const usePersonalLibrary = personalTools ? load('routes/Discover/DiscoveryTools/usePersonalLibrary.js', {
        react, 'stremio/core/accountStorage': { getActiveAccountId: () => owner }, './libraryTools': libraryTools,
    }, { window }) : null;
    const DiscoveryTools = personalTools ? load('routes/Discover/DiscoveryTools/DiscoveryTools.js', {
        react, 'stremio/common': { useProfile: () => ({ settings: { hideSpoilers: true } }) },
        'stremio/common/useSettingsUpdater': { default: () => nil },
        'stremio/core/accountStorage': { getActiveAccountId: () => owner }, './libraryTools': libraryTools,
        './usePersonalLibrary': usePersonalLibrary,
    }, { window }) : nil;
    const renderDiscover = (content, mobile = false) => {
        const discover = { catalog: catalog(content), selected: { request: { base: 'https://fixture.invalid', path: { type: 'movie', id: 'top' } } },
            selectable: { catalogs: [], types: [], extra: [], nextPage: false } };
        const Discover = load('routes/Discover/Discover.js', {
            react, 'react-i18next': { useTranslation: () => ({ t: (key, options) => options?.defaultValue ?? key }) },
            'react-router': { useParams: () => ({ type: 'movie', transportUrl: 'https://fixture.invalid', catalogId: 'top' }),
                useLocation: () => ({ key: 'catalogue-errors', pathname: '/discover/fixture/movie/top', search: '?genre=Drama' }) },
            // These are SSR content/error tests; the browser memory controller has separate lifecycle coverage.
            'stremio/common/useBrowseMemory': nil,
            'stremio/common/browseRouteIdentity': require('../src/common/browseRouteIdentity'),
            'stremio/core/accountStorage': { getActiveAccountId: () => owner, isWebsiteGuest: () => false },
            'react-router-dom': { useSearchParams: () => [new URLSearchParams('genre=Drama'), nil] },
            classnames: require('classnames'), '@stremio/stremio-icons/react': { default: nil },
            'stremio/core': { useCore: () => ({ transport: { dispatch: nil } }) },
            'stremio/common': { CONSTANTS: { CATALOG_PAGE_SIZE: 10 }, useBinaryState: value => [value, () => { previewOpens++; }, nil],
                useMediaQuery: () => mobile, useOnScrollToBottom: () => nil, withCoreSuspender: component => component, useProfile: () => ({ addons: [] }) },
            'stremio/common/EPG': { parseEpgDate: () => null, epgDateKey: () => '' },
            'stremio/common/getMetaDetailsHref': { default: () => null },
            'stremio/common/useRouteFocused': { useRouteActive: () => true },
            'stremio-router': { useNavigateWithOrigin: () => ({ navigateWithOrigin: nil }) },
            'stremio/components': { AddonDetailsModal: nil, Button, DelayedRenderer: section, Image: ({ src, alt }) => React.createElement('img', { src, alt }),
                MainNavBars: section, MetaItem, MetaPreview: nil, ModalDialog: section, MultiselectMenu: nil },
            'stremio/components/WatchCategoryNav/WatchCategoryNav': nil,
            'stremio/common/watchCategories': require('../src/common/watchCategories'),
            'stremio/components/MetaPreviewSheet': { default: nil },
            './catalogContext': require('../src/routes/Discover/catalogContext'),
            './DiscoveryTools/DiscoveryTools': DiscoveryTools,
            './useDiscover': () => [discover, nil], './useSelectableInputs': () => [[{ options: [] }, { options: [] }], false],
            './FiltersSheet': { default: nil }, './Guide': { default: nil }, './Guide/DaySelector': { default: nil },
            './Guide/ProgramPreview': { default: nil }, './useLiveTvGuide': { default: () => ({}) },
        }, { window });
        return renderToStaticMarkup(React.createElement(Discover));
    };
    const renderBoard = catalogs => {
        const Board = load('routes/Board/Board.js', {
            '../../common/remoteSources': require('../src/common/remoteSources'),
            react, classnames: require('classnames'), 'stremio/common/useTranslate': () => t,
            'react-i18next': { useTranslation: () => ({ i18n: { language: 'en' } }) },
            './discoveryCopy': { discoveryCopy: () => ({ classicsIntro: () => '', direction: 'ltr' }) },
            './catalogPreview': require('../src/routes/Board/catalogPreview'),
            'stremio/common/useVisibleCatalogs': { default: visible },
            'stremio/common/useRouteFocused': { useRouteActive: () => true },
            'stremio/common': { useStreamingServer: () => ({ settings: null }), useNotifications: () => [],
                withCoreSuspender: component => component, useProfile: () => ({ settings: {} }) },
            'stremio/components': { ContinueWatchingItem: nil, EventModal: nil, LiveTvContinueWatchingItem: nil, MainNavBars: section, MetaItem, MetaRow },
            'stremio/components/WatchCategoryNav/WatchCategoryNav': nil,
            'stremio/common/watchCategories': require('../src/common/watchCategories'),
            './useBoard': () => [{ catalogs }, nil], './useContinueWatchingPreview': () => ({ items: [] }),
            './useLiveTvContinueWatching': { default: () => ({ items: [] }) }, './BoardHero': nil,
            './useDiscovery': () => ({ items: [], loading: false, failures: 0, retry: nil }),
            './useRecommendations': items => ({ items, suppressedCount: 0 }), './DiscoveryShelves': nil,
            './ReadingShelves': nil, './CommunityShelf': nil, './SurpriseMe': nil, './discoveryPolicy': require('../src/routes/Board/discoveryPolicy'),
            'stremio/App/NeonWinnerAnnouncement/NeonRoundPanel': { default: nil },
            'stremio/App/NeonWinnerAnnouncement/neonFeatureFlags': { roundPanel: false },
            './StreamingServerWarning': { default: nil }, 'stremio/core/accountStorage': { isWebsiteAccount: () => false, isWebsiteGuest: () => false },
        }, { window });
        return renderToStaticMarkup(React.createElement(Board));
    };
    return { MetaRow, renderDiscover, renderBoard, actions, metaActions, window, reloads: () => reloads, previewOpens: () => previewOpens };
}

test('Discover renders tagged provider failure safely and refresh keeps current catalogue and filters', () => {
    const h = fixture();
    const html = h.renderDiscover({ type: 'Err', content: providerError });
    assert.match(html, /could not load/i);
    assert.match(html, /Refresh catalogue/);
    assert.doesNotMatch(html, /private\.invalid|token=secret|upstream detail|\[object Object\]/);
    const refresh = h.actions.find(action => action.children.includes('Refresh catalogue'));
    assert.ok(refresh);
    assert.equal(refresh.props.type, 'button');
    refresh.props.onClick();
    assert.equal(h.reloads(), 1);
    assert.equal(h.window.location.hash, '#/discover/fixture/movie/top?genre=Drama');
});
test('legacy provider errors also use generic copy rather than raw transport detail', () => {
    const html = fixture().renderDiscover({ type: 'Err', content: 'https://private.invalid/token=secret' });
    assert.match(html, /could not load/i);
    assert.doesNotMatch(html, /private\.invalid|token=secret/);
});
test('Discover distinguishes both empty encodings and an empty ready response from failure', () => {
    for (const content of [{ type: 'Err', content: 'EmptyContent' }, { type: 'Err', content: { type: 'EmptyContent' } }, { type: 'Ready', content: [] }]) {
        const html = fixture().renderDiscover(content);
        assert.match(html, /No titles match/i);
        assert.doesNotMatch(html, /could not load|Refresh catalogue|EmptyContent/);
    }
});
test('Home hides both empty encodings while preserving valid rows and recoverable failed rows', () => {
    const html = fixture().renderBoard([catalog({ type: 'Err', content: 'EmptyContent' }, 'Legacy empty'),
        ready, catalog({ type: 'Err', content: { type: 'EmptyContent' } }, 'Tagged empty'),
        catalog({ type: 'Err', content: providerError }, 'Failed catalogue')]);
    assert.match(html, /Visible movie/);
    assert.match(html, /Failed catalogue/);
    assert.match(html, /Refresh catalogue/);
    assert.doesNotMatch(html, /Legacy empty|Tagged empty|private\.invalid|token=secret|upstream detail/);
});
test('MetaRow tolerates non-array data and does not expose tagged or string provider failures', (t) => {
    const h = fixture();
    for (const error of [providerError, 'https://private.invalid/token=secret']) {
        const html = renderToStaticMarkup(React.createElement(h.MetaRow, { catalog: catalog({ type: 'Err', content: error }), message: error }));
        assert.match(html, /could not load/i);
        assert.doesNotMatch(html, /private\.invalid|token=secret|upstream detail/);
    }
    assert.doesNotThrow(() => renderToStaticMarkup(React.createElement(h.MetaRow, { catalog: { name: 'Missing items' } })));
    const expected = 'Warning: Failed prop type: Invalid prop `catalog.items` of type `object` supplied to `MetaRow`, expected an array.';
    const original = console.error;
    const messages = [];
    const error = t.mock.method(console, 'error', (...args) => {
        const message = format(...args).split('\n')[0];
        messages.push(message);
        if (message !== expected) original(...args);
    });
    try {
        assert.doesNotThrow(() => renderToStaticMarkup(React.createElement(h.MetaRow, { catalog: { name: 'Bad items', items: {} }, itemComponent: MetaItem })));
    } finally {
        error.mock.restore();
    }
    assert.deepEqual(messages, process.env.NODE_ENV === 'production' ? [] : [expected]);
});
test('MetaRow keeps valid content and caller messages and its refresh performs a real page reload', () => {
    const h = fixture();
    assert.match(renderToStaticMarkup(React.createElement(h.MetaRow, { catalog: ready, itemComponent: MetaItem })), /Visible movie/);
    assert.match(renderToStaticMarkup(React.createElement(h.MetaRow, { catalog: ready, message: 'Custom notice' })), /Custom notice/);
    renderToStaticMarkup(React.createElement(h.MetaRow, { catalog: catalog({ type: 'Err', content: providerError }), message: providerError }));
    const refresh = h.actions.find(action => action.children.includes('Refresh catalogue'));
    assert.ok(refresh);
    refresh.props.onClick();
    assert.equal(h.reloads(), 1);
});
test('visible catalogue filtering preserves original load indices after tagged empty rows disappear', () => {
    const react = { useCallback: fn => fn, useMemo: fn => fn(), useRef: current => ({ current }), useLayoutEffect() {} };
    const hook = load('common/useVisibleCatalogs.ts', { react, 'lodash.debounce': require('lodash.debounce'),
        './getVisibleChildrenRange': () => null, './useRouteFocused': { useRouteActive: () => true } });
    const result = hook({ catalogs: [catalog({ type: 'Err', content: 'EmptyContent' }), ready,
        catalog({ type: 'Err', content: { type: 'EmptyContent' } }), catalog({ type: 'Err', content: providerError }), catalog({ type: 'Loading' })], loadRange: nil });
    assert.deepEqual(Array.from(result.catalogRows, row => row.index), [1, 3, 4]);
});


test('Discover keeps modified clicks native while ordinary clicks retain desktop and phone previews', () => {
    const content = { type: 'Ready', content: [0, 1].map(index => ({ id: 'tt' + index, type: 'movie', name: 'Movie ' + index,
        links: [], trailerStreams: [], deepLinks: { metaDetailsStreams: '#/detail/movie/tt' + index } })) };
    for (const mobile of [false, true]) {
        const h = fixture(); h.renderDiscover(content, mobile);
        const activate = h.metaActions[1]; assert.equal(typeof activate, 'function');
        for (const modifier of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey']) {
            let prevented = false, focused = false;
            activate({ button: 0, [modifier]: true, preventDefault() { prevented = true; },
                currentTarget: { dataset: { index: '1' }, focus() { focused = true; } } });
            assert.equal(prevented, false, modifier); assert.equal(focused, false, modifier);
        }
        assert.equal(h.previewOpens(), 0);
        let prevented = false, focused = false;
        activate({ button: 0, preventDefault() { prevented = true; },
            currentTarget: { dataset: { index: '1' }, focus() { focused = true; } } });
        assert.equal(prevented, true); assert.equal(focused, !mobile); assert.equal(h.previewOpens(), mobile ? 1 : 0);
    }
});

test('actual personal discovery tools and library hook remain reachable when the catalogue is unavailable', () => {
    const h = fixture({ personalTools: true });
    const html = h.renderDiscover({ type: 'Err', content: providerError });
    assert.match(html, /Choose tonight/);
    assert.match(html, /Actual saved library movie/);
    assert.match(html, /Saved remaining time: 32 min/);
    assert.match(html, /href="#\/detail\/movie\/tt123\/tt123"/);
    assert.match(html, /Pick with a friend/);
    assert.match(html, /Where have I seen this actor/);
    assert.doesNotMatch(html, /token=secret|private\.invalid/);
});
