// Actual Player effect/callback regression; controlled geometry, no browser or provider.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const frontendRoot = process.env.PLAYER_DOCK_TEST_PACKAGE
    ? path.dirname(process.env.PLAYER_DOCK_TEST_PACKAGE) : path.join(__dirname, '..');
const dependencyRequire = createRequire(path.join(frontendRoot, 'package.json'));
const ts = dependencyRequire('typescript');
const playerPath = process.env.PLAYER_DOCK_TEST_SOURCE || path.join(frontendRoot, 'src/routes/Player/Player.js');
const source = fs.readFileSync(playerPath, 'utf8');
const ast = ts.createSourceFile(playerPath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX);
const nodes = { effects: [], closes: [], titles: [] };
(function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(ast) === 'React.useEffect' &&
        node.arguments[0]?.getText(ast).includes('updateSubtitlesOffsetMinimum')) nodes.effects.push(node.arguments[0].getText(ast));
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'closeMenus')
        nodes.closes.push(node.initializer.arguments[0].getText(ast));
    if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(ast) === 'SideDrawerButton') nodes.titles.push(node);
    ts.forEachChild(node, visit);
})(ast);
assert.equal(nodes.effects.length, 1, 'Select the actual subtitle-clearance effect exactly once');
assert.equal(nodes.closes.length, 1, 'Select the actual menu-close callback exactly once');
assert.equal(nodes.titles.length, 1, 'Select the actual title-details trigger exactly once');
const attribute = name => nodes.titles[0].attributes.properties.find(item => item.name?.getText(ast) === name)?.initializer?.expression?.getText(ast);
assert.ok(attribute('onClick'));

function effectFixture({ videoRect = { top: 100, bottom: 700, height: 600 },
    dockRect = { top: 494, bottom: 654, height: 160 }, hidden = false, observer = true,
    capability = true, refs = true, playerRect = null, menuRect = null,
    menuOpen = Boolean(menuRect), menuVisible = true, cssHeight = null, headerRect = null } = {}) {
    const offsets = [], observers = [], mutations = [], listeners = new Map(), properties = new Map(), writes = [];
    let layers = [];
    const videoElement = { getBoundingClientRect: () => videoRect };
    const dockElement = { getBoundingClientRect: () => dockRect };
    const headerElement = headerRect ? { getBoundingClientRect: () => headerRect } : null;
    const menuElement = menuRect ? { getBoundingClientRect: () => menuRect,
        getClientRects: () => menuVisible ? [menuRect] : [] } : null;
    const playerElement = { getBoundingClientRect: () => playerRect || videoRect,
        querySelector: (selector) => selector === '[data-player-header]' ? headerElement : null,
        getElementsByClassName: (name) => { assert.equal(name, 'menu-layer'); return layers; },
        get clientHeight() { return cssHeight ?? (playerRect || videoRect).height; },
        style: { setProperty(name, value) { properties.set(name, value); writes.push([name, value]); },
            removeProperty(name) { properties.delete(name); } } };
    class Observer {
        constructor(callback) { this.callback = callback; this.targets = []; this.disconnected = false; observers.push(this); }
        observe(target) { this.targets.push(target); }
        unobserve(target) { this.targets = this.targets.filter(item => item !== target); }
        disconnect() { this.disconnected = true; }
    }
    class Mutation {
        constructor(callback) { this.callback = callback; this.disconnected = false; mutations.push(this); }
        observe(target, options) { this.target = target; this.options = options; }
        disconnect() { this.disconnected = true; }
    }
    const context = {
        overlayHidden: hidden, controlsMenuOpen: menuOpen, controlsMenuRef: { current: menuElement },
        video: { state: { manifest: { props: capability ? ['subtitlesOffsetMinimum'] : [] } },
            containerRef: { current: refs ? videoElement : null }, setSubtitlesOffsetMinimum(value) { offsets.push(value); } },
        controlBarRef: { current: refs ? dockElement : null },
        playerRef: { current: refs ? playerElement : null },
        styles: { 'menu-layer': 'menu-layer' }, MutationObserver: Mutation,
        window: { addEventListener(name, fn) { listeners.set(name, fn); },
            removeEventListener(name, fn) { assert.equal(listeners.get(name), fn); listeners.delete(name); } },
        ...(observer ? { ResizeObserver: Observer } : {}),
    };
    context.setSubtitlesOffsetMinimum = context.video.setSubtitlesOffsetMinimum;
    const cleanup = vm.runInNewContext('(' + nodes.effects[0] + ')', context)();
    return { offsets, observers, mutations, listeners, cleanup, videoElement, dockElement, playerElement, menuElement, headerElement, properties, writes,
        setMenuLayers(rects) { layers = rects.map(rect => ({ rect, getBoundingClientRect() { return this.rect; }, getClientRects() { return this.rect.height > 0 ? [this.rect] : []; } })); return layers; },
        setHeaderRect(rect) { headerRect = rect; },
        setMenuRect(rect) { menuRect = rect; },
        setRects(video, dock, player = null) { videoRect = video; dockRect = dock; playerRect = player; } };
}

