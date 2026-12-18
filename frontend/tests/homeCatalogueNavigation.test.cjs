const test = require('node:test');
const { getEventListeners } = require('node:events');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const sourceRoot = path.join(__dirname, '../src');
const nodes = value => Array.isArray(value) ? value.flatMap(nodes)
    : value && typeof value === 'object' ? [value, ...nodes(value.children)] : [];
const text = value => Array.isArray(value) ? value.map(text).join('')
    : value && typeof value === 'object' ? text(value.children) : value || '';
const row = index => ({ id: 'catalogue-' + index, name: 'Catalogue ' + index, type: 'movie',
    content: { type: 'Loading' }, deepLinks: { discover: '#/discover/provider/movie/catalogue-' + index } });
const empty = index => ({ ...row(index), content: { type: 'Err', content: index % 2 ? 'EmptyContent' : { type: 'EmptyContent' } } });

function harness(initial, { cinema = false, language = 'en' } = {}) {
    let catalogs = initial, cursor = 0, effects = [], tree, options, root;
    let previousRows = new Map();
    let routeActive = true;
    const slots = [], requests = [], reveals = [], focusCalls = [];
    const window = Object.assign(new EventTarget(), { innerWidth: 1440, innerHeight: 900 });
    let cleanups = [];
    function disposeEffects() {
        for (const cleanup of cleanups) cleanup();
        cleanups = [];
        assert.equal(getEventListeners(window, 'resize').length, 0, 'layout cleanup removes the resize listener');
    }
    test.after(disposeEffects);
    let documentFocused = true;
    const document = { body: { id: 'body', isConnected: true, closest: () => null }, activeElement: null, hasFocus: () => documentFocused };
    document.activeElement = document.body;
    const setFocus = (element) => {
        const previous = document.activeElement;
        if (previous !== element && previous !== document.body) {
            root.attrs.onBlurCapture?.({ target: previous, relatedTarget: element, currentTarget: root.attrs.ref.current });
        }
        document.activeElement = element;
        const host = root.attrs.ref.current;
        if (element === host || element.parentElement === host || element.closest?.('[data-board-row]')?.parentElement === host) {
            root.attrs.onFocusCapture?.({ target: element, currentTarget: host });
        }
    };
    const react = {
        createElement: (type, attrs, ...children) => ({ type, attrs: attrs || {}, children }),
        useMemo: fn => fn(),
        useCallback: fn => fn,
        useState(initial) { const i = cursor++; slots[i] ||= { value: typeof initial === 'function' ? initial() : initial };
            return [slots[i].value, next => { slots[i].value = typeof next === 'function' ? next(slots[i].value) : next; }]; },
        useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial }; },
        useLayoutEffect(fn) { effects.push(fn); },
    };
    const styles = new Proxy({}, { get: (_, name) => name });
    const MetaRow = 'MetaRow';
    const components = { MainNavBars: 'MainNavBars', EventModal: 'EventModal', MetaRow: { name: MetaRow, Placeholder: 'MetaRowPlaceholder' } };
    const mocks = {
        react, classnames: (...args) => args.filter(Boolean).join(' '),
        'stremio/common/useTranslate': () => ({ string: x => x, catalogTitle: x => x.name }),
        'react-i18next': { useTranslation: () => ({ i18n: { language } }) },
        'stremio/common': { useStreamingServer: () => ({ settings: null }), useNotifications: () => [], useProfile: () => ({ settings: {}, addons: [] }), withCoreSuspender: x => x },
        'stremio/components': components, 'stremio/components/WatchCategoryNav/WatchCategoryNav': 'Categories',
        'stremio/common/watchCategories': { getWatchCategoryLinks: () => [] },
        '../../common/remoteSources': { cinemaActive: () => cinema },
        'stremio/common/useRouteFocused': { useRouteActive: () => routeActive },
        './useBoard': () => [{ catalogs }, range => requests.push(range)],
        './useContinueWatchingPreview': () => ({ items: [] }), './useLiveTvContinueWatching': { default: () => ({ items: [] }) },
        './styles': styles, './BoardHero': 'Hero', './useDiscovery': () => ({ items: [], loading: true }),
        './useRecommendations': () => ({ items: [], suppressedCount: 0 }),
        './DiscoveryShelves': 'Shelves', './ReadingShelves': 'ReadingShelves', './CommunityShelf': 'Community', './SurpriseMe': 'Surprise',
        'stremio/App/NeonWinnerAnnouncement/NeonRoundPanel': { default: 'Neon' },
        'stremio/App/NeonWinnerAnnouncement/neonFeatureFlags': { roundPanel: false },
        './StreamingServerWarning': { default: 'Warning' }, 'stremio/core/accountStorage': { isWebsiteAccount: () => false },
    };
    const compile = (relative, imports) => {
        const filename = path.join(sourceRoot, relative), module = { exports: {} };
        const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename.replace(/\.js$/, '.tsx'),
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } }).outputText;
        vm.runInNewContext(code, { document, window, module, exports: module.exports, require: name => Object.hasOwn(imports, name)
            ? imports[name] : require(path.resolve(path.dirname(filename), name)) }, { filename });
        return module.exports;
    };
    const visible = compile('common/useVisibleCatalogs.ts', {
        react, './getVisibleChildrenRange': { default: () => ({ start: options.leadingRows, end: 1000 }) },
        './useRouteFocused': { useRouteActive: () => true },
        'lodash.debounce': fn => Object.assign(fn, { cancel() {} }),
    }).default;
    mocks['stremio/common/useVisibleCatalogs'] = { default: input => { options = input; return visible(input); } };
    const Board = compile('routes/Board/Board.js', mocks);
    function render() {
        cursor = 0; effects = []; tree = Board();
        root = nodes(tree).find(node => node.attrs['data-page-scroll-root']);
        const children = root.children.flat(Infinity).filter(child => child && typeof child === 'object');
        const currentRows = new Map();
        const host = root.attrs.ref.current || { id: 'catalogues', isConnected: true, closest: () => null, focus() { focusCalls.push('catalogues'); setFocus(host); },
            getBoundingClientRect: () => ({ top: 128, bottom: 900, left: 84, right: 1440, width: 1356, height: 772 }) };
        host.children = children.map((child, position) => {
            const isRow = String(child.attrs.className || '').split(' ').includes('board-row');
            const href = child.type === 'MetaRowPlaceholder' ? child.attrs.deepLinks?.discover : child.attrs.catalog?.deepLinks?.discover;
            const key = child.attrs.key === undefined ? 'other-' + position : 'row-' + child.attrs.key;
            const previous = previousRows.get(key);
            const entry = previous?.type === child.type ? previous : { type: child.type };
            if (href && !entry.link) {
                entry.link = { href, isConnected: true,
                    focus() { focusCalls.push(entry.link.href); setFocus(entry.link); },
                    closest: selector => selector === '[data-board-row]' ? entry.host : null,
                    getBoundingClientRect() {
                        const { top = 200, left = 250, width = 96, height = 44 } = entry.geometry || {};
                        return { top, left, width, height, bottom: top + height, right: left + width };
                    },
                    scrollIntoView(options) { reveals.push({ href: entry.link.href, options }); },
                };
            }
            if (entry.link) { entry.link.href = href; entry.link.isConnected = true; }
            entry.host ||= { classList: { contains: value => isRow && value === 'board-row' },
                querySelector: () => entry.link, scrollIntoView() {} };
            entry.host.parentElement = host;
            currentRows.set(key, entry);
            return entry.host;
        });
        for (const [key, previous] of previousRows) {
            if (currentRows.get(key) !== previous && previous.link) {
                previous.link.isConnected = false;
                // Native removal of a focused element returns focus to BODY
                // without synthesizing a user blur to another control.
                if (document.activeElement === previous.link) document.activeElement = document.body;
            }
        }
        previousRows = currentRows;
        root.attrs.ref.current = host;
        disposeEffects();
        for (const effect of effects) {
            const cleanup = effect();
            if (typeof cleanup === 'function') cleanups.push(cleanup);
        }
        assert.equal(getEventListeners(window, 'resize').length, 1, 'only the current resize handler remains');
        return tree;
    }
    render();
    return { render, requests, reveals, focusCalls, get options() { return options; },
        get activeElement() { return document.activeElement; },
        placeCatalog(index, geometry) { previousRows.get('row-' + index).geometry = geometry; },
        scrollCatalog(index, geometry) { this.placeCatalog(index, geometry); root.attrs.onScroll({ currentTarget: root.attrs.ref.current }); },
        catalogRect(index) { return previousRows.get('row-' + index).link.getBoundingClientRect(); },
        get focused() { return document.activeElement === document.body ? null : document.activeElement.href || document.activeElement.id; },
        focusCatalog(index) { previousRows.get('row-' + index).link.focus(); },
        focusOutside() { setFocus({ id: 'outside', isConnected: true, closest: () => null }); },
        focusHomeControl() { setFocus({ id: 'home-control', isConnected: true, parentElement: root.attrs.ref.current, closest: () => null }); },
        blurToBody() { root.attrs.onBlurCapture?.({ target: document.activeElement, relatedTarget: null }); document.activeElement = document.body; },
        blurWindow() { documentFocused = false; },
        leaveHome() { routeActive = false; render(); },
        get scrollTabIndex() { return root.attrs.tabIndex; },
        get rows() { return nodes(tree).filter(node => String(node.attrs.className || '').split(' ').includes('board-row')); },
        get more() { return nodes(tree).find(node => node.type === 'button' && text(node.children) === 'More catalogues'); },
        get status() { return text(nodes(tree).filter(node => node.attrs.role === 'status')); },
        expand() { assert.ok(this.more, 'native More catalogues button exists'); this.more.attrs.onClick(); render(); },
        update(next) { catalogs = next; render(); },
    };
}

