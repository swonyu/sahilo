const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const sourceRoot = path.resolve(__dirname, '../src');
const controlDir = 'routes/Player/ControlBar';
const translate = (key, options) => (options?.defaultValue ?? key).replace('{{time}}', options?.time);
const empty = () => undefined;
const seekProps = { ariaLabel: 'Seek', keyboardStep: 5000, minimumValue: 10000, maximumValue: 105000, value: 59000 };

function fixture({ shellActive = false, binaryState = false, width = 100 } = {}) {
    const handlers = new Map();
    const modules = new Map();
    const hooks = {
        ...React,
        useState: (value) => [typeof value === 'function' ? value() : value, empty],
        useRef: () => ({ current: { getBoundingClientRect: () => ({ x: 20, y: 10, width }) } }),
        useCallback: (callback) => callback,
        useMemo: (factory) => factory(),
        useLayoutEffect: empty,
        useEffect: empty,
    };
    const dependencies = {
        react: hooks,
        i18next: { t: translate },
        'react-i18next': { useTranslation: () => ({ t: translate }) },
        '@stremio/stremio-icons/react': { default: () => null },
        'stremio/services': { useServices: () => ({ chromecast: { active: false } }) },
        'stremio/common': { useBinaryState: () => [binaryState, empty, empty, empty], usePlatform: () => ({ isMobile: false, shell: { active: shellActive } }) },
        'stremio/common/workspaceUiCopy': require('../src/common/workspaceUiCopy'),
        'stremio/common/useRouteFocused': { default: () => true },
        'stremio/common/interfaceScale': { getInterfaceScale: () => 1 },
        'stremio/common/useAnimationFrame': () => [(callback) => callback(), empty],
        'stremio/common/useLiveRef': (current) => ({ current }),
    };
    const window = {
        addEventListener: (name, listener) => handlers.set(name, listener),
        removeEventListener: (name) => handlers.delete(name),
    };
    const document = { documentElement: { className: '' } };
    function load(relativePath) {
        if (modules.has(relativePath)) return modules.get(relativePath);
        const filename = path.join(sourceRoot, relativePath);
        const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
            fileName: 'fixture.tsx',
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
        }).outputText;
        const module = { exports: {} };
        vm.runInNewContext(source, {
            module, window, document,
            require(name) {
                if (name === './styles') return new Proxy({}, { get: (_, key) => key });
                if (name === 'stremio/components') return { Slider: load('components/Slider/Slider.js') };
                if (name === './SeekBar' || name === './VolumeSlider') return load(`${controlDir}/${name.slice(2)}/${name.slice(2)}.js`);
                if (name.startsWith('.')) return load(path.normalize(path.join(path.dirname(relativePath), name + '.js')));
                return dependencies[name] ?? require(name);
            },
        }, { filename });
        modules.set(relativePath, module.exports);
        return module.exports;
    }
    return { handlers, load };
}

function keyEvent(key, type = 'keydown', overrides = {}) {
    return {
        key, type, ...overrides, stopped: false, prevented: false,
        stopPropagation() { this.stopped = true; },
        preventDefault() { this.prevented = true; },
    };
}

test('slider exposes its range and commits one keyboard change with clamping', () => {
    const { load } = fixture();
    const Slider = load('components/Slider/Slider.js');
    const commits = [];
    const props = Slider({ ...seekProps, buffered: Infinity, formatValueText: (value) => `${value / 1000} seconds`,
        onSlide: () => assert.fail('Keyboard updates must not preview and commit twice'), onComplete: (value) => commits.push(value) }).props;
    assert.equal(props.role, 'slider');
    assert.equal(props.tabIndex, 0);
    assert.equal(props['aria-valuetext'], '59 seconds');
    assert.equal(props['aria-valuemin'], 10000);
    assert.equal(props['aria-valuemax'], 105000);

    const arrow = keyEvent('ArrowRight');
    props.onKeyDown(arrow);
    assert.equal(arrow.prevented && arrow.stopped, true);
    const arrowUp = keyEvent('ArrowRight', 'keyup');
    props.onKeyUp(arrowUp);
    assert.equal(arrowUp.stopped, true);
    props.onKeyDown(keyEvent('Home'));
    props.onKeyDown(keyEvent('PageUp'));
    assert.deepEqual(commits, [64000, 10000, 105000]);
    for (const event of [keyEvent(' '), keyEvent('Escape'), keyEvent('ArrowRight', 'keydown', { shiftKey: true })]) {
        props.onKeyDown(event);
        assert.equal(event.stopped || event.prevented, false);
    }
    assert.equal(commits.length, 3);
});

