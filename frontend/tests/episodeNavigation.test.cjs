const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const actualReact = require('react');
const sourceRoot = path.join(__dirname, '../src');
const style = new Proxy({}, { get: (_, name) => name === '__esModule' ? false : name });

// Runs actual components, shared hooks and numeric/text inputs through a small
// deterministic hook/ref host. DOM layout and browser acceptance remain separate.
function harness(file, initialProps = {}, initialParams = {}) {
    let props = initialProps, params = initialParams, active, effects = [], dirty = false, tree;
    const hosts = new Map(), elements = new Map(), modules = new Map(), focusCalls = [], dispatches = [];
    class HTMLElement {
        constructor(key) { this.key = key; this.isConnected = true; this.attrs = {}; }
        focus(options) { document.activeElement = this; focusCalls.push({ key: this.key, options }); }
        scrollTo() {}
        getClientRects() { return this.isConnected ? [{}] : []; }
        matches(selector) { return selector === ':disabled' && Boolean(this.attrs.disabled); }
        contains(element) { return element === this || element instanceof HTMLElement && element.key.startsWith(this.key + '.'); }
    }
    const document = { body: new HTMLElement('body') };
    document.activeElement = document.body;
    const changed = (slot, deps) => !slot || deps.some((value, i) => !Object.is(value, slot.deps[i]));
    const React = { ...actualReact,
        memo: component => component, forwardRef: component => component,
        useState(initial) {
            const i = active.cursor++, slots = active.slots;
            slots[i] ||= { value: typeof initial === 'function' ? initial() : initial };
            return [slots[i].value, next => {
                const value = typeof next === 'function' ? next(slots[i].value) : next;
                if (!Object.is(value, slots[i].value)) { slots[i].value = value; dirty = true; }
            }];
        },
        useRef(value) { const i = active.cursor++; active.slots[i] ||= { current: value }; return active.slots[i]; },
        useId() { const i = active.cursor++; return `${active.key}-${i}`; },
        useMemo(factory, deps) { const i = active.cursor++; if (changed(active.slots[i], deps)) active.slots[i] = { deps, value: factory() }; return active.slots[i].value; },
        useCallback(callback, deps) { return React.useMemo(() => callback, deps); },
        useEffect(effect, deps) {
            const i = active.cursor++, slots = active.slots;
            if (changed(slots[i], deps)) effects.push(() => {
                slots[i]?.cleanup?.();
                slots[i] = { deps, cleanup: effect() };
            });
        },
    };
    React.useLayoutEffect = React.useEffect;
    function load(relative) {
        if (modules.has(relative)) return modules.get(relative);
        const baseline = process.env.STREAMIO_EPISODE_SOURCE_ROOT && path.join(process.env.STREAMIO_EPISODE_SOURCE_ROOT, relative);
        const filename = baseline && fs.existsSync(baseline) ? baseline : path.join(sourceRoot, relative);
        const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename,
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
        const dependencies = {
            react: React, classnames: require('classnames'), '@stremio/stremio-icons/react': 'Icon',
            'react-i18next': { useTranslation: () => ({ t: (key, options) => options?.defaultValue || key, i18n: { language: 'en' } }) },
            'react-router': { useParams: () => params, useLocation: () => ({ pathname: params.pathname || `/detail/series/${encodeURIComponent(params.id || 'show')}${params.videoId === undefined ? '' : '/' + encodeURIComponent(params.videoId)}` }) },
            'stremio/core': { useCore: () => ({ transport: { dispatch: action => dispatches.push(action) } }) },
            'stremio/common': { CONSTANTS: { SHARE_LINK_CATEGORY: 'share' } },
            'stremio/common/useMediaQuery': () => false,
            'stremio/components/SegmentedControl': 'SegmentedControl', 'stremio/components/Toggle': 'Toggle',
            '../Message': 'Message', '../Panel': 'Panel', '../Placeholder': 'Placeholder', './Video': 'VideoRow',
            '../EpisodePicker': 'EpisodePicker', './useScrollMemory': () => () => undefined, '../Button': 'Button',
            'stremio/common/EPG': { useEpgNow: () => 1000, filterVisibleEpgPrograms: videos => videos,
                getEpgProgress: () => null, getEpgTimeRange: () => null, getEpgValue: (_, video, meta, key) => video?.[key] ?? meta[key],
                getEpgTitle: (_, video, meta) => video?.title ?? meta.name, getEpgDescription: (_, video, meta) => video?.overview ?? meta.description,
                getNonEmptyString: value => typeof value === 'string' ? value : null },
        };
        const lazy = {
            'stremio/common/episodeSelection': 'common/episodeSelection.ts',
            'stremio/common/episodeSearch': 'common/episodeSearch.ts',
            'stremio/common/useSeasons': 'common/useSeasons.ts',
            'stremio/components/TextInput': 'components/TextInput/TextInput.tsx',
            'stremio/routes/Details/Videos/Search': 'routes/Details/Videos/Search.tsx',
            './Search': 'routes/Details/Videos/Search.tsx', '../format': 'routes/Details/format.ts',
        };
        const module = { exports: {} };
        vm.runInNewContext(code, { module, exports: module.exports, document, HTMLElement, require(name) {
            if (name.endsWith('.less')) return style;
            if (name === 'stremio/components') return { Button: 'Button', NumberInput: load('components/NumberInput/NumberInput.tsx').default, MetaPreview: 'MetaPreview', Video: 'Video' };
            if (Object.hasOwn(lazy, name)) return load(lazy[name]);
            if (Object.hasOwn(dependencies, name)) return dependencies[name];
            throw Error(`Unexpected dependency ${relative}: ${name}`);
        } }, { filename });
        modules.set(relative, module.exports);
        return module.exports;
    }
    function resolve(node, key) {
        if (Array.isArray(node)) return node.map((child, i) => resolve(child, `${key}.${i}`));
        if (!actualReact.isValidElement(node)) return node;
        if (typeof node.type === 'function') return run(node.type, node.props, key, node.ref);
        const children = resolve(node.props.children, `${key}.children`);
        const header = resolve(node.props.header, `${key}.header`);
        if (node.ref) {
            if (!elements.has(key)) elements.set(key, new HTMLElement(key));
            const element = elements.get(key);
            element.attrs = node.props;
            if (typeof node.ref === 'function') node.ref(element);
            else node.ref.current = element;
        }
        return { type: node.type, props: { ...node.props, children, ...(header === undefined ? {} : { header }) } };
    }
    function run(component, value, key, ref) {
        if (!hosts.has(key)) hosts.set(key, { slots: [], key });
        const previous = active; active = hosts.get(key); active.cursor = 0;
        const node = component(value, ref); active = previous;
        return resolve(node, key);
    }
    const Component = load(file).default;
    function render(nextProps = props, nextParams = params) {
        props = nextProps; params = nextParams;
        let cycles = 0;
        do {
            assert.ok(++cycles < 12, 'hook updates must settle');
            effects = []; dirty = false; tree = run(Component, props, 'root');
            for (const effect of effects) effect();
        } while (dirty);
        return tree;
    }
    const walk = node => Array.isArray(node) ? node.flatMap(walk) : node && typeof node === 'object' && node.props
        ? [node, ...walk(node.props.children), ...walk(node.props.header)] : [];
    const text = node => Array.isArray(node) ? node.map(text).join(' ') : node?.props ? text(node.props.children) : typeof node === 'string' ? node : '';
    return { render, load, document, focusCalls, dispatches, nodes: type => walk(tree).filter(node => node.type === type),
        showButton: () => walk(tree).find(node => node.type === 'Button' && text(node).includes('SIDEBAR_SHOW_STREAMS')),
        searchInput: () => walk(tree).find(node => node.type === 'input' && node.props.type !== 'number'),
        search(value) { const input = this.searchInput(); assert.ok(input, 'a named episode search field must be present'); input.props.onChange({ currentTarget: { value } }); render(); },
    };
}