test('Home initially renders only six catalogue previews and clamps actual preload requests to those original indices', () => {
    const catalogs = Array.from({ length: 19 }, (_, index) => row(index));
    const h = harness(catalogs);
    assert.equal(h.rows.length, 6);
    assert.deepEqual(Array.from(h.options.catalogs, catalog => catalog.id), catalogs.slice(0, 6).map(catalog => catalog.id));
    assert.equal(h.requests.at(-1).end, 5);
    assert.match(h.status, /Showing 6 of 19 catalogues/);
    assert.equal(h.more.attrs.type, 'button');
});

test('hidden empty catalogues retain provider indices and cannot cause a later hidden preview to preload', () => {
    const catalogs = Array.from({ length: 12 }, (_, index) => [0, 2, 7].includes(index) ? empty(index) : row(index));
    const h = harness(catalogs);
    assert.deepEqual(h.rows.map(node => node.attrs.catalog.id), [1, 3, 4, 5, 6, 8].map(index => 'catalogue-' + index));
    assert.equal(h.options.catalogs.length, 9);
    assert.equal(h.requests.at(-1).end, 8);
    assert.equal(h.options.catalogs[8], catalogs[8]);
});

test('More catalogues adds six, keeps exact native links, and focuses the first new row', () => {
    const h = harness(Array.from({ length: 19 }, (_, index) => row(index)));
    h.expand();
    assert.equal(h.rows.length, 12);
    assert.equal(h.requests.at(-1).end, 11);
    assert.equal(h.focused, '#/discover/provider/movie/catalogue-6');
    assert.match(h.status, /Showing 12 of 19 catalogues/);
    h.expand();
    assert.equal(h.rows.length, 18);
    assert.equal(h.focused, '#/discover/provider/movie/catalogue-12');
    h.expand();
    assert.equal(h.rows.length, 19);
    assert.equal(h.focused, '#/discover/provider/movie/catalogue-18');
    assert.equal(h.more, undefined);
    assert.match(h.status, /Showing 19 of 19 catalogues/);
});