test('invalid ranges or values disable the slider and never produce nonfinite style or ARIA values', () => {
    const { load } = fixture();
    const Slider = load('components/Slider/Slider.js');
    for (const values of [{ value: Infinity }, { minimumValue: NaN }, { maximumValue: 1 }, { maximumValue: Infinity }, { minimumValue: -Number.MAX_VALUE, maximumValue: Number.MAX_VALUE }]) {
        const props = { ...seekProps, ...values, onComplete: () => assert.fail('Disabled slider should not commit') };
        const html = renderToStaticMarkup(React.createElement(Slider, props));
        assert.match(html, /aria-disabled="true"/);
        assert.match(html, /tabindex="-1"/);
        assert.doesNotMatch(html, /Infinity|NaN/);
        Slider(props).props.onKeyDown(keyEvent('End'));
    }
});

test('pointer and touch still preview and commit bounded values; a collapsed track does neither', () => {
    const { load, handlers } = fixture();
    const Slider = load('components/Slider/Slider.js');
    const changes = [];
    const props = Slider({ ...seekProps, onSlide: (value) => changes.push(['preview', value]),
        onComplete: (value) => changes.push(['commit', value]) }).props;
    props.onMouseDown({ button: 0, clientX: -20 });
    handlers.get('mouseup')({ clientX: 200 });
    props.onTouchStart({ touches: [{ clientX: 70 }], preventDefault: empty });
    handlers.get('touchend')({ changedTouches: [{ clientX: 70 }] });
    assert.deepEqual(changes, [['preview', 10000], ['commit', 105000], ['preview', 57500], ['commit', 57500]]);
    assert.equal(handlers.size, 0);

    const collapsed = fixture({ width: 0 });
    collapsed.load('components/Slider/Slider.js')({ ...seekProps, onSlide: () => assert.fail('No pointer position') })
        .props.onMouseDown({ button: 0, clientX: 20 });
    assert.equal(collapsed.handlers.size, 0);
});

test('control buttons use native activation and block duplicate Space/Enter shortcuts only', () => {
    const { load } = fixture();
    const Button = load(`${controlDir}/ControlButton.js`);
    const props = Button.render({ label: 'Play', children: 'Play' }, null).props;
    assert.equal(props.type, 'button');
    assert.equal(props['aria-label'], 'Play');
    for (const key of [' ', 'Enter']) {
        for (const type of ['keydown', 'keyup']) {
            const event = keyEvent(key, type);
            (type === 'keydown' ? props.onKeyDown : props.onKeyUp)(event);
            assert.equal(event.stopped, true);
            assert.equal(event.prevented, false);
        }
    }
    const arrow = keyEvent('ArrowRight');
    props.onKeyDown(arrow);
    assert.equal(arrow.stopped, false);
});

test('player bar renders unavailable controls disabled and does not show a missing next episode', () => {
    const { load } = fixture();
    const ControlBar = load(`${controlDir}/ControlBar.js`);
    const html = renderToStaticMarkup(React.createElement(ControlBar, { paused: null, muted: null, playbackSpeed: null, duration: null }));
    assert.match(html, /<button[^>]*aria-label="PLAYER_PLAY"[^>]*disabled/);
    assert.match(html, /<button[^>]*aria-label="Subtitles"[^>]*disabled/);
    assert.match(html, /<button[^>]*aria-label="AUDIO_TRACKS"[^>]*disabled/);
    assert.match(html, /<button[^>]*aria-label="More playback controls"[^>]*aria-expanded="false"/);
    assert.doesNotMatch(html, /PLAYER_NEXT_VIDEO/);
});

