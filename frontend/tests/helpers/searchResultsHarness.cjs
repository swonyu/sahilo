const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { webcrypto } = require('node:crypto');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const babel = require('@babel/core');
const ts = require('typescript');
const strings = require('stremio-translations/en-US.json');

const sourceRoot = path.resolve(__dirname, '../../src');
const corePath = require.resolve('@stremio/stremio-core-web');

function loadSource(relative, replacements, typed = false) {
    const filename = path.join(sourceRoot, relative);
    const source = fs.readFileSync(filename, 'utf8');
    const code = typed
        ? ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
        : babel.transformSync(source, { configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')] }).code;
    const module = { exports: {} };
    vm.runInNewContext(code, {
        module, exports: module.exports, console, URLSearchParams,
        require(id) {
            if (Object.hasOwn(replacements, id)) return replacements[id];
            throw new Error(`Unexpected Search fixture dependency: ${id}`);
        },
    }, { filename });
    return module.exports;
}

// The installed core WASM and actual Search/useSearch/useVisibleCatalogs run
// against intercepted responses and memory-only guest storage. Each harness has
// its own worker-like VM; it cannot read accounts or make a real fetch request.
// React SSR does not exercise browser layout, scrolling or announcements.
async function createSearchResultsHarness({ accountId } = {}) {
    const timers = new Set(), storage = new Map(), heldResponses = [], requests = [];
    let responseMode = 'empty', catalogRequest = 0;
    const timer = (start) => (...args) => {
        const handle = start(...args); timers.add(handle); return handle;
    };
    const module = { exports: {} };
    const context = vm.createContext({
        module, exports: module.exports, require: createRequire(corePath), console,
        URL, Request, Response, Headers, TextEncoder, TextDecoder, performance, crypto: webcrypto,
        queueMicrotask, setTimeout: timer(setTimeout), setInterval: timer(setInterval), clearTimeout, clearInterval,
        document: { baseURI: 'http://fixture.invalid/' }, location: { hash: '#/search' },
        app_version: '5.0.0-search-fixture', shell_version: null,
        local_storage_get_item: async key => storage.get(key) ?? null,
        local_storage_set_item: async (key, value) => { storage.set(key, value); },
        local_storage_remove_item: async key => { storage.delete(key); },
        get_location_hash: async () => context.location.hash,
        fetch: async request => {
            const url = String(request?.url ?? request);
            const catalog = url.includes('/catalog/');
            requests.push({ catalog, intercepted: true });
            if (catalog && responseMode === 'hold') {
                return new Promise(resolve => heldResponses.push(() => resolve(new Response('{"metas":[]}', {
                    headers: { 'Content-Type': 'application/json' },
                }))));
            }
            const index = catalog ? catalogRequest++ : -1;
            const outcome = responseMode === 'mixed-error' ? (index === 1 ? 'error' : 'empty')
                : responseMode === 'mixed-ready' ? (index === 0 ? 'ready' : 'empty') : responseMode;
            const metas = outcome === 'ready' ? [{ id: 'fixture-movie', type: 'movie', name: 'Synthetic matching title', posterShape: 'poster' }] : [];
            return new Response(catalog ? JSON.stringify({ metas }) : '{}', {
                status: catalog && outcome !== 'error' ? 200 : 503,
                headers: { 'Content-Type': 'application/json' },
            });
        },
        wasmBytes: fs.readFileSync(path.join(path.dirname(corePath), 'stremio_core_web_bg.wasm')),
    });
    vm.runInContext('self = globalThis; WorkerGlobalScope = class { static [Symbol.hasInstance](value) { return value === globalThis; } };', context);
    vm.runInContext(fs.readFileSync(corePath, 'utf8'), context, { filename: corePath });
    vm.runInContext('module.exports.initSync({ module: wasmBytes }); delete globalThis.wasmBytes;', context);
    const core = module.exports;
    const dispose = () => {
        for (const handle of timers) { clearTimeout(handle); clearInterval(handle); }
        timers.clear();
        heldResponses.splice(0).forEach(resolve => resolve());
    };
    try {
        await core.initialize_runtime(() => {});

        let state, queryParams = new URLSearchParams(), lastAction, lastSearch, renderedRows = [];
        const transport = { dispatch(action, model) { core.dispatch(action, model, context.location.hash); } };
        const useSearch = loadSource('routes/Search/useSearch.js', {
            react: React,
            'stremio/core': { useCore: () => ({ transport }) },
            'stremio/common': { useModelState: ({ model, action }) => {
                assert.equal(model, 'search'); lastAction = action; return state;
            } },
        });
        const useVisibleCatalogs = loadSource('common/useVisibleCatalogs.ts', {
            react: React, 'lodash.debounce': require('lodash.debounce'),
            './getVisibleChildrenRange': require('../../src/common/getVisibleChildrenRange'),
            './useRouteFocused': { useRouteActive: () => true },
        }, true).default;
        const MetaRow = ({ catalog, message }) => React.createElement('section', { 'data-result-row': true }, message ?? catalog.content.content.map(item => item.name).join(', '));
        MetaRow.Placeholder = () => React.createElement('section', { 'data-loading-row': true }, 'Loading catalog');
        const Search = loadSource('routes/Search/Search.js', {
            react: React, classnames: require('classnames'),
            'stremio/common/useTranslate': () => ({ string: key => strings[key] ?? key, catalogTitle: catalog => catalog.name }),
            'stremio/common/useVisibleCatalogs': { default: (props) => {
                const visible = useVisibleCatalogs(props);
                renderedRows = visible.catalogRows;
                return visible;
            } },
            '@stremio/stremio-icons/react': { default: () => null },
            'stremio/common': { withCoreSuspender: component => component, useProfile: () => ({ auth: null }) },
            'react-router': { useLocation: () => ({ key: 'offline-search', pathname: '/search', search: queryParams.size ? '?' + queryParams : '' }) },
            'stremio/common/useRouteFocused': { useRouteActive: () => true },
            // SSR has no browser geometry; browse-memory behavior is exercised separately.
            'stremio/common/useBrowseMemory': () => ({}),
            'stremio/core/accountStorage': { getActiveAccountId: () => accountId ?? null, isWebsiteGuest: () => !accountId },
            'stremio/common/useWorkspaceAccess': { default: () => ({ atlas: false, accountId }) },
            'react-i18next': { useTranslation: () => ({ i18n: { language: 'en' } }) },
            'stremio/components': {
                Image: props => React.createElement('img', props),
                MainNavBars: ({ children }) => React.createElement('main', null, children),
                MetaItem: () => null, MetaRow,
            },
            './ReadingResults': () => null,
            './unifiedSearch': require('../../src/routes/Search/unifiedSearch'),
            './useSearch': (...args) => { lastSearch = useSearch(...args); return lastSearch; },
            './styles': new Proxy({}, { get: (_, key) => key }),
            'react-router-dom': { useSearchParams: () => [queryParams] },
            '/assets/images/empty.png': 'fixture-empty.png',
        });
        function render() {
            state = core.get_state('search');
            const originalError = console.error;
            console.error = (message, ...args) => {
                if (String(message).startsWith('Warning: useLayoutEffect does nothing on the server')) return;
                originalError(message, ...args);
            };
            try { return renderToStaticMarkup(React.createElement(Search)); }
            finally { console.error = originalError; }
        }
        let queryIndex = 0;
        return {
            strings, requests, render, dispose,
            coreState: model => structuredClone(core.get_state(model)),
            dispatchCore: (action, model) => core.dispatch(action, model, context.location.hash),
            state: () => structuredClone(core.get_state('search')),
            action: () => structuredClone(lastAction),
            setResponse(mode) { responseMode = mode; catalogRequest = 0; },
            beginQuery(params = new URLSearchParams({ search: `fixture-${++queryIndex}` })) {
                queryParams = params;
                context.location.hash = `#/search?${queryParams}`;
                render();
                transport.dispatch(lastAction, 'search');
                return render();
            },
            loadRange(range) { lastSearch[1](range); },
            // Explicit offline layout boundary: load only rows returned by the actual
            // Search visibility hook. SSR does not measure a browser viewport.
            loadRenderedRows() {
                if (renderedRows.length) lastSearch[1]({ start: renderedRows[0].index, end: renderedRows.at(-1).index });
            },
            releaseResponses() { heldResponses.splice(0).forEach(resolve => resolve()); },
            noCompatibleCatalog() {
                core.dispatch({ action: 'Load', args: { model: 'CatalogsWithExtra', args: {
                    type: 'unconfigured-fixture-type', extra: [['search', 'fixture-no-compatible-catalog']],
                } } }, 'search', '#/search');
                return render();
            },
            async waitFor(predicate) {
                for (let attempt = 0; attempt < 100; attempt++) {
                    const value = structuredClone(core.get_state('search'));
                    if (predicate(value)) return value;
                    await new Promise(resolve => setTimeout(resolve, 5));
                }
                throw Error('Offline Search fixture did not reach the expected core state');
            },
        };
    } catch (error) {
        // Construction can fail after WASM starts timers (for example, a missing
        // fixture dependency). Release those resources even when no harness is returned.
        dispose();
        throw error;
    }
}

module.exports = { createSearchResultsHarness };
