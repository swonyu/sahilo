const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const src = path.join(__dirname, '../src');
function load(relative, dependencies, globals = {}) {
    const filename = path.join(src, relative);
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        fileName: filename,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
    }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(code, { module, exports: module.exports, ...globals, require(name) {
        if (Object.hasOwn(dependencies, name)) return dependencies[name];
        throw new Error('Unexpected dependency: ' + name);
    } }, { filename });
    return module.exports;
}

// Executes production component/hook bodies with deterministic synthetic hooks,
// rectangles and timers. This does not claim browser, physical gamepad or Safari QA.
function hooks({ queueState = false } = {}) {
    const slots = [];
    const stateUpdates = [];
    let cursor = 0;
    let pending = [];
    const changed = (slot, deps) => !slot || !deps || deps.some((value, index) => value !== slot.deps[index]);
    const react = {
        createElement: (type, attrs, ...children) => ({ type, attrs: attrs || {}, children }),
        useRef(initial) { const index = cursor++; return slots[index] ||= { current: initial }; },
        useState(initial) {
            const index = cursor++;
            if (!slots[index]) slots[index] = { value: typeof initial === 'function' ? initial() : initial, set(value) {
                const update = () => { slots[index].value = typeof value === 'function' ? value(slots[index].value) : value; };
                if (queueState) stateUpdates.push(update); else update();
            } };
            return [slots[index].value, slots[index].set];
        },
        useMemo(factory, deps) { const index = cursor++; if (changed(slots[index], deps)) slots[index] = { deps, value: factory() }; return slots[index].value; },
        useCallback(callback, deps) { return react.useMemo(() => callback, deps); },
        useEffect(effect, deps) {
            const index = cursor++;
            if (changed(slots[index], deps)) pending.push(() => { slots[index]?.cleanup?.(); slots[index] = { deps, cleanup: effect() }; });
        },
        useLayoutEffect(effect, deps) { react.useEffect(effect, deps); },
    };
    return { react, render(fn) { stateUpdates.splice(0).forEach(update => update()); cursor = 0; const result = fn(); const work = pending; pending = []; work.forEach(effect => effect()); return result; }, cleanup() { slots.forEach(slot => slot?.cleanup?.()); } };
}
const textOf = tree => Array.isArray(tree) ? tree.map(textOf).join('') : tree && typeof tree === 'object' ? textOf(tree.children) : typeof tree === 'string' || typeof tree === 'number' ? String(tree) : '';

function indicatorHarness() {
    const h = hooks();
    const timers = new Map();
    let id = 0;
    const translations = { SUBTITLES_DELAY: 'Subtitle delay', PLAYBACK_SPEED: 'Playback speed', VIDEO_SCALE: 'Video scale', PLAYER_SCALE_FIT: 'Fit', PLAYER_SCALE_CROP: 'Crop', PLAYER_SCALE_STRETCH: 'Stretch' };
    const useBinaryState = load('common/useBinaryState.js', { react: h.react });
    const Indicator = load('routes/Player/Indicator/Indicator.tsx', {
        react: h.react, classnames: (...values) => values.join(' '), i18next: { t: key => translations[key] || key },
        'stremio/components': { Transition: 'Transition' }, 'stremio/common': { useBinaryState }, './Indicator.less': {},
    }, { setTimeout(fn, ms) { timers.set(++id, { fn, ms }); return id; }, clearTimeout(id) { timers.delete(id); } }).default;
    let state = {};
    let disabled = false;
    const render = () => h.render(() => Indicator({ className: 'test', videoState: state, disabled }));
    return { timers, render, update(next, off = false) { state = next; disabled = off; render(); return render(); }, cleanup: h.cleanup,
        expire() { const [key, timer] = [...timers][0]; timers.delete(key); timer.fn(); return render(); },
    };
}

