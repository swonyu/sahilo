const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const babel = require('@babel/core');
const ts = require('typescript');

const styles = new Proxy({}, { get: (_, key) => key });
const translation = { useTranslation: () => ({ t: (key) => key, i18n: { language: 'en' } }) };
const sourcePath = (file) => path.join(__dirname, '../src', file);
const nodes = (tree) => Array.isArray(tree) ? tree.flatMap(nodes)
    : tree && typeof tree === 'object' ? [tree, ...nodes(tree.children)] : [];
const findNode = (tree, predicate) => {
    const node = nodes(tree).find(predicate);
    assert.ok(node, 'expected a rendered element');
    return node;
};

function load(file, react, mocks, globals = {}) {
    const filename = sourcePath(file);
    const input = fs.readFileSync(filename, 'utf8');
    const output = file.endsWith('.tsx')
        ? ts.transpileModule(input, {
            fileName: filename,
            compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
        }).outputText
        : babel.transformSync(input, {
            configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')],
        }).code;
    const module = { exports: {} };
    vm.runInNewContext(output, {
        module, exports: module.exports, Event, ...globals,
        require(name) {
            if (name === 'react') return react;
            if (name === 'react-i18next') return translation;
            if (Object.hasOwn(mocks, name)) return mocks[name];
            if (name.endsWith('.less')) return styles;
            if (name.startsWith('.')) return require(path.resolve(path.dirname(filename), name));
            return require(name);
        },
    }, { filename });
    return module.exports.default || module.exports;
}

// Follow the existing lifecycle tests: render the real component with controlled
// hook commits and assign its host refs explicitly. DOM focus is browser coverage.
function mount(file, mocks = {}, globals = {}) {
    const slots = [];
    let cursor = 0;
    let pendingEffects;
    const react = {
        createElement: (type, attrs, ...children) => ({ type, attrs: attrs || {}, children }),
        Fragment: Symbol('Fragment'),
        lazy: () => Symbol('Lazy route'),
        memo: (component) => component,
        useRef(initial) {
            const index = cursor++;
            return slots[index] ??= { current: initial };
        },
        useState(initial) {
            const index = cursor++;
            if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
            return [slots[index], (value) => {
                slots[index] = typeof value === 'function' ? value(slots[index]) : value;
            }];
        },
        useMemo(makeValue, deps) {
            const index = cursor++;
            if (!slots[index] || deps.some((value, i) => value !== slots[index].deps[i])) {
                slots[index] = { deps, value: makeValue() };
            }
            return slots[index].value;
        },
        useCallback(callback, deps) {
            return this.useMemo(() => callback, deps);
        },
        useEffect(effect, deps) {
            const index = cursor++;
            if (!slots[index] || deps.some((value, i) => value !== slots[index].deps[i])) {
                pendingEffects.push(() => {
                    slots[index]?.cleanup?.();
                    slots[index] = { deps, cleanup: effect() };
                });
            }
        },
        useLayoutEffect(effect, deps) { this.useEffect(effect, deps); },
    };
    if (file.endsWith('/NavMenu.js')) {
        mocks = { ...mocks, 'stremio/common/useBinaryState': load('common/useBinaryState.js', react, {}) };
    }
    const Component = load(file, react, mocks, globals);
    return (props) => {
        cursor = 0;
        pendingEffects = [];
        const tree = Component(props);
        for (const effect of pendingEffects) effect();
        return tree;
    };
}