test('live seeking retains timestamp bounds and describes the delay; remaining time handles an unknown speed', () => {
    const { load } = fixture({ binaryState: true });
    const SeekBar = load(`${controlDir}/SeekBar/SeekBar.js`);
    const render = (props) => renderToStaticMarkup(React.createElement(SeekBar, props));
    const live = render({ live: true, seekable: true, time: 90000, liveTiming: { start: 60000, end: 180000, tolerance: 1000 } });
    assert.match(live, /aria-valuemin="60000" aria-valuemax="180000" aria-valuenow="90000" aria-valuetext="1 minute, 30 seconds behind live"/);
    assert.match(live, /<button[^>]*aria-label="Go live"/);
    assert.match(render({ live: true, seekable: true, time: 90000 }), /aria-disabled="true"/);

    const onDemand = render({ seekable: true, duration: 180000, time: 90000, playbackSpeed: null });
    assert.match(onDemand, /<button[^>]*aria-label="Remaining time"[^>]*aria-pressed="true"/);
    const remainingLabel = onDemand.match(/<button[^>]*aria-label="Remaining time"[^>]*><span[^>]*>(.*?)<\/span><\/button>/s);
    assert.ok(remainingLabel, 'Remaining time retains its visible label');
    assert.equal(remainingLabel[1].replace(/<wbr\s*\/?>/g, ''), '−00:01:30');
    assert.match(remainingLabel[0], /aria-description="1 minute, 30 seconds remaining"/);
    assert.doesNotMatch(onDemand, /Infinity|NaN/);
});

test('web and shell volume keep their respective limits and mute values', () => {
    for (const [shellActive, expectedMax] of [[false, 100], [true, 200]]) {
        const { load } = fixture({ shellActive });
        const VolumeSlider = load(`${controlDir}/VolumeSlider/VolumeSlider.js`);
        const render = (props) => renderToStaticMarkup(React.createElement(VolumeSlider, props));
        const value = shellActive ? 155 : 85;
        assert.match(render({ volume: value }), new RegExp(`aria-valuemax="${expectedMax}" aria-valuenow="${value}" aria-valuetext="${value}%${shellActive ? ' boosted' : ''}"`));
        assert.match(render({ volume: value, muted: true }), /aria-valuenow="0" aria-valuetext="0%"/);
    }
});

