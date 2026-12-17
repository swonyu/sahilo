// Streamio empty-search regressions, 2026. GPL-2.0; see frontend/LICENSE.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const root = path.resolve(__dirname, '../src');
const nil = () => null;
const section = ({ children }) => React.createElement('section', null, children);
const t = { string: value => value, catalogTitle: catalog => catalog.name, stringWithPrefix: (_value, _prefix, fallback) => fallback };
const catalog = (content, name = 'Fixture catalogue') => ({ name, type: 'movie', id: name, content });
const ready = items => catalog({ type: 'Ready', content: items });
const movie = { id: 'owned-title', name: 'A visible movie', type: 'movie', posterShape: 'poster' };

function load(relative, dependencies) {
    const filename = path.join(root, relative);
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        fileName: filename.replace(/\.js$/, '.tsx'), compilerOptions: {
            module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true,
        },
    }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(code, { module, exports: module.exports, URLSearchParams, window: new EventTarget(), require(name) {
        if (Object.hasOwn(dependencies, name)) return dependencies[name];
        if (name === 'stremio/common/browseSourceIdentity') return require('../src/common/browseSourceIdentity');
        if (name.endsWith('.less') || name === './styles') return new Proxy({}, { get: (_, key) => key });
        if (name === '/assets/images/empty.png') return 'fixture-empty.png';
        throw Error('Unexpected empty-search fixture dependency: ' + name);
    } }, { filename });
    return module.exports.default ?? module.exports;
}

function visibilityHook(react, getRange = () => null) {
    return load('common/useVisibleCatalogs.ts', { react, 'lodash.debounce': require('lodash.debounce'),
        './getVisibleChildrenRange': getRange, './useRouteFocused': { useRouteActive: () => true } });
}

function renderSearch(catalogs) {
    const react = { ...React, useLayoutEffect() {} };
    const MetaRow = load('components/MetaRow/MetaRow.js', {
        react, 'react-is': require('react-is'), 'prop-types': require('prop-types'), classnames: require('classnames'),
        '@stremio/stremio-icons/react': { default: nil }, 'stremio/components': { Button: section },
        'stremio/common/CONSTANTS': { CATALOG_PREVIEW_SIZE: 10 }, 'stremio/common/useTranslate': () => t,
        './MetaRowPlaceholder': section,
    });
    const Search = load('routes/Search/Search.js', {
        react, classnames: require('classnames'), 'stremio/common/useTranslate': () => t,
        'stremio/common/useVisibleCatalogs': { default: visibilityHook(react) },
        '@stremio/stremio-icons/react': { default: nil }, 'stremio/common': { withCoreSuspender: component => component, useProfile: () => ({ auth: null }) },
        'react-router': { useLocation: () => ({ key: 'empty-search', pathname: '/search', search: '?search=fixture&type=video' }) },
        'stremio/common/useRouteFocused': { useRouteActive: () => true },
        // Static result rendering does not exercise browser scroll memory.
        'stremio/common/useBrowseMemory': nil,
        'stremio/core/accountStorage': { getActiveAccountId: () => 'owned-search-fixture', isWebsiteGuest: () => false },
        'stremio/common/useWorkspaceAccess': { default: () => ({ accountId: 'owned-search-fixture' }) },
        'stremio/components': { Image: nil, MainNavBars: section, MetaItem: ({ name }) => React.createElement('article', null, name), MetaRow },
        './useSearch': () => [{ selected: { extra: [['search', 'fixture']] }, catalogs }, nil],
        'react-router-dom': { useSearchParams: () => [new URLSearchParams('search=fixture&type=video')] },
        './ReadingResults': nil, './unifiedSearch': { readingQuery: query => query },
    });
    return renderToStaticMarkup(React.createElement(Search));
}

test('actual Search treats a terminal empty Ready catalogue as no results without throwing', () => {
    const html = renderSearch([ready([])]);
    assert.match(html, /SEARCH_NO_RESULTS/);
    assert.match(html, /role="status" aria-live="polite"/);
    assert.doesNotMatch(html, /could not load/);
});

test('an empty catalogue cannot prevent other search results from rendering', () => {
    const html = renderSearch([ready([]), ready([movie]), ready([])]);
    assert.match(html, /A visible movie/);
    assert.doesNotMatch(html, /SEARCH_NO_RESULTS/);
});

test('all supported empty states converge to the same search result state', () => {
    const html = renderSearch([ready([]), catalog({ type: 'Err', content: 'EmptyContent' }),
        catalog({ type: 'Err', content: { type: 'EmptyContent' } })]);
    assert.match(html, /SEARCH_NO_RESULTS/);
    assert.doesNotMatch(html, /could not load/);
});

test('loading or failed catalogues remain visible while empty rows disappear', () => {
    assert.doesNotMatch(renderSearch([ready([]), catalog({ type: 'Loading' })]), /SEARCH_NO_RESULTS/);
    const failed = renderSearch([ready([]), catalog({ type: 'Err', content: { type: 'Env', content: { message: 'private transport detail' } } })]);
    assert.match(failed, /could not load/);
    assert.doesNotMatch(failed, /SEARCH_NO_RESULTS|private transport detail/);
});

test('hiding empty Ready rows preserves original catalogue indices in actual load requests', () => {
    const effects = [];
    const requests = [];
    const react = { useMemo: fn => fn(), useCallback: fn => fn, useRef: current => ({ current }), useLayoutEffect: effect => effects.push(effect) };
    const hook = visibilityHook(react, () => ({ start: 0, end: 1 }));
    const result = hook({ catalogs: [ready([]), ready([movie]), catalog({ type: 'Err', content: 'EmptyContent' }),
        catalog({ type: 'Loading' }), catalog({ type: 'Err', content: { type: 'EmptyContent' } }),
        catalog({ type: 'Err', content: { type: 'Env', content: {} } })], loadRange: range => requests.push({ ...range }) });
    assert.deepEqual(Array.from(result.catalogRows, row => row.index), [1, 3, 5]);
    result.scrollContainerRef.current = {};
    const cleanups = effects.map(effect => effect());
    assert.deepEqual(requests, [{ start: 1, end: 3 }]);
    for (const cleanup of cleanups) cleanup?.();
});

test('empty rows resolving after loading do not renumber the remaining source catalogues', () => {
    const react = { useMemo: fn => fn(), useCallback: fn => fn, useRef: current => ({ current }), useLayoutEffect() {} };
    const hook = visibilityHook(react);
    const first = hook({ catalogs: [catalog({ type: 'Loading' }), ready([movie])], loadRange: nil });
    const next = hook({ catalogs: [ready([]), ready([movie])], loadRange: nil });
    assert.deepEqual(Array.from(first.catalogRows, row => row.index), [0, 1]);
    assert.deepEqual(Array.from(next.catalogRows, row => row.index), [1]);
});