test('flush-bottom dock preserves the existing percentage behavior', () => {
    const f = effectFixture({ dockRect: { top: 540, bottom: 700, height: 160 } });
    assert.deepEqual(f.offsets, [27]); f.cleanup();
});
test('raised dock includes its external bottom gap', () => {
    const f = effectFixture({ dockRect: { top: 522, bottom: 682, height: 160 } });
    assert.deepEqual(f.offsets, [30]); f.cleanup();
});
test('safe-area plus bottom gap are included above a dock of unchanged height', () => {
    const f = effectFixture();
    assert.deepEqual(f.offsets, [35]); f.cleanup();
});
test('translated player coordinates use relative clearance, including fractional rectangles', () => {
    const f = effectFixture({ videoRect: { top: 500, bottom: 1100, height: 600 },
        dockRect: { top: 889.2, bottom: 1049.2, height: 160 } });
    assert.deepEqual(f.offsets, [36]); f.cleanup();
});
test('175 percent interface zoom does not double-scale a percentage from physical rectangles', () => {
    for (const scale of [1, 1.75]) {
        const f = effectFixture({ videoRect: { top: 0, bottom: 600 * scale, height: 600 * scale },
            dockRect: { top: 420 * scale, bottom: 580 * scale, height: 160 * scale } });
        assert.deepEqual(f.offsets, [30]); f.cleanup();
    }
});
test('actual ResizeObserver callback remeasures video and dock then disconnects', () => {
    const f = effectFixture();
    // The same observer measures menus even when subtitles are unsupported.
    assert.deepEqual(f.observers[0].targets, [f.videoElement, f.dockElement, f.playerElement]);
    f.setRects({ top: 100, bottom: 500, height: 400 }, { top: 334, bottom: 454, height: 120 });
    f.observers[0].callback();
    assert.deepEqual(f.offsets, [35, 42]);
    f.cleanup(); assert.equal(f.observers[0].disconnected, true);
});
test('resize fallback uses the same geometry and removes only its owned listener', () => {
    const f = effectFixture({ observer: false });
    assert.equal(f.listeners.size, 1);
    f.setRects({ top: 0, bottom: 400, height: 400 }, { top: 240, bottom: 360, height: 120 });
    f.listeners.get('resize')();
    assert.deepEqual(f.offsets, [35, 40]);
    f.cleanup(); assert.equal(f.listeners.size, 0);
});
test('hidden overlay and zero-height video reserve zero clearance', () => {
    for (const options of [{ hidden: true }, { videoRect: { top: 100, bottom: 100, height: 0 } }]) {
        const f = effectFixture(options); assert.deepEqual(f.offsets, [0]); f.cleanup();
    }
});
test('offscreen dock geometry is bounded to the video percentage', () => {
    for (const [dockRect, expected] of [[{ top: 720, bottom: 880, height: 160 }, 0], [{ top: -100, bottom: 60, height: 160 }, 100]]) {
        const f = effectFixture({ dockRect }); assert.deepEqual(f.offsets, [expected]); f.cleanup();
    }
});
test('missing refs do not create observers or dispatch subtitle changes', () => {
    const f = effectFixture({ refs: false });
    assert.deepEqual(f.offsets, []); assert.equal(f.observers.length, 0); assert.equal(f.cleanup, undefined);
});
test('missing subtitle capability still measures the menu boundary without dispatching subtitle changes', () => {
    const f = effectFixture({ capability: false });
    assert.deepEqual(f.offsets, []);
    assert.equal(f.properties.get('--player-dock-clearance'), `${206 / 600 * 100}%`);
    assert.equal(f.observers.length, 1);
    f.cleanup(); assert.equal(f.properties.has('--player-dock-clearance'), false);
});

