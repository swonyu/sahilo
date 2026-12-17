// Exercises SearchBar callbacks through real TextInput/Button and installed memory/hash routers.
// DOM refs and unrelated providers are modeled; this does not emulate an OS IME.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { test, after } = require('node:test');
const { createSearchResultsHarness } = require('./helpers/searchResultsHarness.cjs');
const repo = path.resolve(__dirname, '../..');
const req = createRequire(path.join(repo, 'frontend/package.json'));
const React = req('react');
const { renderToStaticMarkup } = req('react-dom/server');
const ts = req('typescript');
const { Router } = req('react-router-dom');
const routerReq = createRequire(req.resolve('react-router'));
const { createMemoryHistory, createHashHistory } = routerReq('@remix-run/router');
const searchSource = path.join(repo, 'frontend/src/components/NavBar/HorizontalNavBar/SearchBar/SearchBar.js');
const initialRoute = '/search?search=fixture-query&unrelated=fixture#fragment';
const originalLayoutEffect = React.useLayoutEffect;
React.useLayoutEffect = effect => { effect(); };
after(() => {
    React.useLayoutEffect = originalLayoutEffect;
});

function fakeWindow(entries, initialIndex) {
    const stack = entries.map((entry, idx) => ({ url: new URL(`https://app.example.invalid/#${entry}`), state: { idx, key: `initial-${idx}`, usr: null } }));
    let cursor = initialIndex;
    const listeners = new Map();
    const hostCalls = [];
    const hostHistory = {
        get state() { return stack[cursor].state; },
        get length() { return stack.length; },
        pushState(state, unused, url) {
            const nextUrl = new URL(url, stack[cursor].url);
            assert.equal(nextUrl.origin, 'https://app.example.invalid');
            stack.splice(cursor + 1);
            stack.push({ url: nextUrl, state });
            cursor++;
            hostCalls.push({ method: 'pushState', url: nextUrl.href, index: state.idx });
        },
        replaceState(state, unused, url) {
            stack[cursor] = { url: url === undefined ? stack[cursor].url : new URL(url, stack[cursor].url), state };
            hostCalls.push({ method: 'replaceState', url: stack[cursor].url.href, index: state.idx });
        },
        go(delta) {
            cursor = Math.max(0, Math.min(stack.length - 1, cursor + delta));
            for (const handler of listeners.get('popstate') || []) handler({ type: 'popstate' });
        },
    };
    return {
        get location() { return stack[cursor].url; },
        history: hostHistory,
        document: { querySelector: () => null },
        addEventListener(name, callback) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(callback); },
        removeEventListener(name, callback) { listeners.get(name)?.delete(callback); },
        hostCalls,
    };
}

function adapter(kind, inactive = false, route = initialRoute) {
    const entries = inactive ? ['/services'] : ['/services', route];
    const index = entries.length - 1;
    if (kind === 'memory') {
        const history = createMemoryHistory({ initialEntries: entries, initialIndex: index, v5Compat: true });
        return { history, index: () => history.index, hostCalls: [] };
    }
    const window = fakeWindow(entries, index);
    const history = createHashHistory({ window, v5Compat: true });
    return { history, index: () => window.history.state.idx, hostCalls: window.hostCalls };
}

const styles = new Proxy({}, { get: (_, key) => String(key) });
function loadSource(filename, overrides = {}, options = {}) {
    const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        fileName: filename.endsWith('.js') ? filename + 'x' : filename,
        compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, esModuleInterop: true },
    }).outputText;
    const localReact = { ...React };
    if (options.captureHost) localReact.forwardRef = render => React.forwardRef((props, ref) => {
        const element = render(props, ref);
        options.captureHost(element, ref);
        return element;
    });
    if (options.captureRoot) localReact.memo = render => React.memo(props => {
        const element = render(props);
        options.captureRoot(element);
        return element;
    });
    if (options.states) localReact.useState = initial => {
        const [value, dispatch] = React.useState(initial);
        const record = { initial: value, updates: [] };
        options.states.push(record);
        return [value, update => { record.updates.push(update); dispatch(update); }];
    };
    const module = { exports: {} };
    vm.runInNewContext(compiled, { ...options.globals, module, exports: module.exports, require(name) {
        if (name === 'react') return localReact;
        if (Object.hasOwn(overrides, name)) return overrides[name];
        if (name === './styles') return styles;
        if (name.endsWith('.less')) return { __esModule: true, default: styles };
        return req(name);
    } }, { filename });
    return module.exports;
}

