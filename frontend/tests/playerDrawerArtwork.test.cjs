const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Run the actual drawer, row and Image components with controlled hook commits.
// Native decoding, CSS layout and browser focus require the application QA pass.
const sourceRoot = path.resolve(__dirname, '../src');
const poster = 'https://metadata.example/poster.jpg';
const background = 'https://metadata.example/background.jpg';
const thumbnail = 'https://metadata.example/episode.jpg';
const episode = () => ({ id: 'show:1:2', title: 'Episode title', thumbnail, season: 1, episode: 2,
    watched: false, progress: 35, released: null, deepLinks: { metaDetailsStreams: '/sources/show:1:2' } });

function fixture({ hideSpoilers = true } = {}) {
    let activeSlots = [], cursor = 0;
    const calls = { navigation: [], selected: 0, watched: [], season: [], translations: [] };
    const nil = () => null;
    const React = {
        createElement: (type, props, ...children) => ({ type, key: props?.key, props: { ...props, children } }),
        memo: (component) => component,
        forwardRef: (component) => (props) => component(props, props.ref ?? null),
        useState(initial) {
            const slot = activeSlots[cursor++] ??= { value: initial };
            return [slot.value, (next) => { slot.value = typeof next === 'function' ? next(slot.value) : next; }];
        },
        useRef(initial) { return activeSlots[cursor++] ??= { current: initial }; },
        useMemo(factory, deps) {
            const index = cursor++;
            if (!activeSlots[index] || deps.some((value, i) => !Object.is(value, activeSlots[index].deps[i]))) {
                activeSlots[index] = { deps, value: factory() };
            }
            return activeSlots[index].value;
        },
        useCallback(callback, deps) { return React.useMemo(() => callback, deps); },
        useEffect: nil, useLayoutEffect: nil,
    };
    const styles = new Proxy({}, { get: (_, key) => String(key) });
    const Button = Symbol('Button'), Popup = Symbol('Popup'), VideoToken = Symbol('Video'), Icon = Symbol('Icon');
    const pick = (_enabled, _video, meta, key) => meta?.[key] ?? null;
    const navigate = (...args) => calls.navigation.push(args);
    const translation = { i18n: { language: 'en' }, t: (key, options) => {
        calls.translations.push({ key, options }); return options?.defaultValue ?? key;
    } };
    const dependencies = {
        react: React,
        'react-i18next': { useTranslation: () => translation },
        '../../common/interfaceLanguage': { INTERFACE_LANGUAGE: 'en' },
        'stremio/translations/sourceLanguage': { sourceLanguage: () => 'en' },
        'react-router': { useNavigate: () => navigate },
        'stremio-router/toPath': { default: (value) => value },
        'stremio/common/useRouteFocused': { default: () => true },
        '@stremio/stremio-icons/react': { __esModule: true, default: Icon },
        'stremio/common/useBinaryState': () => [false, nil, nil, nil],
        'stremio/common/useProfile': () => ({ settings: { hideSpoilers } }),
        'stremio/common/Platform': { usePlatform: () => ({ isMobile: false }) },
        'stremio/common/interfaceScale': { getInterfaceRect: nil },
        'stremio/common/episodeAutoplay': require('../src/common/episodeAutoplay'),
        'stremio/common': { CONSTANTS: { SHARE_LINK_CATEGORY: 'Share' } },
        'stremio/core': { useCore: () => ({ transport: { dispatch: nil } }) },
        'stremio/common/useSeasons': { __esModule: true, default: (videos, season) => ({ selectedSeason: season, videos, options: [] }) },
        'stremio/components/SegmentedControl': { __esModule: true, default: nil },
        'stremio/routes/Details/Videos/Search': { __esModule: true, default: nil },
        'stremio/common/EPG': { formatEpgTimeRange: nil, filterVisibleEpgPrograms: (videos) => videos, useEpgNow: () => new Date(0),
            getEpgValue: pick, getEpgTitle: (_a, _b, meta) => meta.name, getEpgDescription: (_a, _b, meta) => meta.description,
            getNonEmptyString: (value) => typeof value === 'string' && value.length ? value : null,
            getEpgProgress: nil, getEpgTimeRange: nil },
        './VideoPlaceholder': nil,
    };
    const modules = new Map();
    function load(relative) {
        if (modules.has(relative)) return modules.get(relative);
        const filename = path.join(sourceRoot, relative);
        const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
            fileName: relative.endsWith('.js') ? relative + 'x' : relative, reportDiagnostics: true,
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
        });
        assert.equal(compiled.diagnostics.filter((item) => item.category === ts.DiagnosticCategory.Error).length, 0);
        const module = { exports: {} };
        vm.runInNewContext(compiled.outputText, { module, exports: module.exports, require(name) {
            if (name === 'stremio/components') return { Button, Popup, Video: VideoToken, MetaPreview: nil, Image: load('components/Image/Image.tsx').default };
            if (name === 'stremio/common/episodeSearch') return load('common/episodeSearch.ts');
            if (Object.hasOwn(dependencies, name)) return dependencies[name];
            if (name === './styles') return styles;
            if (name.endsWith('.less')) return { __esModule: true, default: styles };
            return require(name);
        } }, { filename });
        modules.set(relative, module.exports);
        return module.exports;
    }
    function mount(component, initial) {
        const slots = [];
        let props = initial;
        return { render(next = props) { props = next; activeSlots = slots; cursor = 0; return component(props); } };
    }
    const Image = load('components/Image/Image.tsx').default;
    function imageHarness(initial) {
        let props = initial, key, slots = [], tree;
        const render = (next = props) => {
            props = next;
            const wrapper = Image(props);
            if (wrapper.key !== key) { key = wrapper.key; slots = []; }
            activeSlots = slots; cursor = 0;
            return tree = wrapper.type(wrapper.props);
        };
        render();
        return { render, get tree() { return tree; }, fail() {
            assert.equal(tree?.type, 'img');
            tree.props.onError({});
            return render();
        } };
    }
    const defaults = () => ({ ...episode(), poster, background, selected: true, seasonWatched: false,
        onSelect: () => calls.selected++, onMarkVideoAsWatched: (...args) => calls.watched.push(args),
        onMarkSeasonAsWatched: (...args) => calls.season.push(args) });
    function row(popup) {
        return popup.props.renderLabel({ ...popup.props, children: null, ref: null });
    }
    return { load, mount, Image, imageHarness, VideoToken, Button, calls, defaults, row };
}
function find(tree, predicate) {
    if (!tree || typeof tree !== 'object') return [];
    return (predicate(tree) ? [tree] : []).concat((tree.props?.children ?? []).flat(Infinity).flatMap((child) => find(child, predicate)));
}
function text(tree) {
    if (typeof tree === 'string' || typeof tree === 'number') return String(tree);
    return (tree?.props?.children ?? []).flat(Infinity).map(text).join(' ');
}
const event = () => ({ preventDefault() {}, stopPropagation() {} });