for (const variant of ['Details', 'MetaDetails']) {
    const file = `routes/${variant}/EpisodePicker/EpisodePicker.tsx`;
    const setup = (params = { id: 'show', videoId: 'show:1:1' }) => {
        const calls = [], props = { seriesId: 'show', onSubmit: (...args) => calls.push(args) };
        const h = harness(file, props, params); h.render(); return { h, calls, props };
    };
    const values = h => h.nodes('input').map(input => input.props.value);
    const enter = (input, extra = {}) => input.props.onKeyDown({ key: 'Enter', preventDefault() { this.defaultPrevented = true; }, nativeEvent: {}, ...extra });
    test(`picker ${variant} preserves special season and episode zero`, () => {
        const { h } = setup({ id: 'show', videoId: 'show:0:0' });
        assert.deepEqual(values(h), [0, 0]); assert.equal(h.nodes('input')[1].props.min, 0); assert.equal(h.showButton().props.disabled, true);
    });
    test(`picker ${variant} follows same-mounted route changes and preserves edits on ordinary rerenders`, () => {
        const { h, props } = setup(); h.nodes('input')[1].props.onChange({ target: { valueAsNumber: 3 } }); h.render();
        assert.deepEqual(values(h), [1, 3]); h.render({ ...props }); assert.deepEqual(values(h), [1, 3]);
        h.render(props, { id: 'show', videoId: 'show:2:4' }); assert.deepEqual(values(h), [2, 4]); assert.equal(h.showButton().props.disabled, true);
        h.render(props, { id: 'show', videoId: 'show:1:1' }); assert.deepEqual(values(h), [1, 1]);
    });
    test(`picker ${variant} Enter submits changed coordinates once and ignores repeat/composition`, () => {
        const { h, calls } = setup(); h.nodes('input')[1].props.onChange({ target: { valueAsNumber: 2 } }); h.render();
        enter(h.nodes('input')[1], { repeat: true }); enter(h.nodes('input')[1], { nativeEvent: { isComposing: true } });
        enter(h.nodes('input')[1], { defaultPrevented: true }); assert.equal(calls.length, 0);
        enter(h.nodes('input')[1]); assert.deepEqual(calls, [[1, 2]]);
        h.showButton().props.onClick(); assert.deepEqual(calls, [[1, 2], [1, 2]]);
    });
    test(`picker ${variant} allows first S1E1 lookup when metadata has no selected episode`, () => {
        const { h, calls } = setup({ id: 'show' }); assert.deepEqual(values(h), [1, 1]);
        assert.equal(h.showButton().props.disabled, false); enter(h.nodes('input')[0]); assert.deepEqual(calls, [[1, 1]]);
    });
    test(`picker ${variant} handles colon-bearing IDs and malformed escapes without a render crash`, () => {
        const { h, props } = setup({ id: 'kitsu:42', videoId: 'kitsu:42:2:0' }); assert.deepEqual(values(h), [2, 0]);
        assert.doesNotThrow(() => h.render(props, { id: 'show', videoId: '%broken', pathname: '/detail/series/show/%broken' }));
        assert.deepEqual(values(h), [1, 1]);
    });
    test(`picker ${variant} never submits fractional or unsafe coordinates`, () => {
        const { h, calls } = setup();
        for (const value of [2.5, Number.MAX_SAFE_INTEGER + 1]) {
            h.nodes('input')[1].props.onChange({ target: { valueAsNumber: value } }); h.render();
            assert.equal(h.showButton().props.disabled, true); h.showButton().props.onClick(); enter(h.nodes('input')[1]);
        }
        assert.equal(calls.length, 0);
    });
}

