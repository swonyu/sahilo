const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const actualReact = require('react');
const sourceRoot = path.join(__dirname, '../../src');
const styles = new Proxy({}, { get: (_, key) => key === '__esModule' ? false : key });
const noop = () => undefined;

// Actual production components/hooks and Button event handlers run here. Browser
// focus-lock, layout, image loading and native event dispatch remain browser gates.
module.exports = function detailsHarness(file, initial = {}, hook = false) {
    const env = { params: { type: 'series', id: 'show' }, profile: { settings: { playerType: null, hideSpoilers: true }, addons: [], auth: null },
        preview: { items: [] }, routeFocused: true, navigationCalls: [], dispatches: [], popups: [],
        streamPlayback: { href: null, target: undefined, download: undefined, play: noop }, ...initial };
    env.navigation = { fromVideos: false, insertVideos: noop, openVideos: noop,
        openEpisode: (...args) => env.navigationCalls.push(args) };
    let active, effects = [], dirty = false, tree, props = {}, counter = 0;
    const hosts = new Map(), modules = new Map(), elements = new Map();
    const changed = (slot, deps) => !slot || !deps || deps.length !== slot.deps?.length || deps.some((x, i) => !Object.is(x, slot.deps[i]));
    const React = { ...actualReact, memo: x => x, forwardRef: x => x,
        useState(initial) { const index = active.cursor++, slots = active.slots; slots[index] ||= { value: typeof initial === 'function' ? initial() : initial };
            return [slots[index].value, next => { const value = typeof next === 'function' ? next(slots[index].value) : next;
                if (!Object.is(value, slots[index].value)) { slots[index].value = value; dirty = true; } }]; },
        useRef(value) { const index = active.cursor++; return active.slots[index] ||= { current: value }; },
        useId() { const index = active.cursor++; return (active.slots[index] ||= { id: 'details-' + (++counter) }).id; },
        useMemo(factory, deps) { const index = active.cursor++; if (changed(active.slots[index], deps)) active.slots[index] = { deps, value: factory() }; return active.slots[index].value; },
        useCallback(value, deps) { return React.useMemo(() => value, deps); },
        useEffect(effect, deps) { const index = active.cursor++, slots = active.slots;
            if (changed(slots[index], deps)) { const old = slots[index]; slots[index] = { deps }; effects.push(() => { old?.cleanup?.(); slots[index].cleanup = effect(); }); } },
    };
    React.useLayoutEffect = React.useEffect;
    function Popup({ open, portal, autoFocus, renderLabel, renderMenu, onCloseRequest, ...rest }) {
        delete rest.menuClassName;
        env.popups.push({ open, portal, autoFocus, onCloseRequest });
        const ref = React.useRef(null);
        return React.createElement(React.Fragment, null,
            renderLabel({ ...rest, ref, className: 'popup-label', children: open && !portal ? renderMenu() : null }),
            open && portal ? renderMenu() : null);
    }
    function load(relative) {
        if (modules.has(relative)) return modules.get(relative);
        const old = process.env.STREAMIO_DETAILS_SOURCE_ROOT && path.join(process.env.STREAMIO_DETAILS_SOURCE_ROOT, relative);
        const filename = old && fs.existsSync(old) ? old : path.join(sourceRoot, relative);
        const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename, compilerOptions: {
            target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true,
        } }).outputText;
        const routing = { matchRoutes: require('react-router').matchRoutes, useParams: () => env.params, useLocation: () => env.location ?? ({ pathname: '/detail/' + env.params.type + '/' + env.params.id, state: null }), useNavigate: () => noop, Link: 'a' };
        const imports = {
            react: React, classnames: require('classnames'), '@stremio/stremio-icons/react': 'Icon',
            'react-i18next': { useTranslation: () => ({ i18n: { language: 'en' }, t: (key, options) => (options?.defaultValue || key).replace(/\{\{(\w+)\}\}/g, (_, field) => options[field]) }) },
            'react-router': routing, 'react-router-dom': routing,
            'stremio-router': { useGoBack: () => noop, useNavigateWithOrigin: () => ({ getStoredOrigin: () => '/discover' }) },
            'stremio/core': { useCore: () => ({ transport: { dispatch: x => env.dispatches.push(x) } }) },
            'stremio/core/accountStorage': { isWebsiteAccount: () => false, getActiveAccountId: () => null },
            '../StoryCompanion/StoryCompanion': 'StoryCompanion',
            'stremio/common': { useProfile: () => env.profile, useModelState: () => env.preview, withCoreSuspender: x => x },
            'stremio/common/useMediaQuery': () => false, 'stremio/common/useRouteFocused': () => env.routeFocused,
            'stremio/common/interfaceScale': { getInterfaceRect: () => ({ top: 0, bottom: 0 }) },
            'stremio/services/GamepadNavigation': { useContentGamepadNavigation: noop },
            'stremio/common/useMetaLinks': () => ({ share: null }),
            'stremio/components/NavBar': { HorizontalNavBar: 'NavBar' }, 'stremio/components/DelayedRenderer': 'DelayedRenderer',
            'stremio/components/SegmentedControl': 'SegmentedControl', 'stremio/components/Toggle': 'Toggle',
            'stremio/components/Image': 'Image', 'stremio/components/ProgressBar': 'ProgressBar',
            'stremio/components/WatchedBadge': 'WatchedBadge', 'stremio/components/Popup': Popup,
            'use-long-press': { LongPressEventType: { Pointer: 'pointer' }, useLongPress: () => () => ({}) },
            './useDetails': () => env.details, './useSeason': () => [null, noop], './usePrimaryAction': () => null,
            './useExternalPlayerCallback': noop, './useHeroCollapse': noop,
            './useDetailsActions': () => ({ toggleLibrary: noop, toggleWatched: noop, toggleNotifications: noop, markVideoWatched: noop, markSeasonWatched: noop }),
            './useEpisodeNavigation': () => env.navigation, '../useEpisodeNavigation': () => env.navigation,
            './Streams/useStreamPlay': () => env.streamPlayback,
            './useScrollMemory': { __esModule: true, default: () => noop, getScrollParent: () => null },
            './useStreamsByAddon': () => ({ groups: [], loadingCount: 0, total: 0 }),
            './Background': 'Background', './HeroArt': 'HeroArt', './Hero': 'Hero', './Actions': 'Actions', './Actions/Toolbar': 'Toolbar',
            './Streams': 'Streams', './Live': 'Live', './Placeholder': 'Placeholder', '../Placeholder': 'Placeholder',
            './Panel': 'Panel', '../Panel': 'Panel', './Message': 'Message', '../Message': 'Message',
            '../EpisodePicker': 'EpisodePicker', './Search': 'Search', './Video': 'VideoRow', './Stream': 'Stream',
            '../../MetaDetails/StreamsList': 'StreamsList',
        };
        const lazy = { './Videos': 'routes/Details/Videos/Videos.tsx', './format': 'routes/Details/format.ts', '../format': 'routes/Details/format.ts',
            'stremio/common/useSeasons': 'common/useSeasons.ts', 'stremio/common/episodeSearch': 'common/episodeSearch.ts',
            'stremio/common/useBinaryState': 'common/useBinaryState.js', '../useRowMenu': 'routes/Details/useRowMenu.ts',
            '../../router/getBackFallback': 'router/getBackFallback.ts', 'stremio/components/Button': 'components/Button/Button.tsx', '../../router/toPath': 'router/toPath.ts' };
        const module = { exports: {} };
        vm.runInNewContext(code, { module, exports: module.exports, require(name) {
            if (name.endsWith('.less')) return styles;
            if (Object.hasOwn(lazy, name)) return load(lazy[name]);
            if (Object.hasOwn(imports, name)) return imports[name];
            throw Error('Unexpected dependency ' + relative + ': ' + name);
        } }, { filename });
        modules.set(relative, module.exports); return module.exports;
    }
    function resolve(node, key) {
        if (Array.isArray(node)) return node.map((x, i) => resolve(x, key + '.' + i));
        if (!actualReact.isValidElement(node)) return node;
        if (typeof node.type === 'function') return run(node.type, node.props, key, node.ref);
        if (!elements.has(key)) elements.set(key, { isConnected: true, focus: noop, scrollTo: noop });
        if (node.ref && typeof node.ref === 'object') node.ref.current = elements.get(key);
        return { type: node.type, props: { ...node.props, children: resolve(node.props.children, key + '.children'), header: resolve(node.props.header, key + '.header') } };
    }
    function run(component, value, key, ref) {
        if (!hosts.has(key) || hosts.get(key).component !== component) hosts.set(key, { component, slots: [], cursor: 0 });
        const previous = active; active = hosts.get(key); active.cursor = 0;
        const result = component(value, ref); active = previous; return resolve(result, key);
    }
    const actual = load(file).default;
    const Component = hook ? value => actual(...value.args) : actual;
    const walk = x => Array.isArray(x) ? x.flatMap(walk) : x?.props ? [x, ...walk(x.props.children), ...walk(x.props.header)] : [];
    const render = (next = props) => { props = next; let cycles = 0;
        do { assert.ok(++cycles < 20, 'hook state must settle'); dirty = false; effects = []; tree = run(Component, props, 'root'); for (const effect of effects) effect(); } while (dirty);
        return tree; };
    return { env, render, nodes: (type, predicate = () => true) => walk(tree).filter(x => x.type === type && predicate(x)),
        find: predicate => walk(tree).find(predicate),
        key(node, key, extra = {}) { const event = { key, nativeEvent: {}, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, currentTarget: { click: () => node.props.onClick?.({ preventDefault: noop, stopPropagation: noop }) }, ...extra }; node.props.onKeyDown?.(event); return event; },
        click(node) { node.props.onClick?.({ preventDefault: noop, stopPropagation: noop, currentTarget: { focus: noop } }); },
    };
};