test('indicator initializes at zero, displays positive and negative delays, and renders reset to 0.00s', () => {
    const h = indicatorHarness();
    h.update({});
    assert.equal(h.update({ extraSubtitlesDelay: 0 }).attrs.when, false);
    assert.equal(h.timers.size, 0);
    let tree = h.update({ extraSubtitlesDelay: 500 });
    assert.equal(tree.attrs.when, true); assert.match(textOf(tree), /Subtitle delay 0\.50s/);
    tree = h.update({ extraSubtitlesDelay: -1250 });
    assert.match(textOf(tree), /Subtitle delay -1\.25s/); assert.equal(h.timers.size, 1);
    tree = h.update({ extraSubtitlesDelay: 0 });
    assert.equal(tree.attrs.when, true); assert.match(textOf(tree), /Subtitle delay 0\.00s/);
    assert.equal([...h.timers.values()][0].ms, 1000);
    assert.equal(h.expire().attrs.when, false);
    assert.equal(h.update({ extraSubtitlesDelay: 0 }).attrs.when, false);
    assert.equal(h.timers.size, 0);
    h.cleanup();
});

test('indicator resets a previously displayed nonzero delay to formatted zero and restarts its timer', () => {
    const h = indicatorHarness();
    h.update({}); h.update({ extraSubtitlesDelay: 500 });
    assert.match(textOf(h.update({ extraSubtitlesDelay: 1000 })), /Subtitle delay 1\.00s/);
    const previousTimer = [...h.timers.keys()][0];
    const reset = h.update({ extraSubtitlesDelay: 0 });
    assert.equal(reset.attrs.when, true); assert.match(textOf(reset), /Subtitle delay 0\.00s/);
    assert.equal(h.timers.has(previousTimer), false); assert.equal(h.timers.size, 1);
    h.cleanup();
});

test('indicator does not announce a populated mount but displays the first subsequent change', () => {
    const h = indicatorHarness();
    const initial = h.update({ extraSubtitlesDelay: 0, playbackSpeed: 1, videoScale: 'contain' });
    assert.equal(initial.attrs.when, false); assert.equal(h.timers.size, 0);
    const changed = h.update({ extraSubtitlesDelay: 500, playbackSpeed: 1, videoScale: 'contain' });
    assert.equal(changed.attrs.when, true); assert.match(textOf(changed), /Subtitle delay 0\.50s/);
    assert.match(textOf(h.update({ extraSubtitlesDelay: 0, playbackSpeed: 1, videoScale: 'contain' })), /Subtitle delay 0\.00s/);
    h.cleanup();
});

test('indicator preserves first-value suppression, playback speed, scale labels, disabled visibility and timer cleanup', () => {
    const h = indicatorHarness();
    h.update({});
    assert.equal(h.update({ playbackSpeed: 1, videoScale: 'contain' }).attrs.when, false);
    assert.match(textOf(h.update({ playbackSpeed: 1.5, videoScale: 'contain' })), /Playback speed 1\.5x/);
    assert.match(textOf(h.update({ playbackSpeed: 1.5, videoScale: 'cover' })), /Video scale Crop/);
    const disabled = h.update({ playbackSpeed: 1.5, videoScale: 'fill' }, true);
    assert.equal(disabled.attrs.when, false); assert.match(textOf(disabled), /Video scale Stretch/);
    assert.equal(h.timers.size, 1); h.cleanup(); assert.equal(h.timers.size, 0);
});

test('indicator rejects unavailable and malformed values without arming a display timer', () => {
    const h = indicatorHarness();
    h.update({}); h.update({ extraSubtitlesDelay: 0 });
    for (const invalid of [null, undefined, '1000', NaN, Infinity]) {
        assert.equal(h.update({ extraSubtitlesDelay: invalid }).attrs.when, false);
        assert.equal(h.timers.size, 0);
    }
    assert.match(textOf(h.update({ extraSubtitlesDelay: 0 })), /0\.00s/);
    h.cleanup();
});

test('indicator removes a pending subtitle-delay pill when native Off makes the delay unavailable', () => {
    const h = indicatorHarness();
    h.update({ extraSubtitlesDelay: 0 });
    const changed = h.update({ extraSubtitlesDelay: 2000 });
    assert.equal(changed.attrs.when, true); assert.match(textOf(changed), /Subtitle delay 2\.00s/);
    const timer = [...h.timers.keys()][0];
    assert.equal(h.update({ extraSubtitlesDelay: 2000 }, true).attrs.when, false);
    const off = h.update({ extraSubtitlesDelay: null });
    assert.equal(off.attrs.when, false);
    // Transition retains its current children while fading out; the pill itself
    // must be absent immediately, not merely scheduled for a later unmount.
    assert.equal(textOf(off), '');
    assert.deepEqual([...h.timers.keys()], [timer]);
    assert.equal(h.expire().attrs.when, false); assert.equal(h.timers.size, 0);
    h.cleanup();
});