test('overlapping route transitions can skip animation without rejecting or losing the latest route', async () => {
    let location = { pathname: '/library', search: '', key: 'initial' };
    let navigationType = 'POP', reducedMotion = false;
    const transitions = [], updates = [];
    const document = { startViewTransition(update) {
        let resolve, reject;
        const ready = new Promise((yes, no) => { resolve = yes; reject = no; });
        transitions.push({ update, resolve, reject });
        return { ready };
    } };
    const render = mount('router/Routes.tsx', {
        'react-dom': { flushSync: callback => callback() },
        'react-router': {
            Routes: 'Routes', Route: 'Route', useLocation: () => location,
            useNavigate: () => () => assert.fail('unexpected redirect'),
            useNavigationType: () => navigationType,
            matchPath: ({ path }, pathname) => path === pathname,
        },
        'stremio/common': { useProfile: () => ({ auth: null }) },
        'stremio/common/Platform/device': { supportsViewTransitions: true },
        'stremio/common/useWorkspaceAccess': () => ({ accountId: 'fixture' }),
        './Route': 'RouteContent',
        './routerPaths': [
            { path: '/library', view: 0, element: 'Library' },
            { path: '/books', view: 0, element: 'Books' },
        ],
    }, { document, window: { matchMedia: () => ({ matches: reducedMotion }) } });
    render();
    navigationType = 'PUSH';
    location = { pathname: '/books', search: '', key: 'books' };
    const transitioning = render();
    assert.equal(findNode(transitioning, node => node.type === 'Route').attrs.element.attrs.focused, false,
        'the cached route must become inactive as soon as navigation starts');
    location = { pathname: '/library', search: '?q=latest', key: 'latest' }; render();
    assert.equal(transitions.length, 2);
    for (const transition of [...transitions].reverse()) { transition.update(); updates.push(true); }
    transitions[0].reject(Object.assign(Error('New ViewTransition started'), { name: 'AbortError' }));
    transitions[1].resolve();
    await new Promise(setImmediate);
    assert.equal(findNode(render(), node => node.type === 'Routes').attrs.location, location);
    assert.equal(updates.length, 2, 'skipping an animation must not rerun route updates');
    reducedMotion = true;
    location = { pathname: '/books', search: '', key: 'reduced' }; render();
    assert.equal(findNode(render(), node => node.type === 'Routes').attrs.location, location);
    reducedMotion = false; delete document.startViewTransition;
    location = { pathname: '/library', search: '', key: 'unsupported' }; render();
    assert.equal(findNode(render(), node => node.type === 'Routes').attrs.location, location);
    assert.equal(transitions.length, 2);
});

const navDirectory = 'components/NavBar/HorizontalNavBar';
const accountLabel = 'Open account menu';
const getButton = (tree, label) => findNode(tree, ({ type, attrs }) => type === 'button' && attrs['aria-label'] === label);

function mountHeader({ fullscreen = false, supported = true } = {}) {
    const calls = [];
    const render = mount(navDirectory + '/HorizontalNavBar.js', {
        'stremio/common/workspaceUiCopy': require('../src/common/workspaceUiCopy'),
        'stremio-router': { useGoBack: () => () => calls.push('back') },
        '@stremio/stremio-icons/react': { default: 'Icon' },
        'stremio/components': { Image: 'Image' },
        'stremio/common/Fullscreen': {
            useFullscreen: () => [fullscreen, () => calls.push('enter'), () => calls.push('exit'), null, supported],
        },
        'stremio/services/GamepadNavigation': { useHorizontalNavGamepadNavigation() {} },
        './SearchBar': 'SearchBar',
        './NavMenu': 'NavMenu',
        './styles': styles,
        '/assets/branding/sahlio-opaque-20261117-c651a744/icon-128.png': 'logo.png',
        'stremio/common/useWorkspaceAccess': { default: () => ({ atlas: true }) },
        'react-router-dom': { Link: 'Link' },
    });
    return { calls, render };
}

function mountNavigation({ cinema = false, workspace = null } = {}) {
    return mount('components/MainNavBars/MainNavBars.tsx', {
        'react-router-dom': { Link: 'Link' },
        'stremio/translations/sourceLanguage': { sourceLanguage: () => 'en' },
        'stremio/components/NavBar': { VerticalNavBar: 'VerticalNavBar', HorizontalNavBar: 'HorizontalNavBar' },
        'stremio/services/GamepadNavigation': { useContentGamepadNavigation() {}, useVerticalNavGamepadNavigation() {} },
        './FeedbackDialog': 'FeedbackDialog',
        'stremio/routes/StreamingServices/servicesCopy': require('../src/routes/StreamingServices/servicesCopy'),
        'stremio/common/useWorkspaceAccess': () => workspace,
        'stremio/common/remoteSources': { cinemaActive: () => cinema },
        'stremio/common/addonsAccess': require('../src/common/addonsAccess'),
        'stremio/core/accountStorage': { isWebsiteAccount: () => true },
    });
}