test('empty results refill the bounded preview without rendering a wall of later loading rows', () => {
    const catalogs = Array.from({ length: 14 }, (_, index) => row(index));
    const h = harness(catalogs);
    h.update(catalogs.map((catalog, index) => index < 3 ? empty(index) : catalog));
    assert.equal(h.rows.length, 6);
    assert.deepEqual(h.rows.map(node => node.attrs.catalog.id), [3, 4, 5, 6, 7, 8].map(index => 'catalogue-' + index));
    assert.equal(h.requests.at(-1).end, 8);
    assert.match(h.status, /Showing 6 of 11 catalogues/);
});

test('Cinema Home waits for More after each six provider slots even when every response is empty', () => {
    const catalogs = Array.from({ length: 13 }, (_, index) => row(index));
    const h = harness(catalogs, { cinema: true });
    for (let i = 0; i < catalogs.length; i++) {
        const end = Math.min(6 * (Math.floor(i / 6) + 1), catalogs.length) - 1;
        assert.equal(h.requests.at(-1).end, end);
        catalogs[i] = empty(i);
        h.update(catalogs.slice());
        assert.ok(h.requests.every(range => range.end <= end));
        if (i !== end) continue;
        assert.equal(h.rows.length, 0);
        if (i === catalogs.length - 1) break;
        assert.equal(h.status, i === 5 ? '7 catalogues left to try' : '1 catalogue left to try');
        h.expand();
        assert.equal(h.focused, row(i + 1).deepLinks.discover);
    }
    assert.equal(h.more, undefined);
});