test('indicator never leaves a label-only pill when an active value becomes malformed', () => {
    const h = indicatorHarness();
    h.update({ extraSubtitlesDelay: 0 }); h.update({ extraSubtitlesDelay: 500 });
    const timer = [...h.timers.keys()][0];
    for (const invalid of [null, undefined, '1000', NaN, Infinity]) {
        const tree = h.update({ extraSubtitlesDelay: invalid });
        assert.equal(tree.attrs.when, false); assert.equal(textOf(tree), '');
        assert.deepEqual([...h.timers.keys()], [timer]);
    }
    h.cleanup(); assert.equal(h.timers.size, 0);
});

test('unavailable subtitles do not suppress an independent valid playback-speed indicator', () => {
    const h = indicatorHarness();
    h.update({ playbackSpeed: 1, extraSubtitlesDelay: 500, videoScale: 'contain' });
    h.update({ playbackSpeed: 1.5, extraSubtitlesDelay: 500, videoScale: 'contain' });
    const tree = h.update({ playbackSpeed: 1.5, extraSubtitlesDelay: null, videoScale: 'contain' });
    assert.equal(tree.attrs.when, true); assert.match(textOf(tree), /Playback speed 1\.5x/);
    h.cleanup(); assert.equal(h.timers.size, 0);
});

function navigationHarness() {
    const h = hooks();
    const handlers = new Map();
    const focused = [];
    const clicked = [];
    const frames = [];
    let active = null;
    let overlay = null;
    let dedicated = false;
    let dropdown = null;
    const element = (name, x, y, classes = []) => ({ name, classList: classes, matches: () => false, closest: () => null,
        getBoundingClientRect: () => ({ left: x, top: y, width: 10, height: 10 }),
        focus() { active = this; focused.push(name); }, click() { clicked.push(name); },
    });
    const center = element('center', 100, 100);
    const elements = [center, element('far-left', 20, 100), element('left', 80, 100), element('right', 120, 100), element('up', 100, 80), element('down', 100, 120), element('diagonal', 115, 125)];
    const scope = items => ({ children: items, closest: () => null, querySelector(selector) { if (selector === ':focus') return items.includes(active) ? active : null; return dropdown; }, querySelectorAll: () => items });
    const section = scope(elements);
    const document = { querySelector: () => dedicated ? {} : null, querySelectorAll: () => overlay ? [overlay] : [] };
    const gamepad = { on(event, id, fn) { handlers.set(`${event}:${id}`, fn); }, off(event, id) { handlers.delete(`${event}:${id}`); } };
    const useNavigation = load('services/GamepadNavigation/useContentGamepadNavigation.tsx', { react: h.react, '../GamepadContext': { useGamepad: () => gamepad } }, { document, requestAnimationFrame(fn) { frames.push(fn); } }).default;
    const ref = { current: section };
    h.render(() => useNavigation(ref, 'content'));
    return { handlers, focused, clicked, center, elements, scope, element, cleanup: h.cleanup,
        active(value) { active = value; }, overlay(value) { overlay = value; }, dropdown(value) { dropdown = value; }, dedicated(value) { dedicated = value; },
        analog(value) { handlers.get('analog:content')(value); }, select() { handlers.get('buttonA:content')(); }, flush() { frames.splice(0).forEach(fn => fn()); },
    };
}

test('gamepad analog bus validates all four directions and preserves weighted nearest-neighbor selection', () => {
    const h = navigationHarness();
    for (const direction of ['left', 'right', 'up', 'down']) {
        h.active(h.center); h.analog(direction); assert.equal(h.focused.at(-1), direction);
    }
    h.active(h.center);
    const count = h.focused.length;
    for (const value of [undefined, '', 'diagonal', 'LEFT', null, 0]) h.analog(value);
    assert.equal(h.focused.length, count);
    h.active(null); h.analog('bogus'); assert.equal(h.focused.length, count);
    h.analog('right'); assert.equal(h.focused.at(-1), 'center');
    h.cleanup(); assert.equal(h.handlers.size, 0);
});