test('episode matching uses declared numbers without depending on digits in titles', () => {
    const h = harness('routes/Details/EpisodePicker/EpisodePicker.tsx');
    const { matchesEpisodeSearch } = h.load('common/episodeSearch.ts');
    const video = { title: 'The Return', season: 1, episode: 101 };
    for (const query of ['101', ' E101 ', 'Episode 101', 'S1E101', 's01 e101', '1x101', ' return ', '']) assert.equal(matchesEpisodeSearch(video, query), true, query);
    for (const query of ['10', '1101', 'S2E101', 'S1E10', '1e2', 'no such title']) assert.equal(matchesEpisodeSearch(video, query), false, query);
    assert.equal(matchesEpisodeSearch({ season: 0, episode: 0 }, 'S0E0'), true);
    assert.equal(matchesEpisodeSearch({ title: null }, 'return'), false);
    assert.equal(matchesEpisodeSearch(video, 'Nov 16', 'Nov 16, 2026'), true);
    assert.equal(matchesEpisodeSearch({ title: 'العودة', season: 1, episode: 2 }, 'العودة'), true);
});

const episodes = [
    { id: 'show:1:1', title: 'The Beginning', season: 1, episode: 1, watched: true },
    { id: 'show:1:101', title: 'The Return', season: 1, episode: 101, watched: false },
    { id: 'show:1:0', title: 'Prologue', season: 1, episode: 0, watched: true },
    { id: 'show:0:0', title: 'Special', season: 0, episode: 0, watched: false },
    { id: 'show:2:1', title: 'A New Journey', season: 2, episode: 1, watched: false },
];
const meta = () => ({ id: 'show', type: 'anime', name: 'Show', links: [], videos: episodes });
for (const variant of ['Details', 'drawer']) {
    const details = variant === 'Details';
    const file = details ? 'routes/Details/Videos/Videos.tsx' : 'routes/Player/SideDrawer/SideDrawer.tsx';
    const makeProps = () => details
        ? { metaItem: meta(), hidden: false, error: false, season: 1, libraryItem: null, scrollMemoryRef: { current: null }, onSeasonSelect() {}, onEpisodeSearch() {} }
        : { metaItem: meta(), seriesInfo: { season: 1, episode: 101 }, selected: 'show:1:101', isEpg: false, closeSideDrawer() {} };
    const ids = h => h.nodes(details ? 'VideoRow' : 'Video').map(node => details ? node.props.video.id : node.props.id);
    test(`${variant} search finds numeric, SxEy and title matches and restores all episodes on clear`, () => {
        const props = makeProps(), h = harness(file, props); h.render();
        if (!details) {
            assert.equal(h.document.activeElement.attrs['aria-label'], 'BUTTON_CLOSE');
            assert.equal(h.focusCalls.length, 1, 'opening the drawer focuses Close once');
            h.focusCalls.length = 0; // Search assertions below count only their own interaction.
        }
        for (const query of ['101', 'E101', 'S1E101', 'The Return']) { h.search(query); assert.deepEqual(ids(h), ['show:1:101']); }
        h.search('0'); assert.deepEqual(ids(h), ['show:1:0']);
        h.search('nonexistent'); assert.deepEqual(ids(h), []);
        assert.ok(details ? h.nodes('Message').length : h.nodes('p').some(node => node.props.role === 'status'));
        const clear = h.nodes('button').find(node => node.props['aria-label'] === 'Clear episode search'); assert.ok(clear);
        clear.props.onClick(); h.render(); assert.deepEqual(ids(h), ['show:1:0', 'show:1:1', 'show:1:101']);
        assert.equal(h.searchInput().props.value, ''); assert.equal(h.focusCalls.length, 1); assert.equal(h.focusCalls[0].options.preventScroll, true);
        assert.equal(h.dispatches.length, 0, 'searching and clearing must not start playback or mark videos watched');
    });
    test(`${variant} search resets on season/title change and retains full-season watched semantics`, () => {
        let props = makeProps(); const h = harness(file, props); h.render(); h.search('1');
        assert.deepEqual(ids(h), ['show:1:1']); assert.equal(h.nodes(details ? 'VideoRow' : 'Video')[0].props.seasonWatched, false);
        if (details) { props = { ...props, season: 0 }; h.render(props); }
        else { h.nodes('SegmentedControl')[0].props.onSelect('0'); h.render(); }
        assert.equal(h.searchInput().props.value, ''); assert.deepEqual(ids(h), ['show:0:0']);
        h.search('nonexistent'); props = { ...props, metaItem: { ...meta(), id: 'another-show' } }; h.render(props);
        assert.equal(h.searchInput().props.value, ''); assert.ok(ids(h).length > 0);
    });
}