test('an empty Cinema batch announces the remaining catalogue count in English and Arabic', () => {
    for (const [remaining, english, arabic] of [
        [1, '1 catalogue left to try', 'بقي فهرس واحد للتجربة'],
        [2, '2 catalogues left to try', 'بقي فهرسان للتجربة'],
        [7, '7 catalogues left to try', 'بقي 7 فهارس للتجربة'],
        [11, '11 catalogues left to try', 'بقي 11 فهرسًا للتجربة'],
        [301, '301 catalogues left to try', 'بقي 301 فهرس للتجربة'],
    ]) {
        const catalogs = Array.from({ length: 6 + remaining }, (_, i) => i < 6 ? empty(i) : row(i));
        assert.equal(harness(catalogs, { cinema: true }).status, english);
        assert.equal(harness(catalogs, { cinema: true, language: 'ar-SA' }).status, arabic);
    }
});

test('Cinema Home keeps loaded rows and original provider indices across partial batches', () => {
    const catalogs = Array.from({ length: 14 }, (_, index) => row(index));
    catalogs[0].content = { type: 'Ready', content: [{ id: 'kept', type: 'movie', name: 'Kept' }] };
    catalogs[1].content = { type: 'Ready', content: [] };
    catalogs[3] = empty(3);
    const h = harness(catalogs, { cinema: true });
    assert.deepEqual(h.rows.map(node => node.attrs.key), [0, 2, 4, 5]);
    assert.match(h.status, /Showing 4 of 12 catalogues/);
    assert.equal(h.requests.at(-1).end, 5);
    h.expand();
    assert.equal(h.focused, row(6).deepLinks.discover);
    catalogs[6] = empty(6);
    h.update(catalogs.slice());
    assert.equal(h.focused, row(7).deepLinks.discover);
    assert.equal(h.requests.at(-1).end, 11);
    assert.equal(h.rows[0].attrs.catalog.content.content[0].id, 'kept');
    assert.match(h.status, /Showing 9 of 11 catalogues/);
    h.expand();
    assert.equal(h.requests.at(-1).end, 13);
    assert.equal(h.more, undefined);
});