test('gamepad respects modal and dropdown scopes, dedicated modal ownership, selection and focus restoration', () => {
    const h = navigationHarness();
    h.active(h.center);
    const first = h.element('modal-first', 0, 0), second = h.element('modal-second', 20, 0);
    h.overlay(h.scope([first, second])); h.analog('right'); assert.equal(h.focused.at(-1), 'modal-first');
    h.analog('right'); assert.equal(h.focused.at(-1), 'modal-second');
    h.select(); assert.deepEqual(h.clicked, ['modal-second']);
    h.overlay(null); h.flush(); assert.equal(h.focused.at(-1), 'center');
    h.dropdown(h.scope([first, second])); h.analog('right'); assert.equal(h.focused.at(-1), 'modal-first');
    h.dedicated(true); const count = h.focused.length; h.analog('right'); assert.equal(h.focused.length, count);
    h.dedicated(false); h.dropdown(null);
    h.active(h.elements[2]); h.elements[2].classList = ['select-input-control']; h.select(); assert.deepEqual(h.clicked, ['modal-second']);
    h.cleanup();
});

test('SideDrawer narrows untrusted preview fields without changing valid movie or EPG metadata', () => {
    const h = hooks();
    // This metadata-only host has no mounted refs; body owns the initial focus.
    class HTMLElement {}
    const document = { body: new HTMLElement() };
    document.activeElement = document.body;
    h.react.forwardRef = component => component;
    h.react.memo = component => component;
    const now = Date.UTC(2026, 10, 10, 12);
    const epg = load('common/EPG/utils.ts', { './constants': { HOUR_IN_MS: 3600000 } }, { Date });
    const SideDrawer = load('routes/Player/SideDrawer/SideDrawer.tsx', {
        react: h.react, classnames: (...values) => values.join(' '), '@stremio/stremio-icons/react': 'Icon',
        'stremio/core': { useCore: () => ({ transport: { dispatch() {} } }) }, 'stremio/common': { CONSTANTS: {} },
        'stremio/common/EPG': { ...epg, useEpgNow: () => now }, 'stremio/components': { MetaPreview: 'MetaPreview', Video: 'Video' },
        'react-i18next': { useTranslation: () => ({ t: key => key }) },
        'stremio/common/useSeasons': () => ({ selectedSeason: null, videos: [], options: [] }),
        'stremio/common/episodeSearch': load('common/episodeSearch.ts', { react: h.react }),
        'stremio/routes/Details/Videos/Search': 'EpisodeSearch',
        'stremio/components/SegmentedControl': 'Segmented', './SideDrawer.less': {},
    }, { Date, document, HTMLElement }).default;
    const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === 'object' ? [tree, ...nodes(tree.children)] : [];
    const release = new Date(now);
    const metaItem = { name: 'Movie', description: 'Synopsis', logo: null, runtime: '90 min', releaseInfo: '2026', released: release, videos: [], links: [] };
    const render = (meta, isEpg = false) => nodes(h.render(() => SideDrawer({ metaItem: meta, seriesInfo: null, closeSideDrawer() {}, selected: 'program', isEpg }))).find(node => node.type === 'MetaPreview').attrs;
    const valid = render(metaItem);
    assert.equal(valid.name, 'Movie'); assert.equal(valid.description, 'Synopsis'); assert.equal(valid.runtime, '90 min'); assert.equal(valid.released, release);
    const malformed = render({ ...metaItem, name: { bad: true }, runtime: [], releaseInfo: 12, released: '2026', description: false });
    assert.equal(malformed.name, '');
    for (const key of ['runtime', 'releaseInfo', 'description']) assert.equal(malformed[key], null, key);
    assert.equal(malformed.released, '2026');
    const program = { id: 'program', title: 'Live fixture', overview: 'Program synopsis', runtime: '45 min', releaseInfo: 'Episode 1', released: '2026-11-10', startTime: new Date(now - 60000).toISOString(), endTime: new Date(now + 60000).toISOString() };
    const live = render({ ...metaItem, videos: [program] }, true);
    assert.equal(live.name, 'Live fixture'); assert.equal(live.description, 'Program synopsis'); assert.equal(live.runtime, '45 min'); assert.equal(live.releaseInfo, 'Episode 1');
    // The new upstream MetaPreview accepts ISO date strings as well as Date.
    assert.equal(live.released, '2026-11-10');
    h.cleanup();
});