test('the actual player drawer forwards only declared title artwork to its episode row', () => {
    const f = fixture();
    const drawer = f.mount(f.load('routes/Player/SideDrawer/SideDrawer.tsx').default, {
        seriesInfo: { season: 1 }, selected: 'show:1:2', isEpg: false, closeSideDrawer() {},
        metaItem: { name: 'Series', description: '', links: [], videos: [episode()], poster, background },
    }).render();
    const video = find(drawer, (node) => node.type === f.VideoToken)[0];
    assert.equal(video.props.poster, poster);
    assert.equal(video.props.background, background);
    assert.equal(video.props.thumbnail, thumbnail);
    assert.equal(video.props.id, 'show:1:2');
    assert.equal(typeof video.props.onMarkVideoAsWatched, 'function');
});

test('missing or blank episode thumbnails recover from title poster then background', () => {
    const f = fixture(), Video = f.load('components/Video/Video.js');
    for (const absent of [undefined, null, '', '  ']) {
        const popup = f.mount(Video, { ...f.defaults(), thumbnail: absent }).render();
        const image = find(f.row(popup), (node) => node.type === f.Image)[0];
        assert.ok(image, 'A missing thumbnail must retain its image recovery slot');
        const h = f.imageHarness(image.props);
        assert.equal(h.tree.props.src, poster);
        h.fail(); assert.equal(h.tree.props.src, background);
        h.fail(); assert.match(text(h.tree), /Artwork unavailable/);
    }
});