test('Cinema Home skips the built-in YouTube channel without shifting the provider range or hiding other errors', () => {
    const catalogs = Array.from({ length: 8 }, (_, index) => row(index));
    catalogs[4] = { ...row(4), type: 'channel', addon: { manifest: { id: 'com.linvo.stremiochannels' } } };
    catalogs[5].content = { type: 'Err', content: 'HTTP 503' };
    const h = harness(catalogs, { cinema: true });
    assert.deepEqual(h.rows.map(node => node.attrs.key), [0, 1, 2, 3, 5]);
    assert.match(h.status, /Showing 5 of 7 catalogues/);
    assert.deepEqual(h.requests.map(({ start, end }) => [start, end]), [[0, 3], [5, 5]]);
    h.expand();
    assert.equal(h.focused, row(6).deepLinks.discover);
    assert.equal(h.requests.at(-1).end, 7);
    assert.ok(h.requests.every(({ start, end }) => end < 4 || start > 4));
    const regular = harness(catalogs);
    assert.deepEqual(regular.rows.map(node => node.attrs.key), [0, 1, 2, 3, 4, 5]);
    assert.deepEqual(regular.requests.map(({ start, end }) => [start, end]), [[0, 5]]);
});

test('small and empty catalogues need no pagination control or extra empty rows', () => {
    for (const size of [0, 1, 6]) {
        const h = harness(Array.from({ length: size }, (_, index) => row(index)));
        assert.equal(h.rows.length, size);
        assert.equal(h.more, undefined);
    }
});


test('a newly exposed loading catalogue keeps its React row and native header link identity when results arrive', () => {
    const catalogs = Array.from({ length: 13 }, (_, index) => row(index));
    const h = harness(catalogs);
    h.expand();
    const before = h.rows[6];
    h.update(catalogs.map((catalog, index) => index === 6 ? { ...catalog, content: { type: 'Ready', content: [
        { id: 'loaded-movie', type: 'movie', name: 'Loaded movie', posterShape: 'poster' },
    ] } } : catalog));
    const after = h.rows[6];
    assert.equal(before.type, after.type, 'Replacing the row component unmounts its focused header link');
    assert.equal(before.attrs.key, after.attrs.key);
    assert.equal(before.attrs.catalog.deepLinks.discover, after.attrs.catalog.deepLinks.discover);
});

const emptyResponses = [
    ['string EmptyContent', { type: 'Err', content: 'EmptyContent' }],
    ['tagged EmptyContent', { type: 'Err', content: { type: 'EmptyContent' } }],
    ['Ready empty array', { type: 'Ready', content: [] }],
];
for (const [label, content] of emptyResponses) {
    test('More retains catalogue focus when its first new row resolves to ' + label, () => {
        const catalogs = Array.from({ length: 13 }, (_, index) => row(index));
        const h = harness(catalogs);
        h.expand();
        assert.equal(h.focused, row(6).deepLinks.discover);
        h.update(catalogs.map((catalog, index) => index === 6 ? { ...catalog, content } : catalog));
        assert.equal(h.focused, row(7).deepLinks.discover, 'removed focused preview must move to the next exposed catalogue');
        assert.equal(h.rows.length, 12, 'empty results refill within the existing twelve-preview budget');
        assert.equal(h.requests.at(-1).end, 12, 'original provider indices still bound the final exposed catalogue');
        assert.deepEqual(h.rows.map((node) => node.attrs.catalog.id), catalogs.filter((_, index) => index !== 6).map((catalog) => catalog.id));
    });
}