test('live program drawer retains its existing list and does not expose episode search', () => {
    const h = harness('routes/Player/SideDrawer/SideDrawer.tsx', { metaItem: meta(), isEpg: true, selected: episodes[0].id, closeSideDrawer() {} });
    h.render(); assert.equal(h.searchInput(), undefined); assert.equal(h.nodes('Video').length, episodes.length); assert.equal(h.dispatches.length, 0);
});


for (const variant of ['Details', 'drawer']) {
    test(`${variant} exposes and searches unnumbered declared episodes without inventing season zero`, () => {
        const details = variant === 'Details', choices = [];
        const bonus = { id: 'show:ova', title: 'The Extra Story', deepLinks: { metaDetailsStreams: '#/detail/anime/show/show%3Aova' } };
        const metadata = { ...meta(), videos: [...episodes, bonus] };
        let props = details
            ? { metaItem: metadata, hidden: false, error: false, season: 'other', libraryItem: null,
                scrollMemoryRef: { current: null }, onSeasonSelect: value => choices.push(value), onEpisodeSearch() {} }
            : { metaItem: metadata, seriesInfo: null, selected: bonus.id, isEpg: false, closeSideDrawer() {} };
        const h = harness(details ? 'routes/Details/Videos/Videos.tsx' : 'routes/Player/SideDrawer/SideDrawer.tsx', props); h.render();
        const ids = () => h.nodes(details ? 'VideoRow' : 'Video').map(node => details ? node.props.video.id : node.props.id);
        const control = h.nodes('SegmentedControl')[0];
        assert.ok(control, 'An unnumbered current episode still needs the season selector');
        assert.equal(control.props.value, 'other');
        assert.equal(control.props.options.find(option => option.value === 'other').label, 'Other episodes');
        assert.deepEqual(ids(), [bonus.id]);
        h.search('Extra Story'); assert.deepEqual(ids(), [bonus.id]);
        const row = h.nodes(details ? 'VideoRow' : 'Video')[0];
        assert.equal(details ? row.props.video.deepLinks.metaDetailsStreams : row.props.deepLinks.metaDetailsStreams, bonus.deepLinks.metaDetailsStreams);
        assert.equal(details ? row.props.video.season : row.props.season, undefined);
        control.props.onSelect('0');
        if (details) { assert.deepEqual(choices, [0]); props = { ...props, season: choices[0] }; h.render(props); }
        else h.render();
        assert.deepEqual(ids(), ['show:0:0']);
        assert.equal(h.searchInput().props.value, '', 'Changing groups clears the old search');
        h.nodes('SegmentedControl')[0].props.onSelect('other');
        if (details) { assert.deepEqual(choices, [0, 'other']); h.render({ ...props, season: choices[1] }); }
        else h.render();
        assert.deepEqual(ids(), [bonus.id]);
        assert.equal(h.dispatches.length, 0, 'Browsing never marks or starts episodes');
    });
}