test('the shared observer reserves the actual raised dock for menus at both interface scales', () => {
    for (const scale of [1, 1.75]) {
        const f = effectFixture({ videoRect: { top: 50 * scale, bottom: 650 * scale, height: 600 * scale },
            dockRect: { top: 458 * scale, bottom: 618 * scale, height: 160 * scale } });
        assert.equal(f.properties.get('--player-dock-clearance'), '32%');
        assert.deepEqual(f.offsets, [32]);
        assert.equal(f.observers.length, 1);
        assert.deepEqual(f.observers[0].targets, [f.videoElement, f.dockElement, f.playerElement]);
        f.cleanup();
    }
});
test('hidden playback controls release subtitles while preserving their menu placement boundary', () => {
    const f = effectFixture({ hidden: true });
    assert.deepEqual(f.offsets, [0]);
    assert.equal(f.properties.get('--player-dock-clearance'), `${206 / 600 * 100}%`);
    f.cleanup();
});
test('menu percentage belongs to its containing player, independently of the video bounds', () => {
    const f = effectFixture({ playerRect: { top: 0, bottom: 800, height: 800 } });
    assert.equal(f.properties.get('--player-dock-clearance'), '38.25%');
    assert.deepEqual(f.offsets, [35]); f.cleanup();
});
test('zero or offscreen player geometry yields finite bounded menu reservations', () => {
    for (const [playerRect, expected] of [
        [{ top: 0, bottom: 0, height: 0 }, '0%'],
        [{ top: 0, bottom: 400, height: 400 }, '0%'],
        [{ top: 500, bottom: 900, height: 400 }, '100%']
    ]) {
        const f = effectFixture({ playerRect });
        assert.equal(f.properties.get('--player-dock-clearance'), expected); f.cleanup();
    }
});
test('dock resize remeasures the CSS boundary and cleanup rejects a retained observer callback', () => {
    const f = effectFixture(), callback = f.observers[0].callback;
    f.setRects({ top: 0, bottom: 390, height: 390 }, { top: 270.53125, bottom: 381.609375, height: 111.078125 });
    callback();
    assert.ok(Math.abs(parseFloat(f.properties.get('--player-dock-clearance')) - (390 - 270.53125) / 390 * 100) < 1e-10);
    const offsets = f.offsets.slice(), writes = f.writes.length;
    f.cleanup(); assert.equal(f.observers[0].disconnected, true);
    assert.equal(f.properties.has('--player-dock-clearance'), false);
    callback(); assert.deepEqual(f.offsets, offsets); assert.equal(f.writes.length, writes);
});
test('resize fallback cleans its scoped property and rejects its retained callback', () => {
    const f = effectFixture({ observer: false }), callback = f.listeners.get('resize');
    assert.equal(f.properties.get('--player-dock-clearance'), `${206 / 600 * 100}%`);
    const offsets = f.offsets.slice(), writes = f.writes.length;
    f.cleanup(); assert.equal(f.listeners.size, 0); assert.equal(f.properties.size, 0);
    callback(); assert.deepEqual(f.offsets, offsets); assert.equal(f.writes.length, writes);
});


test('open More raises the live cue above its actual top and converts available space out of interface zoom once', () => {
    const f = effectFixture({ videoRect: { top: 0, bottom: 390, height: 390 },
        dockRect: { top: 226, bottom: 382, height: 156 },
        menuRect: { top: 108, bottom: 216, height: 108 }, cssHeight: 390 / 1.75 });
    assert.deepEqual(f.offsets, [74]);
    assert.ok(Math.abs(parseFloat(f.properties.get('--player-space-above-dock')) - 226 / 1.75) < 1e-10);
    assert.deepEqual(f.observers[0].targets, [f.videoElement, f.dockElement, f.playerElement, f.menuElement]);
    f.cleanup(); assert.equal(f.properties.size, 0);
});
test('closed or non-rendered More keeps the dock-only cue reservation', () => {
    for (const state of [{ menuOpen: false }, { menuVisible: false }]) {
        const f = effectFixture({ menuRect: { top: 300, bottom: 480, height: 180 }, ...state });
        assert.deepEqual(f.offsets, [35]); f.cleanup();
    }
});
test('More resize remeasures cue clearance and cleanup rejects the retained observer', () => {
    const f = effectFixture({ menuRect: { top: 300, bottom: 480, height: 180 } });
    const callback = f.observers[0].callback;
    assert.deepEqual(f.offsets, [68]);
    f.setMenuRect({ top: 200, bottom: 480, height: 280 }); callback();
    assert.deepEqual(f.offsets, [68, 85]);
    const writes = f.writes.length;
    f.cleanup(); callback();
    assert.deepEqual(f.offsets, [68, 85]); assert.equal(f.writes.length, writes);
    assert.equal(f.properties.size, 0); assert.equal(f.observers[0].disconnected, true);
});