function harness(kind, inactive = false, choices = {}) {
    const a = adapter(kind, inactive, choices.route);
    const params = new URLSearchParams(a.history.location.search);
    const query = inactive ? undefined : params.get('search') ?? params.get('query');
    let input, root;
    const buttons = [], states = [], menu = { opened: 0, closed: 0 }, pasted = [];
    class HostElement {}
    const model = Object.assign(new HostElement(), {
        value: query || '', focused: 0, blurred: 0,
        focus() { this.focused++; },
        blur() {
            this.blurred++;
            document.activeElement = null;
            root.props.onBlurCapture?.({ currentTarget: { contains: () => false }, relatedTarget: null });
        },
    });
    const document = { activeElement: model };
    const TextInput = loadSource(path.join(repo, 'frontend/src/components/TextInput/TextInput.tsx'), {}, { captureHost(element, ref) {
        input = element;
        if (ref) ref.current = model; // explicit offline host-ref boundary for onChange
    } }).default;
    const Button = loadSource(path.join(repo, 'frontend/src/components/Button/Button.tsx'), {
        '../../router/toPath': { safeNavigationHref: value => value },
        'use-long-press': { LongPressEventType: { Pointer: 'pointer' }, useLongPress: () => () => ({}) },
    }, { captureHost: element => { buttons.push(element); }, globals: { document, HTMLElement: HostElement } }).default;
    const SearchBar = loadSource(searchSource, {
        'react-i18next': { useTranslation: () => ({ t: key => ({ SEARCH_OR_PASTE_LINK: 'Search or paste link', WORKSPACE_CLEAR_SEARCH: 'Clear search' })[key] || key }) },
        '@stremio/stremio-icons/react': { __esModule: true, default: () => null },
        'stremio/common/useRouteFocused': { default: () => true },
        'stremio/components/Button': { default: Button },
        'stremio/components/TextInput': { default: TextInput },
        'stremio/common/usePlayUrl': { default: () => ({ handlePlayUrl(value) { pasted.push(value); } }) },
        'stremio/common/CoreSuspender': { withCoreSuspender: component => component },
        './useSearchHistory': () => ({ items: choices.history || [], clear() {} }),
        './useLocalSearch': () => ({ items: choices.suggestions || [], search() {} }),
        'stremio/common/useBinaryState': initial => [Boolean(choices.history || choices.suggestions) || !!initial, () => { menu.opened++; }, () => { menu.closed++; }, () => {}],
    }, { states, captureRoot: element => { root = element; } });
    const events = [];
    const unlisten = a.history.listen(({ action, location }) => events.push({ action, pathname: location.pathname, search: location.search, hash: location.hash, index: a.index() }));
    const html = renderToStaticMarkup(React.createElement(Router, { location: a.history.location, navigator: a.history }, React.createElement(SearchBar, { query, active: !inactive })));
    const clear = buttons.find(element => element.props['aria-label'] === 'Clear search');
    if (!inactive) { assert.ok(input); assert.ok(clear); }
    const result = { ...a, input, root, clear, states, menu, pasted, model, events, buttons, html, dispose: unlisten };
    return result;
}