for (const state of [
    { season: 1, episode: 2, watched: false, hideSpoilers: true, blurred: true },
    { season: 0, episode: 2, watched: false, hideSpoilers: true, blurred: true },
    { season: 1, episode: 0, watched: false, hideSpoilers: true, blurred: true },
    { season: 1, episode: 2, watched: true, hideSpoilers: true, blurred: false },
    { season: 1, episode: 2, watched: false, hideSpoilers: false, blurred: false },
]) test('drawer artwork recovery preserves spoiler policy: ' + JSON.stringify(state), () => {
    const f = fixture(state), Video = f.load('components/Video/Video.js');
    const popup = f.mount(Video, { ...f.defaults(), season: state.season, episode: state.episode, watched: state.watched }).render();
    const h = f.imageHarness(find(f.row(popup), (node) => node.type === f.Image)[0].props);
    for (const expected of [thumbnail, poster, background]) {
        assert.equal(h.tree.props.src, expected);
        assert.equal(h.tree.props.className.includes('blurred'), state.blurred);
        h.fail();
    }
    assert.match(text(h.tree), /Artwork unavailable/);
    assert.doesNotMatch(text(h.tree), /Episode title/);
    assert.equal(h.tree.props['aria-hidden'], 'true');
});

test('fully absent art produces a localized neutral fallback while retaining watch progress', () => {
    const f = fixture(), Video = f.load('components/Video/Video.js');
    const row = f.row(f.mount(Video, { ...f.defaults(), thumbnail: null, poster: null, background: null }).render());
    const image = find(row, (node) => node.type === f.Image)[0];
    assert.ok(image);
    const h = f.imageHarness(image.props);
    assert.match(text(h.tree), /Artwork unavailable/);
    assert.equal(find(h.tree, (node) => node.type === 'img').length, 0);
    assert.ok(find(row, (node) => node.props.className === 'progress-bar').length);
    assert.ok(f.calls.translations.some(({ key, options }) => key === 'ARTWORK_UNAVAILABLE' && options?.defaultValue === 'Artwork unavailable'));
});

test('new fallback metadata reaches memoized rows and never leaks onto their button props', () => {
    const f = fixture(), Video = f.load('components/Video/Video.js'), props = f.defaults();
    const component = f.mount(Video, props);
    const popup = component.render();
    assert.equal(popup.props.poster, undefined);
    assert.equal(popup.props.background, undefined);
    const firstRow = f.row(popup);
    assert.equal(firstRow.props.poster, undefined);
    assert.equal(firstRow.props.background, undefined);
    const h = f.imageHarness(find(firstRow, (node) => node.type === f.Image)[0].props);
    h.fail(); h.fail(); h.fail();
    const updated = { ...props, poster: 'https://metadata.example/updated-poster.jpg' };
    const row = f.row(component.render(updated));
    h.render(find(row, (node) => node.type === f.Image)[0].props);
    assert.equal(h.tree.props.src, thumbnail);
    h.fail(); assert.equal(h.tree.props.src, updated.poster);
});

test('artwork recovery preserves episode selection, play, watched callbacks and live playback', () => {
    const f = fixture(), Video = f.load('components/Video/Video.js');
    const popup = f.mount(Video, f.defaults()).render(), row = f.row(popup);
    find(row, (node) => node.props.className?.split(' ').includes('video-container'))[0].props.onClick();
    const play = find(row, (node) => node.type === f.Button && node.props.className === 'play-button-container')[0];
    play.props.onClick(event());
    assert.equal(f.calls.selected, 2);
    assert.equal(f.calls.navigation.length, 2);
    for (const [target, options] of f.calls.navigation) {
        assert.equal(target, '/sources/show:1:2');
        assert.equal(options.replace, true);
        assert.equal(options.state.streamioEpisodeAutoplay.id, 'show:1:2');
    }
    const menu = popup.props.renderMenu();
    const mark = find(menu, (node) => node.type === f.Button && node.props.title === 'CTX_MARK_WATCHED')[0];
    mark.props.onClick(event());
    assert.equal(f.calls.watched[0][0].id, 'show:1:2');
    assert.equal(f.calls.watched[0][1], false);
    const live = f.row(f.mount(Video, { ...f.defaults(), id: 'live', isEpg: true, season: null, episode: null,
        deepLinks: { player: '/player/live' } }).render());
    find(live, (node) => node.type === f.Button && node.props.className === 'play-button-container')[0].props.onClick(event());
    assert.equal(f.calls.navigation.at(-1)[0], '/player/live');
});