test('Cinema removes reading shortcuts from the shared navigation and account menu only', () => {
    const workspace = { username: 'viewer', atlas: false };
    for (const cinema of [false, true]) {
        const shell = mountNavigation({ cinema, workspace })({ route: 'board' });
        const tabs = findNode(shell, node => node.type === 'VerticalNavBar').attrs.tabs;
        const menu = mount(navDirectory + '/NavMenu/NavMenuContent.js', {
            'stremio/common/workspaceUiCopy': require('../src/common/workspaceUiCopy'),
            'react-router': { useNavigate: () => () => {} },
            '@stremio/stremio-icons/react': { default: 'Icon' },
            'stremio/core': { useCore: () => ({}) },
            'stremio/components': { Button: 'Button' },
            'stremio/common/Fullscreen': { useFullscreen: () => [] },
            'stremio/common/useProfile': () => ({ auth: null, settings: {} }),
            'stremio/common/usePWA': () => [],
            'stremio/common/useInstallPrompt': { default: () => null },
            'stremio/common/usePlayUrl': { default: () => ({}) },
            'stremio/common/Toast/useToast': () => ({}),
            'stremio/common/CoreSuspender': { withCoreSuspender: component => component },
            'stremio/common/useStreamingServer': () => ({}),
            'stremio/routes/StreamingServices/servicesCopy': require('../src/routes/StreamingServices/servicesCopy'),
            'stremio/common/useWorkspaceAccess': { default: () => workspace },
            'stremio/common/remoteSources': { cinemaActive: () => cinema },
            'stremio/common/websiteAvatar': require('../src/common/websiteAvatar'),
            'stremio/core/accountStorage': { isWebsiteAccount: () => true },
            'stremio/common/addonsAccess': require('../src/common/addonsAccess'),
            './styles': styles,
        })({});
        const menuLinks = nodes(menu).map(({ attrs }) => attrs.href);
        for (const path of ['/books', '/manga', '/services', '/calendar', '/settings']) {
            const visible = !cinema || !['/books', '/manga'].includes(path);
            assert.equal(tabs.some(tab => tab.href === path), visible, path);
            assert.equal(menuLinks.includes('#' + path), visible, path);
        }
        assert.ok(menuLinks.includes('/logout'));
    }
});

test('skip control focuses the route heading or the main landmark without scrolling', () => {
    const render = mountNavigation();
    const calls = [];
    const focus = (name) => ({ focus(options) { calls.push([name, options.preventScroll]); } });
    const skip = (tree) => findNode(tree, ({ type, children }) => type === 'button' && children.includes('skipToContent')).attrs.onClick();
    const route = render({ route: 'books' });
    const heading = findNode(route, ({ type }) => type === 'h1');
    const main = findNode(route, ({ type }) => type === 'main');
    assert.equal(heading.attrs.tabIndex, -1);
    assert.equal(main.attrs.tabIndex, -1);
    heading.attrs.ref.current = focus('heading');
    main.attrs.ref.current = focus('main');
    skip(route);
    heading.attrs.ref.current = null;
    skip(render({ route: 'unlabelled-route' }));
    assert.deepEqual(calls, [['heading', true], ['main', true]]);
});

test('native Back and Fullscreen controls consume activation events and keep their own actions', () => {
    for (const fullscreen of [false, true]) {
        const { calls, render } = mountHeader({ fullscreen });
        const tree = render({ backButton: true, fullscreenButton: true });
        const buttons = [getButton(tree, 'Go back'), getButton(tree, fullscreen ? 'EXIT_FULLSCREEN' : 'ENTER_FULLSCREEN')];
        for (const { attrs } of buttons) {
            assert.equal(attrs.type, 'button');
            assert.notEqual(attrs.tabIndex, -1);
            for (const handler of [attrs.onKeyDown, attrs.onKeyUp]) {
                for (const key of [' ', 'Enter', 'Escape', 'ArrowRight']) {
                    let stopped = false;
                    handler({ key, stopPropagation() { stopped = true; }, preventDefault() { assert.fail('native activation was cancelled'); } });
                    assert.equal(stopped, key === ' ' || key === 'Enter');
                }
            }
            let stopped = false;
            attrs.onMouseDown({ stopPropagation() { stopped = true; }, preventDefault() { assert.fail('native pointer behavior was cancelled'); } });
            assert.equal(stopped, true);
            attrs.onClick();
        }
        assert.deepEqual(calls, ['back', fullscreen ? 'exit' : 'enter']);
    }
});