test('panels mounted by Transition reserve captions, track resize and restore the dock on removal', () => {
    for (const observer of [true, false]) {
        const f = effectFixture({ observer });
        const mutation = f.mutations[0];
        assert.equal(mutation.target, f.playerElement);
        assert.equal(mutation.options.childList, true);
        assert.equal(mutation.options.subtree, undefined, 'Caption and clock text changes are not observed');
        assert.deepEqual(f.offsets, [35]);
        const [panel] = f.setMenuLayers([{ top: 300, bottom: 480, height: 180 }]);
        mutation.callback();
        assert.deepEqual(f.offsets, [35, 68]);
        if (observer) {
            assert.ok(f.observers[0].targets.includes(panel));
            panel.rect = { top: 200, bottom: 480, height: 280 };
            f.observers[0].callback();
            assert.deepEqual(f.offsets, [35, 68, 85]);
        }
        f.setMenuLayers([]);
        mutation.callback();
        assert.equal(f.offsets.at(-1), 35);
        if (observer) assert.equal(f.observers[0].targets.includes(panel), false);
        const writes = f.writes.length, offsets = f.offsets.length;
        f.cleanup(); mutation.callback();
        assert.equal(mutation.disconnected, true);
        assert.equal(f.offsets.length, offsets);
        assert.equal(f.writes.length, writes);
        assert.equal(f.properties.size, 0);
    }
});

test('the real header reserves its measured bottom in unzoomed popup coordinates', () => {
    const f = effectFixture({ videoRect: { top: 35, bottom: 598, height: 563 },
        playerRect: { top: 35, bottom: 598, height: 563 }, cssHeight: 563 / 1.75,
        headerRect: { top: 35, bottom: 238.640625, height: 203.640625 } });
    assert.ok(Math.abs(parseFloat(f.properties.get('--player-header-clearance')) - 203.640625 / 1.75) < 1e-10);
    assert.ok(f.observers[0].targets.includes(f.headerElement));
    f.cleanup(); assert.equal(f.properties.size, 0);
});
test('header wrapping remeasures its popup boundary and cleanup rejects late observations', () => {
    const f = effectFixture({ headerRect: { top: 100, bottom: 260, height: 160 } });
    const callback = f.observers[0].callback;
    assert.equal(f.properties.get('--player-header-clearance'), '160px');
    f.setHeaderRect({ top: 100, bottom: 220, height: 120 }); callback();
    assert.equal(f.properties.get('--player-header-clearance'), '120px');
    const writes = f.writes.length;
    f.cleanup(); callback();
    assert.equal(f.properties.size, 0); assert.equal(f.writes.length, writes);
});

const binarySource = fs.readFileSync(path.join(frontendRoot, 'src/common/useBinaryState.js'), 'utf8');
function actualBinaryState(initial) {
    const queued = [], module = { exports: {} };
    const React = { useState: () => [initial, value => queued.push(value)], useCallback: fn => fn };
    vm.runInNewContext(binarySource, { module, require: name => { assert.equal(name, 'react'); return React; } });
    const hook = module.exports(initial);
    return { hook, queued, flush: () => queued.reduce((_previous, next) => next, initial) };
}
test('actual Title details handler closes other panels then opens the drawer using real binary-state semantics', () => {
    const trace = [], states = {}, context = {};
    const closerNames = ['closeControlsMenu', 'closeSkipSegmentsMenu', 'closeOptionsMenu', 'closeSubtitlesMenu',
        'closeAudioMenu', 'closeSpeedMenu', 'closeStatisticsMenu', 'closeCastDevicesMenu', 'closeSideDrawer'];
    for (const name of closerNames) {
        const state = actualBinaryState(name !== 'closeSideDrawer'); states[name] = state;
        context[name] = () => { trace.push(name); state.hook[2](); };
    }
    let guide = true;
    context.setNotesOpen = value => { assert.equal(value, false); };
    context.setStreamGuideOpen = value => { trace.push('setStreamGuideOpen'); guide = value; };
    context.toggleSideDrawer = () => { trace.push('toggleSideDrawer'); states.closeSideDrawer.hook[3](); };
    context.closeMenus = vm.runInNewContext('(' + nodes.closes[0] + ')', context);
    vm.runInNewContext('(' + attribute('onClick') + ')', context)();
    for (const name of closerNames.filter(name => name !== 'closeSideDrawer')) assert.equal(states[name].flush(), false, name);
    assert.equal(guide, false);
    assert.deepEqual(states.closeSideDrawer.queued, [false, true], 'Actual closed-render toggle wins after close in the same event');
    assert.equal(states.closeSideDrawer.flush(), true);
    assert.equal(trace.at(-1), 'toggleSideDrawer');
    assert.equal(trace.filter(name => name === 'toggleSideDrawer').length, 1);
    // No video, core, progress, source or account callback exists in this scope.
});
test('native Title details trigger is excluded while the drawer is already active', () => {
    assert.equal(attribute('hidden'), 'sideDrawerOpen');
    assert.equal(vm.runInNewContext(attribute('hidden'), { sideDrawerOpen: true }), true);
    assert.equal(vm.runInNewContext(attribute('hidden'), { sideDrawerOpen: false }), false);
});