function event(value, native = {}, key = 'Enter') {
    const keyCode = native.keyCode ?? 13;
    return { key, keyCode, which: keyCode, nativeEvent: { isComposing: false, keyCode, ...native }, currentTarget: { value }, defaultPrevented: false, propagationStopped: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.propagationStopped = true; } };
}
for (const kind of ['memory', 'hash']) {
    test(`${kind}: Enter keeps the selected content type, canonical query and browser history`, () => {
        for (const type of ['all', 'video', 'books', 'manga']) {
            const route = `/search?query=old-title&type=${type}&unrelated=fixture#fragment`;
            for (const query of ['العربية 日本語 & ? # / + %', '']) {
                const h = harness(kind, false, { route });
                const composing = event(query, { isComposing: true, keyCode: 229 });
                h.input.props.onKeyDown(composing);
                assert.equal(h.index(), 1, 'composition must not change the selected scope or history');
                assert.equal(composing.defaultPrevented, false);
                h.input.props.onKeyDown(event(query));
                const params = new URLSearchParams(h.history.location.search);
                assert.equal(params.get('type'), type, 'changing the query must keep its content type');
                assert.equal(params.get('search'), query);
                assert.equal(params.has('query'), false, 'the legacy query alias must not survive a new submit');
                assert.equal(params.has('unrelated'), false, 'unrelated parameters retain their existing reset semantics');
                assert.equal(h.events.length, 1);
                assert.equal(h.index(), 2);
                const submitted = h.history.location.pathname + h.history.location.search;
                h.history.go(-1);
                assert.equal(h.history.location.pathname + h.history.location.search + h.history.location.hash, route);
                h.history.go(1);
                assert.equal(h.history.location.pathname + h.history.location.search, submitted);
                h.dispose();
            }
        }
    });
    test(`${kind}: unsupported content types do not become a new search scope`, () => {
        for (const type of ['unknown', 'Books', '']) {
            const h = harness(kind, false, { route: `/search?query=old-title&type=${type}` });
            h.input.props.onKeyDown(event('new title'));
            assert.equal(h.history.location.search, '?search=new+title');
            h.dispose();
        }
    });
    test(`${kind}: Clear deliberately resets a scoped search and Back restores it`, () => {
        const route = '/search?search=old-title&type=books';
        const h = harness(kind, false, { route });
        h.clear.props.onClick();
        assert.equal(h.history.location.pathname + h.history.location.search, '/search');
        assert.equal(h.events.length, 1);
        h.history.go(-1);
        assert.equal(h.history.location.pathname + h.history.location.search, route);
        h.dispose();
    });
    test(`${kind}: actual header submission keeps reading-only queries away from video catalogues`, async t => {
        for (const type of ['books', 'manga']) {
            const h = harness(kind, false, { route: `/search?query=old-title&type=${type}` });
            const results = await createSearchResultsHarness({ accountId: 'scope-fixture' });
            t.after(() => { h.dispose(); results.dispose(); });
            const query = `new ${type} العربية 日本語 & ? # / + %`;
            h.input.props.onKeyDown(event(query));
            const params = new URLSearchParams(h.history.location.search);
            const html = results.beginQuery(params);
            results.loadRenderedRows();
            await new Promise(resolve => setTimeout(resolve, 20));
            assert.equal(results.requests.filter(request => request.catalog).length, 0,
                'a query submitted from Books/Manga must not be sent to video add-ons');
            assert.match(html, new RegExp(`type=${type}[^\"]*\" aria-current=\"page\"`));
            assert.doesNotMatch(html, /data-loading-row|data-result-row/);
            assert.deepEqual(results.state().selected.extra, [['search', query]]);
            results.setResponse('ready');
            params.set('type', 'video');
            assert.match(results.beginQuery(params), /data-loading-row/);
            results.loadRenderedRows();
            await results.waitFor(state => state.catalogs.some(catalog => catalog.content?.type === 'Ready'));
            assert.ok(results.requests.some(request => request.catalog), 'an explicit switch to Movies & series must still load catalogues');
            assert.match(results.render(), /Synthetic matching title/);
            results.dispose(); h.dispose();
        }
    });
    for (const menuKind of ['history', 'suggestions']) {
        test(`${kind}: ${menuKind} pointer activation survives actual Button blur handling`, () => {
            for (const modifiers of [{}, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
                const route = '/search?search=current-title&type=video';
                const query = 'owned choice + 星 & 100%';
                const h = harness(kind, false, { route, [menuKind]: [
                    { query, deepLinks: { search: '#/search?query=' + encodeURIComponent(query) } },
                ] });
                try {
                    const link = h.buttons.find((button) => button.props.children === query);
                    let anchor;
                    function NativeLink() {
                        anchor = link.type.render(link.props, null);
                        return anchor;
                    }
                    renderToStaticMarkup(React.createElement(Router, {
                        location: h.history.location, navigator: h.history,
                    }, React.createElement(NativeLink)));
                    const pointer = Object.assign(event(''), { button: 0 }, modifiers);
                    anchor.props.onMouseDown(pointer);
                    assert.equal(h.menu.closed, 0, 'pointer down must keep the menu mounted until the native click');
                    assert.equal(h.model.blurred, 0, 'the shared Button must not synthesize a blur to BODY');
                    assert.equal(pointer.defaultPrevented, false, 'native pointer focus remains available');

                    // Model the browser's input-to-anchor focus transfer; the real
                    // shared Button handler above decides whether it may occur.
                    h.root.props.onBlurCapture({
                        currentTarget: { contains: (target) => target === anchor }, relatedTarget: anchor,
                    });
                    assert.equal(h.menu.closed, 0, 'native focus inside the panel does not dismiss it');
                    const click = Object.assign(event(''), { button: 0 }, modifiers);
                    anchor.props.onClick(click);
                    assert.equal(h.menu.closed, 1, 'activation closes the panel only once');
                    const modified = Object.keys(modifiers).length > 0;
                    if (modified) {
                        assert.equal(click.defaultPrevented, false, 'modified activation keeps native browser behavior');
                        assert.equal(h.events.length, 0, 'modified activation leaves the original tab route unchanged');
                        assert.equal(h.history.location.pathname + h.history.location.search, route);
                    } else {
                        assert.equal(h.events.length, 1, 'the actual router Link handles ordinary activation');
                        const selected = new URLSearchParams(h.history.location.search);
                        assert.equal(selected.get('query'), query);
                        assert.equal(selected.get('type'), 'video');
                    }
                } finally {
                    h.dispose();
                }
            }
        });
        test(`${kind}: ${menuKind} links preserve encoded Unicode and the core query alias`, () => {
            const query = 'العربية 日本語 & ? # / + %';
            const deepLink = `#/search?query=${encodeURIComponent(query)}`;
            const h = harness(kind, false, { [menuKind]: [{ query, deepLinks: { search: deepLink } }] });
            const link = h.buttons.find(button => button.props.children === query);
            assert.ok(link, 'the actual Button must render the menu entry');
            assert.equal(link.type, req('react-router-dom').Link);
            assert.equal(link.props.to, deepLink.slice(1));
            assert.ok(h.html.includes(`href="${kind === 'hash' ? deepLink : deepLink.slice(1)}"`));
            const actions = [];
            const useSearch = loadSource(path.join(repo, 'frontend/src/routes/Search/useSearch.js'), {
                'stremio/core': { useCore: () => ({ transport: { dispatch() {} } }) },
                'stremio/common': { useModelState: ({ action }) => { actions.push(action); return {}; } },
            });
            function SearchRouteProbe() {
                useSearch(new URLSearchParams(new URL(link.props.to, 'https://app.example.invalid').search));
                return null;
            }
            renderToStaticMarkup(React.createElement(SearchRouteProbe));
            assert.equal(actions.length, 1);
            assert.equal(actions[0].action, 'Load');
            assert.equal(actions[0].args.model, 'CatalogsWithExtra');
            assert.deepEqual(Array.from(actions[0].args.args.extra, pair => Array.from(pair)), [['search', query]]);
            link.props.onClick();
            assert.equal(h.menu.closed, 1);
            assert.equal(h.events.length, 0, 'the close callback itself must not add a second navigation');
            h.dispose();
        });
    }
    test(`${kind}: ordinary Enter still submits when composition metadata is absent`, () => {
        const h = harness(kind);
        const key = event('العربية');
        delete key.nativeEvent;
        h.input.props.onKeyDown(key);
        assert.equal(h.index(), 2);
        assert.equal(h.events.length, 1);
        assert.equal(new URLSearchParams(h.history.location.search).get('search'), 'العربية');
        assert.equal(key.defaultPrevented, true);
        assert.equal(h.menu.closed, 1);
        h.dispose();
    });
    test(`${kind}: actual history distinguishes same-URL push from replace`, () => {
        const a = adapter(kind);
        const before = a.index();
        a.history.replace(a.history.location);
        assert.equal(a.index(), before, 'replace must retain index');
        a.history.push(a.history.location);
        assert.equal(a.index(), before + 1, 'same-URL push must add exactly one index');
        if (kind === 'hash') assert.deepEqual(a.hostCalls.map(call => call.method), ['replaceState', 'pushState']);
    });
    test(`${kind}: ordinary and empty-query Enter preserve existing submit semantics`, () => {
        for (const value of ['confirmed العربية', '']) {
            const h = harness(kind);
            const key = event(value);
            h.input.props.onKeyDown(key);
            assert.equal(h.index(), 2);
            assert.equal(new URLSearchParams(h.history.location.search).get('search'), value);
            assert.equal(h.events.length, 1);
            assert.equal(key.defaultPrevented, true);
            assert.deepEqual(h.states[0].updates, [value]);
            assert.equal(h.menu.closed, 1);
            h.dispose();
        }
    });
    test(`${kind}: native composition-confirmation Enter neither submits nor prevents commit`, () => {
        const h = harness(kind);
        const key = event('構成中', { isComposing: true, keyCode: 13 });
        h.input.props.onKeyDown(key);
        assert.equal(h.index(), 1);
        assert.equal(h.events.length, 0);
        assert.equal(key.defaultPrevented, false, 'native composition confirmation must keep its default');
        assert.deepEqual(h.states[0].updates, []);
        assert.equal(h.menu.closed, 0);
        h.dispose();
    });
    test(`${kind}: keyCode 229 confirmation is not treated as a Search submission`, () => {
        const h = harness(kind);
        const key = event('構成中', { isComposing: false, keyCode: 229 });
        h.input.props.onKeyDown(key);
        assert.equal(h.index(), 1);
        assert.equal(h.events.length, 0);
        assert.equal(key.defaultPrevented, false);
        h.dispose();
    });
    test(`${kind}: composition confirmation followed by a genuine Enter submits final text once`, () => {
        const h = harness(kind);
        const confirming = event('構成中', { isComposing: true, keyCode: 229 });
        h.input.props.onKeyDown(confirming);
        h.model.value = '構成済み العربية';
        h.input.props.onChange({ target: h.model });
        const submit = event(h.model.value, { isComposing: false, keyCode: 13 });
        h.input.props.onKeyDown(submit);
        assert.equal(h.index(), 2);
        assert.equal(h.events.length, 1);
        assert.equal(new URLSearchParams(h.history.location.search).get('search'), h.model.value);
        assert.equal(confirming.defaultPrevented, false);
        assert.equal(submit.defaultPrevented, true);
        assert.equal(h.menu.opened, 1);
        assert.equal(h.menu.closed, 1);
        h.dispose();
    });
    test(`${kind}: typing, non-Enter and paste retain their callbacks without route writes`, () => {
        const h = harness(kind);
        h.model.value = 'unsubmitted draft';
        h.input.props.onChange({ target: h.model });
        const typed = event(h.model.value, {}, 'a');
        h.input.props.onKeyDown(typed);
        h.input.props.onPaste({ clipboardData: { getData: type => { assert.equal(type, 'text'); return 'https://media.example.invalid/synthetic.mp4'; } } });
        assert.equal(h.index(), 1);
        assert.equal(h.events.length, 0);
        assert.deepEqual(h.states[0].updates, ['unsubmitted draft']);
        assert.equal(h.menu.opened, 1);
        assert.equal(typed.defaultPrevented, false);
        assert.deepEqual(h.pasted, ['https://media.example.invalid/synthetic.mp4']);
        h.dispose();
    });
    test(`${kind}: keyboard Clear empties draft once and Back/Forward restore the expected routes`, () => {
        const h = harness(kind);
        h.model.value = 'unsubmitted draft';
        h.input.props.onChange({ target: h.model });
        const key = event('');
        key.currentTarget = { click() { h.clear.props.onClick({ nativeEvent: {} }); } };
        h.clear.props.onKeyDown(key);
        assert.equal(h.history.location.pathname, '/search');
        assert.equal(h.history.location.search, '');
        assert.equal(h.history.location.hash, '');
        assert.deepEqual(h.states[0].updates, ['unsubmitted draft', '']);
        assert.equal(h.events.filter(item => item.action === 'PUSH').length, 1, 'one clear must produce one actual history push');
        assert.equal(h.index(), 2);
        h.history.go(-1);
        assert.equal(h.history.location.pathname + h.history.location.search + h.history.location.hash, initialRoute);
        h.history.go(1);
        assert.equal(h.history.location.pathname + h.history.location.search + h.history.location.hash, '/search');
        assert.equal(key.defaultPrevented, true);
        h.dispose();
    });
    test(`${kind}: inactive Search entry retains Enter and Space activation`, () => {
        for (const value of ['Enter', ' ']) {
            const h = harness(kind, true);
            const key = event('', {}, value);
            assert.equal(h.root.props.role, 'button');
            assert.equal(h.buttons.length, 0, 'inactive Search has one focus/activation target');
            h.root.props.onKeyDown(key);
            assert.equal(h.index(), 1);
            assert.equal(h.events.length, 1);
            assert.equal(h.history.location.pathname, '/search');
            assert.equal(key.defaultPrevented, true);
            h.dispose();
        }
    });
}

for (const kind of ['memory', 'hash']) {
    for (const menuKind of ['history', 'suggestions']) {
        test(`${kind}: choosing ${menuKind} retains the supported scope and exact native query`, () => {
            const query = 'العربية 日本語 & ? # / + %';
            const deepLink = `#/search?query=${encodeURIComponent(query)}&source=retained#section`;
            for (const type of ['all', 'video', 'books', 'manga']) {
                const route = `/search?search=old-title&type=${type}`;
                const h = harness(kind, false, { route, [menuKind]: [{ query, deepLinks: { search: deepLink } }] });
                const link = h.buttons.find((button) => button.props.children === query);
                assert.ok(link);
                assert.equal(link.type, req('react-router-dom').Link, 'history/suggestions remain native navigation links');
                const target = new URL(link.props.to, 'https://app.example.invalid');
                assert.equal(target.pathname, '/search');
                assert.equal(target.searchParams.get('type'), type);
                assert.equal(target.searchParams.get('query'), query);
                assert.equal(target.searchParams.has('search'), false, 'preserve the supplied core alias');
                assert.equal(target.searchParams.get('source'), 'retained');
                assert.equal(target.hash, '#section');
                for (const modifier of ['ctrlKey', 'metaKey', 'shiftKey']) {
                    const click = { [modifier]: true, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
                    link.props.onClick(click);
                    assert.equal(click.defaultPrevented, false, 'leave modified navigation to the native link');
                }
                assert.equal(h.history.location.pathname + h.history.location.search, route, 'closing history must not imperatively navigate');
                assert.equal(h.events.length, 0);
                h.dispose();
            }
        });
    }

    test(`${kind}: Escape dismisses an open search panel without clearing or navigating`, () => {
        for (const from of ['input', 'entry']) {
            const route = '/search?query=owned-title&type=video';
            const h = harness(kind, false, { route, history: [{ query: 'owned-title', deepLinks: { search: '#/search?query=owned-title' } }] });
            assert.equal(typeof h.root.props.onKeyDown, 'function', 'the active search panel needs keyboard dismissal');
            const key = event('owned-title', { keyCode: 27 }, 'Escape');
            key.target = from === 'input' ? h.model : { tagName: 'A' };
            h.root.props.onKeyDown(key);
            assert.equal(key.defaultPrevented, true);
            assert.equal(key.propagationStopped, true);
            assert.equal(h.menu.closed, 1);
            assert.equal(h.model.focused, 1, 'Escape leaves the input ready for editing');
            assert.equal(h.model.value, 'owned-title');
            assert.deepEqual(h.states[0].updates, []);
            assert.equal(h.history.location.pathname + h.history.location.search, route);
            assert.equal(h.events.length, 0);
            h.dispose();
        }
    });

    test(`${kind}: leaving search closes the panel but moving within it preserves focus`, () => {
        const route = '/search?search=owned-title&type=video';
        const h = harness(kind, false, { route, history: [{ query: 'owned-title', deepLinks: { search: '#/search?query=owned-title' } }] });
        assert.equal(typeof h.root.props.onBlurCapture, 'function', 'a keyboard user can leave the panel without an outside click');
        const inside = { tagName: 'A' };
        const currentTarget = { contains: (target) => target === inside || target === h.model };
        h.root.props.onBlurCapture({ currentTarget, relatedTarget: inside });
        assert.equal(h.menu.closed, 0);
        h.root.props.onBlurCapture({ currentTarget, relatedTarget: { tagName: 'BUTTON' } });
        assert.equal(h.menu.closed, 1);
        assert.equal(h.model.focused, 0, 'focus leaving the component must not be stolen back');
        assert.equal(h.history.location.pathname + h.history.location.search, route);
        assert.equal(h.events.length, 0);
        h.dispose();
    });

    test(`${kind}: Escape keeps native composition and a closed panel untouched`, () => {
        for (const choices of [{}, { history: [{ query: 'owned-title', deepLinks: { search: '#/search?query=owned-title' } }] }]) {
            const h = harness(kind, false, choices);
            const key = event(h.model.value, choices.history ? { isComposing: true, keyCode: 229 } : { keyCode: 27 }, 'Escape');
            h.root.props.onKeyDown?.(key);
            assert.equal(key.defaultPrevented, false);
            assert.equal(key.propagationStopped, false);
            assert.equal(h.menu.closed, 0);
            assert.equal(h.model.focused, 0);
            assert.equal(h.events.length, 0);
            h.dispose();
        }
    });
}