test('account popup preserves the anchor through close and focuses it before opening Account', () => {
    const { render: renderHeader } = mountHeader();
    const header = renderHeader({ searchBar: true, navMenu: true });
    const menuProps = findNode(header, ({ type }) => type === 'NavMenu').attrs;
    const frames = [];
    const calls = [];
    const popupAnchor = { current: null };
    const trigger = { focus(options) { calls.push(['focus', options.preventScroll]); } };
    let routeFocused = true;
    const render = mount(navDirectory + '/NavMenu/NavMenu.js', {
        'stremio/common/useRouteFocused': { default: () => routeFocused },
        'stremio/components/Popup': 'Popup',
        './NavMenuContent': 'NavMenuContent',
    }, {
        requestAnimationFrame: (callback) => frames.push(callback),
        window: { dispatchEvent(event) { calls.push(event.type); } },
    });

    let attachedRef;
    const commit = () => {
        const { attrs: popup } = render(menuProps);
        assert.equal(popup.portal, true);
        assert.equal(popup.autoFocus, true);
        const button = getButton(popup.renderLabel({ ref: popupAnchor, className: 'popup-label', children: null }), accountLabel).attrs;
        assert.equal(button['aria-expanded'], popup.open);
        if (attachedRef !== button.ref) {
            attachedRef?.(null);
            assert.equal(popupAnchor.current, null);
            button.ref(trigger);
            attachedRef = button.ref;
        }
        assert.equal(popupAnchor.current, trigger);
        return { popup, button };
    };

    let view = commit();
    assert.equal(view.popup.open, false);
    view.button.onClick({ nativeEvent: {} });
    view = commit();
    assert.equal(view.popup.open, true);
    view.popup.renderMenu().attrs.onAccountRequested();
    assert.deepEqual(calls, []);
    assert.equal(commit().popup.open, false);
    assert.equal(frames.length, 1);
    frames.shift()();
    assert.deepEqual(calls, [['focus', true], 'streamio:account-open']);

    commit().button.onClick({ nativeEvent: {} });
    view = commit();
    assert.equal(view.popup.open, true);
    view.popup.onCloseRequest();
    assert.equal(commit().popup.open, false);
    commit().button.onClick({ nativeEvent: {} });
    assert.equal(commit().popup.open, true);
    routeFocused = false;
    commit();
    assert.equal(commit().popup.open, false);
});

test('Books keeps the shell usable while identity is pending, unavailable or revoked', async () => {
    let access = null;
    let clearCount = 0;
    const requests = [];
    const events = [];
    const render = mount('routes/Books/Books.js', {
        'stremio/components': { MainNavBars: 'MainNavBars' },
        '../ReadingTorrents/ReadingTorrents': 'ReadingTorrents',
        './PublisherPreview': 'PublisherPreview',
        './DevicePdf': { PrepareDevicePdf: 'PrepareDevicePdf', DevicePdf: 'DevicePdf' },
        './BookCover': 'BookCover',
        './ArabicBooksShelf': 'ArabicBooksShelf',
        './ClassicShelves': 'ClassicShelves',
        '../../common/useWorkspaceAccess': { default: () => access },
        '../../common/workspaceAccessRequest': {
            getWorkspaceAccess: () => new Promise((resolve) => requests.push(resolve)),
            clearWorkspaceAccess: () => { clearCount++; },
        },
    }, { URLSearchParams, window: { dispatchEvent(event) { events.push(event.type); } } });
    const assertShell = (tree, role, message) => {
        assert.equal(tree.type, 'MainNavBars');
        assert.equal(tree.attrs.route, 'books');
        const status = findNode(tree, ({ attrs }) => attrs.role === role);
        assert.match(status.children.join(''), message);
    };

    assertShell(render(), 'status', /Checking your signed-in session/);
    requests.shift()(null);
    await Promise.resolve();
    const unavailable = render();
    assertShell(unavailable, 'alert', /Reconnect or sign in to use your library/);
    findNode(unavailable, ({ type }) => type === 'button').attrs.onClick();
    assert.equal(clearCount, 1);
    assert.deepEqual(events, ['focus']);
    assertShell(render(), 'status', /Checking your signed-in session/);

    access = { accountId: 'test-account' };
    const authenticated = render();
    assert.equal(authenticated.attrs.identity, 'test-account');
    authenticated.attrs.onSessionExpired();
    assert.equal(clearCount, 2);
    assertShell(render(), 'alert', /Reconnect or sign in to use your library/);
});