function mountPlayerShortcuts() {
    const windowListeners = new Map();
    const shortcuts = new Map();
    const timers = new Map();
    const calls = [];
    let timerId = 0;
    let speedHold = null;
    let binaryStateIndex = 0;
    const video = {
        state: { paused: false, live: null, loaded: true, stream: null },
        setPaused: (paused) => calls.push(['paused', paused]),
    };
    const Player = ts.transpileModule(fs.readFileSync(path.join(sourceRoot, 'routes/Player/Player.js'), 'utf8'), {
        fileName: 'fixture.tsx',
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
    }).outputText;
    const module = { exports: {} };
    const imports = {
        react: {
            ...React,
            useState: (value) => [typeof value === 'function' ? value() : value, empty],
            useMemo: (compute) => compute(),
            useCallback: (callback) => callback,
            useRef: (current) => ({ current }),
            useEffect: empty,
            useLayoutEffect: (effect) => effect(),
        },
        'react-router': { useParams: () => ({}), useNavigate: () => empty, useLocation: () => ({}) },
        'react-router-dom': { useSearchParams: () => [new URLSearchParams()] },
        'react-i18next': { useTranslation: () => ({ t: translate }) },
        'stremio/common/useRouteFocused': { default: () => true },
        'stremio/common/useWorkspaceAccess': { default: () => null },
        'stremio/core': { useCore: () => ({ transport: { dispatch: empty } }) },
        'stremio/services': { useServices: () => ({ chromecast: { active: false } }), useGamepad: empty },
        'stremio/services/GamepadNavigation': { useContentGamepadNavigation: empty },
        'stremio/common': {
            useProfile: () => ({ settings: {} }),
            useSettings: () => [{}],
            useStreamingServer: () => ({ playbackDevices: null, statistics: { type: 'Ready' } }),
            usePlatform: () => ({ shell: { active: false, state: {} } }),
            useToast: empty,
            useDiscord: () => ({ setActivity: empty }),
            useFullscreen: () => [],
            useBinaryState: () => {
                const statistics = binaryStateIndex++ === 4;
                return [false, () => { if (statistics) calls.push('statistics-open'); },
                    () => { if (statistics) calls.push('statistics-close'); },
                    () => { if (statistics) calls.push('statistics-toggle'); }];
            },
            withCoreSuspender: (component) => component,
            useShortcut: (name, callback) => shortcuts.set(name, callback),
            getKeyboardShortcutKey: (event) => event.code,
            getKeyboardShortcutKeys: (event) => [event.code],
        },
        'stremio/common/EPG': { useLiveRefresh: empty },
        'stremio-router/toPath': { default: empty },
        'stremio-router': { useGoBack: () => empty },
        'stremio/components': { HorizontalNavBar: 'header', Transition: 'div', ContextMenu: 'div' },
        'stremio/core/accountStorage': { isWebsiteAccount: () => false, getActiveAccountId: () => null },
        'stremio/common/episodeAutoplay': { automaticPlaybackApproval: empty },
        '../MetaDetails/StreamsList/streamListState': { getSourcePreferenceKey: empty },
        './playbackPolicy': { getPlaybackQuality: () => ({ level: 'hd' }), canLoadStream: () => true, getStreamPathKind: empty, getSourceFormat: () => ({}) },
        './playbackRecovery': { isManagedBrowserPlayback: () => false, getPlaybackRecovery: empty, getSourceRecoveryPath: empty, getShowSourcesPath: empty, createPlaybackLoadGate: empty },
        './usePlayer': () => [{ metaItem: null, nextVideo: null, selected: { stream: { infoHash: 'fixture' } } }],
        './usePlayOnDevice': { default: () => ({ streamingUrl: null }) },
        './useCastDevice': { default: () => ({ isCasting: () => false }) },
        './useKeyboardSeek': { default: () => ({ time: null, release: () => calls.push('seek-release') }) },
        './usePlaybackSpeedHold': { default: () => ({
            isActive: () => speedHold !== null,
            start: (source) => { speedHold = source; calls.push(['hold-start', source]); },
            finish: (source) => {
                if (speedHold === null || source !== speedHold) return null;
                speedHold = null;
                calls.push(['hold-finish', source]);
                return 'pending';
            },
        }) },
        './useStatistics': { default: () => ({}) },
        './useVideo': () => video,
        './useBrowserAudioGain': ({ volume, muted, setVolume, setMuted }) => ({ volume, muted, changeVolume: setVolume, changeMuted: setMuted, controls: null }),
        './usePlaybackMonitor': empty,
        './useIntroPreference': { default: () => [false] },
        './skipSegments': require('../src/routes/Player/skipSegments'),
        './useSkipSegments': { default: () => ({ saved: null, save: empty, identityKey: null }) },
        './useIntroSkip': () => ({ manualSeek: empty, shouldReportTime: () => true }),
        'stremio/common/workspaceUiCopy': require('../src/common/workspaceUiCopy'),
        './introMarkers': require('../src/routes/Player/introMarkers'),
        './useAudio': { default: empty },
        './subtitleSourceHandoff': require('../src/routes/Player/subtitleSourceHandoff'),
        './useSubtitles': { default: () => ({}) },
        './useMediaSession': { default: empty },
        './styles': { 'player-container': 'player', overlayHidden: 'hidden' },
        './Buffering': { default: 'div' },
        './TvPlaybackMenu': 'div',
        './AudioMenu': { default: 'div' },
        './SideDrawerButton': { default: 'div' },
        './SideDrawer': { default: 'div' },
        './Indicator/Indicator': { default: 'div' },
    };
    vm.runInNewContext(Player, {
        module,
        window: {
            addEventListener: (type, handler) => windowListeners.set(type, handler),
            removeEventListener: (type) => windowListeners.delete(type),
        },
        setTimeout: (callback) => { timers.set(++timerId, callback); return timerId; },
        clearTimeout: (id) => timers.delete(id),
        require(name) {
            if (Object.hasOwn(imports, name)) return imports[name];
            if (name.startsWith('.')) return 'div';
            return require(name);
        },
    });
    const player = module.exports().props;
    const controls = { closest: () => true, matches: () => true };
    const surface = { closest: () => null };
    const key = (type, code, target) => windowListeners.get(type)({ code, target });
    return { calls, controls, key, player, shortcuts, surface, timers };
}

test('D releases the Statistics hold even when the key is released over a player control', () => {
    const { calls, controls, key, shortcuts, timers } = mountPlayerShortcuts();
    const startStatistics = shortcuts.get('statisticsMenu');
    startStatistics();
    assert.equal(timers.size, 1);
    key('keyup', 'KeyD', controls);
    assert.equal(timers.size, 0);
    assert.equal(calls.at(-1), 'statistics-toggle');

    startStatistics();
    assert.equal(timers.size, 1);
    const [id, timer] = timers.entries().next().value;
    timers.delete(id);
    timer();
    assert.equal(calls.at(-1), 'statistics-open');
    key('keyup', 'KeyD', controls);
    assert.equal(calls.at(-1), 'statistics-close');
});