function fullscreenHarness(webkit = true) {
    // Render only after queued updates are applied, including Player's effect
    // cleanup(null) and setup(newVideo) in the same batch.
    const h = hooks({ queueState: true });
    const listeners = () => {
        const callbacks = new Map();
        return { callbacks,
            addEventListener(name, fn) { if (!callbacks.has(name)) callbacks.set(name, new Set()); callbacks.get(name).add(fn); },
            removeEventListener(name, fn) { callbacks.get(name)?.delete(fn); if (callbacks.get(name)?.size === 0) callbacks.delete(name); },
            fire(name, event) { [...callbacks.get(name) || []].forEach(fn => fn(event)); },
            listenerCount(name) { return callbacks.get(name)?.size || 0; },
        };
    };
    const document = { ...listeners(), fullscreenElement: null, fullscreenEnabled: false, documentElement: { async requestFullscreen() { document.fullscreenElement = document.documentElement; document.fire('fullscreenchange'); } }, exitFullscreen() { document.fullscreenElement = null; document.fire('fullscreenchange'); } };
    const shellEvents = new Map(), shellCalls = [];
    const shell = { active: false, send(...args) { shellCalls.push(args); }, on(name, fn) { if (!shellEvents.has(name)) shellEvents.set(name, new Set()); shellEvents.get(name).add(fn); }, off(name, fn) { shellEvents.get(name)?.delete(fn); if (shellEvents.get(name)?.size === 0) shellEvents.delete(name); } };
    class Video { constructor() { Object.assign(this, listeners(), { enterCalls: 0, exitCalls: 0 }); } }
    if (webkit) {
        Video.prototype.webkitEnterFullscreen = function () { this.enterCalls++; this.webkitDisplayingFullscreen = true; this.fire('webkitbeginfullscreen'); };
        Video.prototype.webkitExitFullscreen = function () { this.exitCalls++; this.webkitDisplayingFullscreen = false; this.fire('webkitendfullscreen'); };
    }
    const Fullscreen = load('common/Fullscreen/FullscreenProvider.tsx', {
        react: h.react, '../CoreSuspender': { withCoreSuspender: component => component }, '../Shortcuts': { getKeyboardShortcutKey: event => event.key },
        '../Shortcuts/useShortcut': () => {}, '../useSettings': () => [{ escExitFullscreen: true }],
        './FullscreenContext': { Provider: 'Provider' }, '../Platform': { usePlatform: () => ({ shell }) },
    }, { HTMLVideoElement: Video, document, console }).default;
    const render = () => h.render(() => Fullscreen({ children: null })).attrs.value;
    return { render, document, shell, shellEvents, shellCalls, Video, cleanup: h.cleanup };
}

test('fullscreen narrows optional Safari methods while preserving video state, Escape and listener cleanup', async () => {
    const h = fullscreenHarness();
    let value = h.render(); assert.equal(value[4], false);
    const video = new h.Video(); value[5](video); value = h.render(); assert.equal(value[4], true);
    await value[1](); value = h.render(); assert.equal(value[0], true);
    h.document.fire('keydown', { key: 'Escape' }); value = h.render(); assert.equal(value[0], false);
    video.webkitEnterFullscreen = undefined; await value[1]();
    video.webkitDisplayingFullscreen = true; video.webkitExitFullscreen = undefined; value[2]();
    h.cleanup(); assert.equal(h.document.callbacks.size, 0); assert.equal(video.callbacks.size, 0); assert.equal(h.shellEvents.size, 0);
});