test('a late empty first preview does not steal deliberate focus inside or outside Home', () => {
    for (const [, content] of emptyResponses) {
        for (const destination of ['catalogue', 'outside']) {
            const catalogs = Array.from({ length: 13 }, (_, index) => row(index));
            const h = harness(catalogs);
            h.expand();
            if (destination === 'catalogue') h.focusCatalog(8); else h.focusOutside();
            const focused = h.focused;
            h.update(catalogs.map((catalog, index) => index === 6 ? { ...catalog, content } : catalog));
            assert.equal(h.focused, focused);
        }
    }
});

test('empty resolution does not reclaim focus after null-target blur or loss of document focus', () => {
    for (const [, content] of emptyResponses) {
        for (const leave of ['blurToBody', 'blurWindow']) {
            const catalogs = Array.from({ length: 13 }, (_, index) => row(index));
            const h = harness(catalogs);
            h.expand();
            h[leave]();
            h.update(catalogs.map((catalog, index) => index === 6 ? { ...catalog, content } : catalog));
            assert.equal(h.focused, null, 'an asynchronous catalogue result cannot undo deliberate focus departure');
        }
    }
});

test('an entirely empty new batch falls back to a remaining catalogue without expanding the budget', () => {
    const catalogs = Array.from({ length: 13 }, (_, index) => row(index));
    const h = harness(catalogs);
    h.expand();
    h.update(catalogs.map((catalog, index) => index >= 6 ? empty(index) : catalog));
    assert.equal(h.focused, row(5).deepLinks.discover);
    assert.equal(h.rows.length, 6);
    assert.equal(h.more, undefined);
    assert.equal(h.requests.at(-1).end, 6, 'the existing one-row preload may include the already exposed empty original index');
});

test('an empty Home keeps focus on its existing scroll region when no catalogue remains', () => {
    const catalogs = Array.from({ length: 13 }, (_, index) => row(index));
    const h = harness(catalogs);
    h.expand();
    h.update(catalogs.map((_, index) => empty(index)));
    assert.equal(h.rows.length, 0);
    assert.equal(h.more, undefined);
    assert.equal(h.scrollTabIndex, -1, 'the programmatic fallback must be natively focusable without adding a Tab stop');
    assert.equal(h.focused, 'catalogues');
});

test('a retained inactive Home cannot reclaim focus when its catalogue finishes empty', () => {
    const catalogs = Array.from({ length: 13 }, (_, index) => row(index));
    const h = harness(catalogs);
    h.expand();
    h.leaveHome();
    h.update(catalogs.map((catalog, index) => index === 6 ? empty(index) : catalog));
    assert.equal(h.focused, null);
});


test('an earlier empty catalogue reveals the current native-tabbed control without refocusing it', () => {
    const catalogs = Array.from({ length: 13 }, (_, index) => row(index));
    const h = harness(catalogs);
    h.expand();
    h.focusCatalog(8); // Native Tab has cancelled More's original focus ownership.
    h.placeCatalog(8, { top: 822.15625 });
    assert.ok(h.catalogRect(8).bottom < 900, 'native focus was fully visible before the upstream result');
    const focused = h.activeElement, focusCount = h.focusCalls.length;
    h.placeCatalog(8, { top: 864.890625 }); // Observed post-resolution geometry from the emitted app.
    h.update(catalogs.map((catalog, index) => index === 6 ? empty(index) : catalog));
    assert.equal(h.activeElement, focused, 'the same surviving native control keeps focus');
    assert.equal(h.focusCalls.length, focusCount, 'visibility repair never calls focus');
    assert.equal(h.reveals.length, 1);
    assert.equal(h.reveals[0].href, row(8).deepLinks.discover);
    assert.equal(h.reveals[0].options.block, 'nearest');
    assert.equal(h.reveals[0].options.inline, 'nearest');
    assert.equal(h.rows.length, 12);
    assert.equal(h.requests.at(-1).end, 12);
});