test('Space remains native on controls and focus migration ends any pending player Space hold', () => {
    const { calls, controls, key, player, surface } = mountPlayerShortcuts();
    key('keydown', 'Space', controls);
    key('keyup', 'Space', controls);
    assert.deepEqual(calls, []);

    key('keydown', 'Space', surface);
    player.onFocusCapture({ target: controls });
    key('keyup', 'Space', controls);
    assert.deepEqual(calls, [['hold-start', 'keyboard'], ['hold-finish', 'keyboard'], 'seek-release']);

    key('keydown', 'Space', surface);
    key('keyup', 'Space', surface);
    assert.deepEqual(calls.at(-1), ['paused', true]);
});

test('Show sources is a named native action inside the same compact and desktop control group', () => {
    const { load } = fixture({ binaryState: true });
    const ControlBar = load(`${controlDir}/ControlBar.js`);
    const destinations = [];
    const props = { onShowSources: () => destinations.push('current episode sources') };
    const html = renderToStaticMarkup(React.createElement(ControlBar, props));
    assert.match(html, /control-bar-buttons-menu-container open[^>]*><button[^>]*type="button"[^>]*aria-label="Show sources"[^>]*>Show sources<\/button>/);
    const bar = ControlBar.render(props, null);
    const group = bar.props.children[1].props.children.at(-1);
    const source = group.props.children[0];
    source.props.onClick();
    assert.deepEqual(destinations, ['current episode sources']);
    assert.doesNotMatch(renderToStaticMarkup(React.createElement(ControlBar)), /Show sources/);
});

test('Play on TV opens the shared dialog in browser and shell even without Cast SDK readiness', () => {
    for (const shellActive of [false, true]) {
        const { load } = fixture({ shellActive, binaryState: true });
        const ControlBar = load(`${controlDir}/ControlBar.js`);
        let opened = 0;
        const props = { castMenuOpen: true, onToggleCastDevicesMenu: () => { opened++; } };
        const tree = ControlBar.render(props, null);
        const visit = (node) => {
            if (!node || typeof node !== 'object') return null;
            if (node.props?.label === 'Play on TV') return node;
            for (const child of React.Children.toArray(node.props?.children)) { const result = visit(child); if (result) return result; }
            return null;
        };
        const button = visit(tree); assert.ok(button); assert.equal(button.props.disabled, false);
        assert.equal(button.props['aria-haspopup'], 'dialog'); assert.equal(button.props['aria-expanded'], true);
        button.props.onClick(); assert.equal(opened, 1);
        const html = renderToStaticMarkup(React.createElement(ControlBar, props));
        assert.match(html, /aria-label="Play on TV"[^>]*aria-controls="streamio-tv-controls"/);
    }
});


test('a source without listed subtitles keeps the menu reachable when local import is supported', () => {
    const { load } = fixture();
    const ControlBar = load(`${controlDir}/ControlBar.js`);
    const html = renderToStaticMarkup(React.createElement(ControlBar, { paused: false, muted: false,
        playbackSpeed: 1, subtitlesTracks: [], canImportLocalSubtitles: true }));
    assert.match(html, /<button[^>]*aria-label="Subtitles"/);
    assert.doesNotMatch(html, /<button[^>]*aria-label="Subtitles"[^>]*disabled/);
});

test('verified browser boost exposes 200 percent with an accessible reset and retains the normal unverified range', () => {
    const { load } = fixture();
    const VolumeSlider = load(`${controlDir}/VolumeSlider/VolumeSlider.js`);
    const boosted = renderToStaticMarkup(React.createElement(VolumeSlider, { volume: 175, browserBoost: true }));
    assert.match(boosted, /aria-valuemax="200" aria-valuenow="175" aria-valuetext="175% boosted"/);
    assert.match(boosted, /audio-boost/);
    const ordinary = renderToStaticMarkup(React.createElement(VolumeSlider, { volume: 100, browserBoost: false }));
    assert.match(ordinary, /aria-valuemax="100"/);
    const ControlBar = load(`${controlDir}/ControlBar.js`);
    const render = audioBoost => renderToStaticMarkup(React.createElement(ControlBar, { volume: 100, muted: false, audioBoost }));
    assert.match(render({ phase: 'idle', enable() {} }), /Enable audio boost up to 200%/);
    assert.match(render({ phase: 'ready', reset() {} }), /aria-pressed="true" aria-label="Turn off audio boost"/);
    assert.match(render({ phase: 'ready', reset() {} }), /Reset boost/);
    assert.match(render({ phase: 'unavailable', enable() {} }), /role="status">Boost unavailable for this source/);
    assert.doesNotMatch(render(null), /Enable audio boost|Reset boost/);
});