test('fullscreen retains standard DOM and shell paths without Safari support', async () => {
    const h = fullscreenHarness(false);
    let value = h.render(); value[5](new h.Video()); value = h.render(); assert.equal(value[4], false);
    await value[1](); assert.equal(h.document.fullscreenElement, null);
    h.document.fullscreenEnabled = true; value = h.render(); assert.equal(value[4], true);
    await value[1](); value = h.render(); assert.equal(value[0], true);
    value[2](); value = h.render(); assert.equal(value[0], false);
    h.shell.active = true; await value[1](); value[2]();
    assert.equal(h.shellCalls.length, 2); assert.equal(h.shellCalls[0][0], 'win-set-visibility');
    assert.equal(h.shellCalls[0][1].fullscreen, true); assert.equal(h.shellCalls[1][1].fullscreen, false);
    h.cleanup(); assert.equal(h.document.callbacks.size, 0); assert.equal(h.shellEvents.size, 0);
});

function mountedFullscreen() {
    const h = fullscreenHarness();
    const first = new h.Video(), replacement = new h.Video();
    h.render()[5](first);
    return { h, first, replacement, value: h.render() };
}

test('fullscreen directly replacing A with B transfers both WebKit subscriptions', () => {
    const { h, first, replacement, value } = mountedFullscreen();
    try {
        value[5](replacement); h.render();
        assert.equal(first.listenerCount('webkitbeginfullscreen'), 0);
        assert.equal(first.listenerCount('webkitendfullscreen'), 0);
        assert.equal(replacement.listenerCount('webkitbeginfullscreen'), 1);
        assert.equal(replacement.listenerCount('webkitendfullscreen'), 1);
    } finally { h.cleanup(); }
});

test('fullscreen batches Player cleanup(null) and setup(B) while transferring subscriptions', () => {
    const { h, first, replacement, value } = mountedFullscreen();
    try {
        value[5](null); value[5](replacement); h.render();
        assert.equal(first.listenerCount('webkitbeginfullscreen'), 0);
        assert.equal(first.listenerCount('webkitendfullscreen'), 0);
        assert.equal(replacement.listenerCount('webkitbeginfullscreen'), 1);
        assert.equal(replacement.listenerCount('webkitendfullscreen'), 1);
    } finally { h.cleanup(); }
});

test('fullscreen observes replacement B beginning fullscreen through the current command', async () => {
    const { h, first, replacement, value } = mountedFullscreen();
    try {
        value[5](null); value[5](replacement);
        let current = h.render();
        await current[1](); current = h.render();
        assert.equal(first.enterCalls, 0);
        assert.equal(replacement.enterCalls, 1);
        assert.equal(current[0], true);
    } finally { h.cleanup(); }
});

test('fullscreen ignores stale A events after replacement B owns playback', () => {
    const { h, first, replacement, value } = mountedFullscreen();
    try {
        value[5](replacement); h.render();
        first.webkitDisplayingFullscreen = true; first.fire('webkitbeginfullscreen');
        assert.equal(h.render()[0], false);
    } finally { h.cleanup(); }
});

test('fullscreen observes replacement B ending fullscreen when the controller was true', async () => {
    const { h, replacement, value } = mountedFullscreen();
    try {
        await value[1]();
        let current = h.render(); assert.equal(current[0], true);
        current[5](null); current[5](replacement); current = h.render();
        replacement.webkitDisplayingFullscreen = true; current[2]();
        assert.equal(replacement.exitCalls, 1);
        assert.equal(h.render()[0], false);
    } finally { h.cleanup(); }
});

test('fullscreen commands immediately target B before render and safely stop after unregistering', async () => {
    const { h, first, replacement, value } = mountedFullscreen();
    try {
        value[5](replacement); await value[1]();
        assert.equal(first.enterCalls, 0); assert.equal(replacement.enterCalls, 1);
        value[2](); assert.equal(replacement.exitCalls, 1);
        value[5](null); await value[1](); value[2]();
        assert.equal(first.exitCalls, 0); assert.equal(replacement.exitCalls, 1);
        assert.equal(replacement.enterCalls, 1);
        assert.equal(h.render()[4], false);
        assert.equal(first.callbacks.size, 0); assert.equal(replacement.callbacks.size, 0);
    } finally { h.cleanup(); }
});