test('catalogue layout does not scroll visible controls, unrelated focus, blurred windows or inactive Home', () => {
    for (const state of ['visible', 'outside', 'home-control', 'blurred', 'inactive']) {
        const catalogs = Array.from({ length: 13 }, (_, index) => row(index));
        const h = harness(catalogs);
        h.expand(); h.focusCatalog(8);
        if (state !== 'visible') h.placeCatalog(8, { top: 864.890625 });
        if (state === 'outside') h.focusOutside();
        if (state === 'home-control') h.focusHomeControl();
        if (state === 'blurred') h.blurWindow();
        if (state === 'inactive') h.leaveHome();
        const focused = h.activeElement, focusCount = h.focusCalls.length;
        h.update(catalogs.map((catalog, index) => index === 6 ? empty(index) : catalog));
        assert.equal(h.activeElement, focused, state + ': native focus is preserved');
        assert.equal(h.focusCalls.length, focusCount, state + ': no new focus call');
        assert.equal(h.reveals.length, 0, state + ': no unsolicited scroll');
    }
});


test('a deliberate scroll away cancels catalogue visibility recovery before an empty result', () => {
    const catalogs = Array.from({ length: 13 }, (_, index) => row(index));
    const h = harness(catalogs);
    h.expand(); h.focusCatalog(8);
    const focused = h.activeElement, focusCount = h.focusCalls.length;
    h.scrollCatalog(8, { top: 864.890625 });
    h.update(catalogs.map((catalog, index) => index === 6 ? empty(index) : catalog));
    assert.equal(h.activeElement, focused);
    assert.equal(h.focusCalls.length, focusCount);
    assert.equal(h.reveals.length, 0, 'a content response must not undo deliberate scrolling');
});

test('an unchanged rendered catalogue sequence does not reveal focus on an unrelated rerender', () => {
    const catalogs = Array.from({ length: 13 }, (_, index) => row(index));
    const h = harness(catalogs);
    h.expand(); h.focusCatalog(8);
    const focused = h.activeElement, focusCount = h.focusCalls.length;
    h.placeCatalog(8, { top: 864.890625 });
    h.update(catalogs.slice());
    assert.equal(h.activeElement, focused);
    assert.equal(h.focusCalls.length, focusCount);
    assert.equal(h.reveals.length, 0);
});


const readyCatalog = catalog => ({ ...catalog, content: { type: 'Ready', content: [
    { id: 'owned-' + catalog.id, type: 'movie', name: 'Owned catalogue item', posterShape: 'poster' },
] } });

test('a loading result reveals the native-tabbed control when row height changes without any index change', () => {
    const catalogs = Array.from({ length: 13 }, (_, index) => row(index));
    const h = harness(catalogs);
    h.expand(); h.placeCatalog(8, { top: 822.15625 }); h.focusCatalog(8);
    const focused = h.activeElement, focusCount = h.focusCalls.length;
    const beforeIds = h.rows.map(node => node.attrs.catalog.id);
    h.placeCatalog(8, { top: 864.890625 });
    h.update(catalogs.map((catalog, index) => index === 7 ? readyCatalog(catalog) : catalog));
    assert.deepEqual(h.rows.map(node => node.attrs.catalog.id), beforeIds, 'the surviving catalogue indices did not change');
    assert.equal(h.activeElement, focused, 'native Tab ownership remains on its chosen control');
    assert.equal(h.focusCalls.length, focusCount, 'a loaded row must not refocus More\'s original target');
    assert.equal(h.reveals.length, 1, 'the real Loading-to-Ready transition must reveal the clipped current control');
    assert.equal(h.reveals[0].href, row(8).deepLinks.discover);
    assert.equal(h.reveals[0].options.block, 'nearest');
    assert.equal(h.reveals[0].options.inline, 'nearest');
});

test('separately arriving ready and empty results keep the same native control visible through both changes', () => {
    const catalogs = Array.from({ length: 13 }, (_, index) => row(index));
    const h = harness(catalogs);
    h.expand(); h.placeCatalog(8, { top: 822.15625 }); h.focusCatalog(8);
    const focused = h.activeElement, focusCount = h.focusCalls.length;
    const ready = catalogs.map((catalog, index) => index === 7 ? readyCatalog(catalog) : catalog);
    h.placeCatalog(8, { top: 864.890625 }); h.update(ready);
    assert.equal(h.reveals.length, 1, 'the first content response must not discard visible-focus eligibility');
    // The native nearest reveal produces a real scroll event before the next response.
    h.scrollCatalog(8, { top: 852.890625 });
    h.placeCatalog(8, { top: 864.890625 });
    h.update(ready.map((catalog, index) => index === 6 ? empty(index) : catalog));
    assert.equal(h.reveals.length, 2, 'the later empty response can also repair the same surviving target');
    assert.ok(h.reveals.every(reveal => reveal.href === row(8).deepLinks.discover));
    assert.equal(h.activeElement, focused); assert.equal(h.focusCalls.length, focusCount);
    assert.equal(h.rows.length, 12); assert.equal(h.requests.at(-1).end, 12);
});

test('a ready result and empty removal in the same commit reveal once without changing the native focus owner', () => {
    const catalogs = Array.from({ length: 13 }, (_, index) => row(index));
    const h = harness(catalogs);
    h.expand(); h.placeCatalog(8, { top: 822.15625 }); h.focusCatalog(8);
    const focused = h.activeElement, focusCount = h.focusCalls.length;
    h.placeCatalog(8, { top: 864.890625 });
    h.update(catalogs.map((catalog, index) => index === 6 ? empty(index) : index === 7 ? readyCatalog(catalog) : catalog));
    assert.equal(h.reveals.length, 1); assert.equal(h.reveals[0].href, row(8).deepLinks.discover);
    assert.equal(h.activeElement, focused); assert.equal(h.focusCalls.length, focusCount);
    assert.equal(h.rows.length, 12); assert.equal(h.requests.at(-1).end, 12);
});

test('a native fractional-pixel landing remains eligible, but genuinely clipped prior focus is not revived', () => {
    for (const [top, expected] of [[856.953125, 1], [858.5, 0]]) {
        const catalogs = Array.from({ length: 13 }, (_, index) => row(index));
        const h = harness(catalogs);
        h.expand(); h.placeCatalog(8, { top }); h.focusCatalog(8);
        const focused = h.activeElement, focusCount = h.focusCalls.length;
        h.placeCatalog(8, { top: 864.890625 });
        h.update(catalogs.map((catalog, index) => index === 6 ? empty(index) : catalog));
        assert.equal(h.reveals.length, expected, 'prior bottom=' + (top + 44));
        assert.equal(h.activeElement, focused); assert.equal(h.focusCalls.length, focusCount);
    }
});

test('ready results respect deliberate scrolling, native focus departure, window blur and route ownership', () => {
    for (const state of ['scroll', 'outside', 'home-control', 'body', 'blurred', 'inactive']) {
        const catalogs = Array.from({ length: 13 }, (_, index) => row(index));
        const h = harness(catalogs);
        h.expand(); h.focusCatalog(8);
        if (state === 'scroll') h.scrollCatalog(8, { top: 864.890625 });
        else h.placeCatalog(8, { top: 864.890625 });
        if (state === 'outside') h.focusOutside();
        if (state === 'home-control') h.focusHomeControl();
        if (state === 'body') h.blurToBody();
        if (state === 'blurred') h.blurWindow();
        if (state === 'inactive') h.leaveHome();
        const focused = h.activeElement, focusCount = h.focusCalls.length;
        h.update(catalogs.map((catalog, index) => index === 7 ? readyCatalog(catalog) : catalog));
        assert.equal(h.reveals.length, 0, state + ': no asynchronous scroll override');
        assert.equal(h.activeElement, focused, state + ': no focus takeover');
        assert.equal(h.focusCalls.length, focusCount, state + ': no synthetic refocus');
    }
});