test('fullscreen unmount after replacement removes video, DOM and shell subscriptions', () => {
    const { h, first, replacement, value } = mountedFullscreen();
    value[5](null); value[5](replacement); h.render(); h.cleanup();
    assert.equal(first.callbacks.size, 0); assert.equal(replacement.callbacks.size, 0);
    assert.equal(h.document.callbacks.size, 0); assert.equal(h.shellEvents.size, 0);
});

test('interval restart and unmount cancel the concrete timer returned by the runtime', () => {
    for (const objectHandle of [false, true]) {
        const h = hooks(); const timers = new Map(); let id = 0; let ticks = 0;
        const useInterval = load('common/useInterval.ts', { react: h.react }, {
            setInterval(fn, duration) { const handle = objectHandle ? { id: ++id } : ++id; timers.set(handle, { fn, duration }); return handle; },
            clearInterval(handle) { assert.equal(timers.has(handle), true); timers.delete(handle); },
        }).default;
        const timer = h.render(() => useInterval(250));
        timer.start(() => ticks++); const first = [...timers.keys()][0];
        assert.equal(timers.get(first).duration, 250); timers.get(first).fn(); assert.equal(ticks, 1);
        timer.start(() => ticks += 2); assert.equal(timers.has(first), false); assert.equal(timers.size, 1);
        timer.cancel(); timer.cancel(); assert.equal(timers.size, 0);
        timer.start(() => ticks++); h.cleanup(); assert.equal(timers.size, 0);
    }
});

test('component-owned declarations accept supported props and reject mismatched values and refs', () => {
    const filename = path.join(src, '__uiBoundaryProbe.tsx');
    const lines = [
        "import React from 'react';",
        "import MetaPreview from './components/MetaPreview';",
        "import Popup from './components/Popup';",
        "import useToast from './common/Toast/useToast';",
        'const preview = <MetaPreview name="Fixture" released={new Date()} description={null} show={{ href: "#/detail/movie/fixture", onClick: (event: React.MouseEvent<HTMLDivElement>) => { event.currentTarget.align; } }}><span /></MetaPreview>;',
        'const datedPreview = <MetaPreview name="Fixture" released="2026-11-10" />;',
        'const popup = <Popup renderLabel={({ ref, children }) => <div ref={ref}>{children}</div>} renderMenu={() => null} />;',
        'useToast().show({ type: "error", title: "Fixture", message: "Details", timeout: 3000 });',
        'const badName = <MetaPreview name={12} />;',
        'const badReleased = <MetaPreview name="Fixture" released={123} />;',
        'const badRef = <MetaPreview ref={React.createRef<HTMLVideoElement>()} />;',
        'const badDirection = <Popup direction="sideways" renderLabel={() => null} renderMenu={() => null} />;',
        'const missingRenderer = <Popup renderMenu={() => null} />;',
        'useToast().show({ type: "error", title: "Fixture", message: 12, timeout: 3000 });',
        'const badShowHandler = <MetaPreview name="Fixture" show={{ href: "#", onClick: (event: React.MouseEvent<HTMLVideoElement>) => { event.currentTarget.play(); } }} />;',
    ];
    const configPath = path.join(__dirname, '../tsconfig.typecheck.json');
    const config = ts.readConfigFile(configPath, ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, path.dirname(configPath));
    const host = ts.createCompilerHost(parsed.options);
    const originalGetSourceFile = host.getSourceFile.bind(host);
    host.getSourceFile = (file, ...args) => file === filename ? ts.createSourceFile(file, lines.join('\n'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX) : originalGetSourceFile(file, ...args);
    const program = ts.createProgram([...parsed.fileNames, filename], { ...parsed.options, noEmit: true }, host);
    const fixture = program.getSourceFile(filename);
    const diagnostics = program.getSemanticDiagnostics(fixture);
    const diagnosticLines = diagnostics.map(diagnostic => fixture.getLineAndCharacterOfPosition(diagnostic.start).line + 1);
    assert.deepEqual(diagnosticLines, [9, 10, 11, 12, 13, 14, 15], diagnostics.map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')).join('\n'));
});
