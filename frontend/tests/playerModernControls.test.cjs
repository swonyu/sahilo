// Sahlio player controls regression tests. GPL-2.0; see ../LICENSE.md.
// Execute the actual components and actual ControlButton, with controlled React hooks.
// DOM geometry, native focus and scrolling are covered by compiled acceptance separately.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const React = require('react');
const ts = require('typescript');

const sourceRoot = process.env.PLAYER_MODERN_TEST_SOURCE_ROOT
    ? path.resolve(process.env.PLAYER_MODERN_TEST_SOURCE_ROOT) : path.resolve(__dirname, '../src');
const noOperation = () => {};

function fixture({ localOpen = true, triggerVisible = true, documentFocused = true, isMobile = false } = {}) {
    const calls = [];
    const effects = [];
    const listeners = new Map();
    const body = {};
    const document = { body, activeElement: body, hasFocus: () => documentFocused };
    const focusOptions = [];
    const inlineButton = {
        isConnected: true, disabled: false, visibility: 'visible',
        getClientRects: () => [{}],
        focus: (options) => {
            calls.push('focus inline'); focusOptions.push(options); document.activeElement = inlineButton;
        }
    };
    const triggerChild = {};
    const trigger = {
        isConnected: true,
        getClientRects: () => triggerVisible ? [{}] : [],
        contains: (node) => node === trigger || node === triggerChild,
        focus: () => { calls.push('focus more'); document.activeElement = trigger; },
        parentElement: { querySelectorAll: () => [trigger, inlineButton].filter((node) => !node.disabled) }
    };
    const triggerRef = { current: trigger };
    const hooks = {
        ...React,
        useCallback: (callback) => callback,
        useRef: () => triggerRef,
        useState: (value) => [value, noOperation],
        useLayoutEffect: (effect) => effects.push(effect)
    };
    const dependencies = {
        react: hooks,
        'prop-types': require('prop-types'),
        classnames: require('classnames'),
        i18next: { t: (key, options) => options?.defaultValue ?? key },
        '@stremio/stremio-icons/react': { __esModule: true, default: () => null },
        'stremio/common': {
            useBinaryState: () => [
                localOpen, noOperation,
                () => calls.push('close more'),
                () => calls.push('toggle more')
            ],
            usePlatform: () => ({ isMobile })
        },
        'stremio/common/workspaceUiCopy': require('../src/common/workspaceUiCopy')
    };
    const cache = new Map();
    function load(relative) {
        if (cache.has(relative)) return cache.get(relative);
        const file = path.join(sourceRoot, relative);
        const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
            fileName: relative.endsWith('.tsx') ? relative : 'component.tsx',
            compilerOptions: {
                module: ts.ModuleKind.CommonJS,
                target: ts.ScriptTarget.ES2022,
                jsx: ts.JsxEmit.React,
                esModuleInterop: true
            }
        }).outputText;
        const module = { exports: {} };
        vm.runInNewContext(output, {
            module, exports: module.exports, document,
            window: {
                getComputedStyle: (node) => ({ visibility: node.visibility || 'visible' }),
                addEventListener: (name, listener) => listeners.set(name, listener),
                removeEventListener: (name, listener) => {
                    if (listeners.get(name) === listener) listeners.delete(name);
                }
            },
            require(name) {
                if (name === './styles' || name.endsWith('.less')) {
                    return new Proxy({}, { get: (_, key) => key });
                }
                if (name === './SeekBar' || name === './VolumeSlider') return () => null;
                if (name.startsWith('.')) {
                    return load(path.normalize(path.join(path.dirname(relative), name + '.js')));
                }
                if (name in dependencies) return dependencies[name];
                return require(name);
            }
        }, { filename: file });
        cache.set(relative, module.exports);
        return module.exports;
    }
    function bar(props = {}) {
        return load('routes/Player/ControlBar/ControlBar.js').render(props, null);
    }
    return {
        load, bar, calls, effects, listeners, document, trigger, triggerRef, triggerChild, inlineButton, focusOptions,
        setTriggerVisible: (value) => { triggerVisible = value; },
        setDocumentFocused: (value) => { documentFocused = value; },
        emit: (name, event = {}) => listeners.get(name)?.(event)
    };
}

function descendants(node) {
    return node && typeof node === 'object'
        ? [node, ...React.Children.toArray(node.props?.children).flatMap(descendants)] : [];
}
function findClass(tree, token) {
    return descendants(tree).find((node) => String(node.props?.className).split(' ').includes(token));
}
function event(key) {
    return {
        key, nativeEvent: {}, stopped: false, prevented: false,
        stopPropagation() { this.stopped = true; },
        preventDefault() { this.prevented = true; }
    };
}
function nativeButton(tree) {
    return tree.type?.render ? tree.type.render(tree.props, tree.ref) : tree;
}

test('Title details is a named native button, isolates activation, and forwards hidden/ref state', () => {
    const f = fixture();
    const Widget = f.load('routes/Player/SideDrawerButton/SideDrawerButton.tsx').default;
    const ref = { current: null };
    let opened = 0;
    const props = { className: 'owned', onClick: () => opened++ };
    const render = (extra) => {
        const tree = Widget.render ? Widget.render({ ...props, ...extra }, ref) : Widget({ ...props, ...extra });
        return nativeButton(tree);
    };
    const button = render({});
    assert.equal(button.type, 'button');
    assert.equal(button.props.type, 'button');
    assert.equal(button.props['aria-label'], 'Title details');
    assert.equal(button.ref, ref);
    assert.equal(button.props.hidden, false);
    assert.equal(button.props.tabIndex, 0);
    assert.equal(button.props['aria-expanded'], false);
    for (const key of [' ', 'Spacebar', 'Enter']) {
        for (const handler of ['onKeyDown', 'onKeyUp']) {
            const activation = event(key);
            button.props[handler](activation);
            assert.equal(activation.stopped, true);
            assert.equal(activation.prevented, false, 'The native button retains its activation default');
        }
    }
    const otherKey = event('ArrowRight');
    button.props.onKeyDown(otherKey);
    assert.equal(otherKey.stopped, false);
    const pointer = event();
    button.props.onMouseDown(pointer);
    assert.equal(pointer.stopped, true);
    button.props.onClick();
    assert.equal(opened, 1);
    const hidden = render({ hidden: true });
    assert.equal(hidden.props.hidden, true);
    assert.equal(hidden.props.tabIndex, -1);
    assert.equal(hidden.props['aria-expanded'], true);
    assert.equal(hidden.ref, ref);
});

test('Audio and Subtitles are separate essentials and close the same More owner before opening', () => {
    for (const controlled of [false, true]) {
        const f = fixture();
        const tree = f.bar({
            paused: false, audioTracks: [{ id: 'owned' }], subtitlesTracks: [],
            canImportLocalSubtitles: true,
            ...(controlled ? {
                controlsMenuOpen: true,
                onCloseControlsMenu: () => f.calls.push('close owned more')
            } : {}),
            onToggleAudioMenu: () => f.calls.push('audio'),
            onToggleSubtitlesMenu: () => f.calls.push('subtitles')
        });
        const essentials = findClass(tree, 'essential-controls');
        assert.ok(essentials);
        assert.equal(essentials.props.role, 'group');
        assert.equal(essentials.props['aria-label'], 'Audio and subtitles');
        const audio = descendants(essentials).find((node) => node.props?.label === 'AUDIO_TRACKS');
        const subtitles = descendants(essentials).find((node) => node.props?.label === 'Subtitles');
        assert.equal(audio.props.disabled, false);
        assert.equal(subtitles.props.disabled, false);
        audio.props.onClick();
        subtitles.props.onClick();
        const close = controlled ? 'close owned more' : 'close more';
        assert.deepEqual(f.calls, [close, 'audio', close, 'subtitles']);
        const secondary = findClass(tree, 'control-bar-buttons-menu-container');
        assert.ok(!descendants(secondary).some((node) => ['AUDIO_TRACKS', 'Subtitles'].includes(node.props?.label)));
    }
    const f = fixture();
    for (const tracks of [undefined, []]) {
        const essentials = findClass(f.bar({
            audioTracks: tracks, subtitlesTracks: tracks, canImportLocalSubtitles: false
        }), 'essential-controls');
        const controls = descendants(essentials).filter((node) => ['AUDIO_TRACKS', 'Subtitles'].includes(node.props?.label));
        assert.equal(controls.length, 2);
        assert.ok(controls.every((node) => node.props.disabled === true));
    }
});

test('an owned browser source with no selectable tracks exposes audio help through the existing control', () => {
    for (const audioTracks of [undefined, null, []]) {
        const f = fixture();
        const tree = f.bar({ audioTracks, canShowSoundHelp: true, stream: {},
            onToggleAudioMenu: () => f.calls.push('audio help') });
        const essentials = findClass(tree, 'essential-controls');
        const button = descendants(essentials).find((node) => node.props?.label === 'No sound?');
        assert.ok(button);
        assert.equal(button.props.disabled, false);
        button.props.onClick();
        assert.deepEqual(f.calls, ['close more', 'audio help']);
        assert.equal(descendants(tree).filter((node) => node.props?.label === 'No sound?').length, 1);
    }
    const f = fixture();
    const unloaded = findClass(f.bar({ audioTracks: [], canShowSoundHelp: true, stream: null }), 'essential-controls');
    assert.equal(descendants(unloaded).find((node) => node.props?.label === 'AUDIO_TRACKS').props.disabled, true);
    const tracks = findClass(f.bar({ audioTracks: [{ id: 'en' }], canShowSoundHelp: true, stream: {} }), 'essential-controls');
    assert.equal(descendants(tracks).find((node) => node.props?.label === 'AUDIO_TRACKS').props.disabled, false);
    assert.ok(!descendants(tracks).some((node) => node.props?.label === 'No sound?'));
});

test('compact Sound routes the existing volume and boost owner without closing More', () => {
    for (const phase of ['idle', 'checking', 'ready', 'unavailable']) {
        const f = fixture();
        const changed = [];
        const enable = () => changed.push('enable');
        const reset = () => changed.push('reset');
        const onVolumeChangeRequested = (value) => changed.push(value);
        const tree = f.bar({ volume: phase === 'ready' ? 200 : 75, muted: false,
            audioBoost: { phase, enable, reset }, onVolumeChangeRequested });
        const sound = findClass(tree, 'sound-group');
        assert.equal(sound.props.role, 'group');
        const slider = findClass(sound, 'sound-volume-slider');
        assert.equal(slider.props.volume, phase === 'ready' ? 200 : 75);
        assert.equal(slider.props.muted, false);
        assert.equal(slider.props.browserBoost, phase === 'ready');
        slider.props.onVolumeChangeRequested(phase === 'ready' ? 200 : 50);
        const boost = findClass(sound, 'audio-boost-button');
        assert.equal(boost.props.disabled, phase === 'checking');
        assert.equal(boost.props['aria-pressed'], phase === 'ready');
        if (phase !== 'checking') boost.props.onClick();
        const click = event();
        sound.props.onClick(click);
        assert.equal(click.stopped, true);
        assert.equal(click.prevented, false);
        assert.deepEqual(f.calls, [], 'Sound interaction must leave the More owner open');
        assert.deepEqual(changed, phase === 'checking' ? [50] : [phase === 'ready' ? 200 : 50, phase === 'ready' ? 'reset' : 'enable']);
        assert.equal(findClass(sound, 'sound-volume-percent').props.children, phase === 'ready' ? '200%' : '75%');
        assert.equal(Boolean(findClass(sound, 'audio-boost-status')), phase === 'unavailable');
        const escape = event('Escape');
        findClass(tree, 'control-bar-buttons-container').props.onKeyDown(escape);
        assert.deepEqual(f.calls, ['close more', 'focus more']);
        assert.equal(escape.prevented, true);
    }
    const f = fixture();
    const muted = findClass(f.bar({ volume: 75, muted: true }), 'sound-group');
    assert.equal(findClass(muted, 'sound-volume-percent').props.children, '0%');
    assert.equal(findClass(muted, 'sound-volume-slider').props.muted, true);
    assert.equal(findClass(muted, 'audio-boost-button'), undefined);
    assert.equal(findClass(fixture({ isMobile: true }).bar({ volume: 100 }), 'sound-group'), undefined,
        'Mobile continues to use the supported platform sound path');
});

test('More Escape restores its trigger, wheel stays local, and controlled state owns close/resize', () => {
    const f = fixture();
    const tree = f.bar();
    const row = findClass(tree, 'control-bar-buttons-container');
    const escape = event('Escape');
    row.props.onKeyDown(escape);
    assert.equal(escape.stopped, true);
    assert.equal(escape.prevented, true);
    assert.deepEqual(f.calls, ['close more', 'focus more']);
    const panel = findClass(tree, 'control-bar-buttons-menu-container');
    const wheel = event();
    panel.props.onWheel(wheel);
    assert.equal(wheel.stopped, true);
    assert.equal(wheel.prevented, false, 'Scrolling inside More retains the native scroll default');
    const down = event();
    panel.props.onMouseDown(down);
    assert.equal(down.nativeEvent.controlsMenuClosePrevented, true);

    const owned = fixture({ localOpen: false });
    const controlledTree = owned.bar({
        controlsMenuOpen: true,
        onCloseControlsMenu: () => owned.calls.push('owned close'),
        onToggleControlsMenu: () => owned.calls.push('owned toggle')
    });
    assert.equal(controlledTree.props['data-controls-menu-open'], true);
    const trigger = findClass(controlledTree, 'control-bar-buttons-menu-button');
    assert.equal(trigger.props['aria-expanded'], true);
    trigger.props.onClick();
    findClass(controlledTree, 'control-bar-buttons-container').props.onKeyDown(event('Escape'));
    assert.deepEqual(owned.calls, ['owned toggle', 'owned close', 'focus more']);
    const closedTree = owned.bar({ controlsMenuOpen: false });
    const closedEscape = event('Escape');
    findClass(closedTree, 'control-bar-buttons-container').props.onKeyDown(closedEscape);
    assert.equal(closedEscape.stopped, false);
    assert.equal(closedEscape.prevented, false);

    const inline = fixture({ triggerVisible: false });
    inline.document.activeElement = inline.trigger;
    const inlineTree = inline.bar({
        controlsMenuOpen: true, onCloseControlsMenu: () => inline.calls.push('owned close')
    });
    assert.equal(inline.effects.length, 1);
    const cleanup = inline.effects[0]();
    assert.deepEqual(inline.calls, ['owned close', 'focus inline']);
    assert.equal(typeof inline.listeners.get('resize'), 'function');
    const inlineEscape = event('Escape');
    findClass(inlineTree, 'control-bar-buttons-container').props.onKeyDown(inlineEscape);
    assert.equal(inlineEscape.stopped, false, 'Inline controls do not consume the player Escape');
    cleanup();
    assert.equal(inline.listeners.size, 0);
});

test('Sources and Intro remain single actions and retain their existing eligibility', () => {
    const f = fixture();
    let sources = 0;
    let intro = 0;
    const all = descendants(f.bar({
        onShowSources: () => sources++,
        onOpenSkipSegments: () => intro++
    }));
    const source = all.filter((node) => node.props?.label === 'Show sources');
    const segment = all.filter((node) => node.props?.label === 'Intro & outro');
    assert.equal(source.length, 1);
    assert.equal(segment.length, 1);
    source[0].props.onClick();
    segment[0].props.onClick();
    assert.equal(sources, 1);
    assert.equal(intro, 1);
    assert.ok(!descendants(f.bar()).some((node) => ['Show sources', 'Intro & outro'].includes(node.props?.label)));
});


function rawDescendants(node) {
    if (Array.isArray(node)) return node.flatMap(rawDescendants);
    return node && typeof node === 'object' ? [node, ...rawDescendants(node.props?.children)] : [];
}

function playerTitleDetails(f, { state = 'Ready', hidden = false, ref = { current: null } } = {}) {
    const file = path.join(sourceRoot, 'routes/Player/Player.js');
    const source = fs.readFileSync(file, 'utf8');
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX);
    const bars = [], titles = [];
    (function visit(node) {
        if (ts.isJsxSelfClosingElement(node)) {
            if (node.tagName.getText(ast) === 'ControlBar') bars.push(node);
            if (node.tagName.getText(ast) === 'SideDrawerButton') titles.push(node);
        }
        ts.forEachChild(node, visit);
    })(ast);
    assert.equal(bars.length, 1, 'The actual Player has one persistent ControlBar');
    assert.equal(titles.length, 1, 'The actual Player retains one Title details trigger');
    const slot = bars[0].attributes.properties.find(item => item.name?.getText(ast) === 'titleDetails');
    assert.ok(slot?.initializer?.expression, 'Title details belongs to the persistent dock');
    assert.ok(titles[0].pos >= slot.pos && titles[0].end <= slot.end,
        'The existing trigger is created in this slot, with no floating duplicate');
    const output = ts.transpileModule('module.exports = (' + slot.initializer.expression.getText(ast) + ');', {
        fileName: 'owned-title-slot.tsx', compilerOptions: {
            module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React
        }
    }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(output, {
        module, React, player: { metaItem: state === null ? null : { type: state } },
        sideDrawerOpen: hidden, sideDrawerButtonRef: ref,
        SideDrawerButton: f.load('routes/Player/SideDrawerButton/SideDrawerButton.tsx').default,
        closeMenus: () => f.calls.push('close all panels'),
        toggleSideDrawer: () => f.calls.push('toggle details')
    });
    return module.exports;
}

test('the actual Player-owned Title details node occupies one persistent essential slot outside More', () => {
    for (const open of [false, true]) {
        const f = fixture(), slot = playerTitleDetails(f);
        const tree = f.bar({ titleDetails: slot, controlsMenuOpen: open });
        const essentials = findClass(tree, 'essential-controls');
        const secondary = findClass(tree, 'control-bar-buttons-menu-container');
        assert.equal(rawDescendants(essentials).filter(node => node === slot).length, 1);
        assert.equal(rawDescendants(tree).filter(node => node === slot).length, 1);
        assert.equal(rawDescendants(secondary).includes(slot), false);
        assert.equal(essentials.props['aria-label'], 'Audio, subtitles and title details');
        assert.equal(Object.hasOwn(tree.props, 'titleDetails'), false, 'ReactNode is consumed, never spread onto the DOM');
        assert.equal(slot.props.className, undefined, 'No absolute/fixed Player layer class remains on the dock control');
        slot.props.onClick();
        assert.deepEqual(f.calls, ['close all panels', 'toggle details']);
    }
});

test('dock relocation retains the same native button ref, hidden state and activation isolation through drawer toggles', () => {
    const f = fixture(), ref = { current: null };
    for (const hidden of [false, true, false]) {
        const slot = playerTitleDetails(f, { hidden, ref });
        const tree = f.bar({ titleDetails: slot, controlsMenuOpen: false });
        const passed = rawDescendants(findClass(tree, 'essential-controls')).find(node => node === slot);
        assert.ok(passed);
        const button = nativeButton(passed.type.render(passed.props, passed.ref));
        assert.equal(button.type, 'button');
        assert.equal(button.props['aria-label'], 'Title details');
        assert.equal(button.ref, ref);
        assert.equal(button.props.hidden, hidden);
        assert.equal(button.props.tabIndex, hidden ? -1 : 0);
        assert.equal(button.props['aria-expanded'], hidden);
        const pointer = event(); button.props.onMouseDown(pointer); assert.equal(pointer.stopped, true);
        for (const key of ['Enter', ' ']) {
            for (const handler of ['onKeyDown', 'onKeyUp']) {
                const input = event(key); button.props[handler](input);
                assert.equal(input.stopped, true); assert.equal(input.prevented, false);
            }
        }
    }
});

test('Title details keeps the actual Ready metadata gate and does not add empty controls for unavailable metadata', () => {
    const f = fixture();
    for (const state of [null, 'Loading', 'Err']) {
        const slot = playerTitleDetails(f, { state });
        assert.equal(slot, null);
        const tree = f.bar({ titleDetails: slot });
        assert.equal(rawDescendants(tree).filter(node => node.props?.label === 'Title details').length, 0);
        assert.equal(findClass(tree, 'essential-controls').props['aria-label'], 'Audio and subtitles');
        assert.equal(Object.hasOwn(tree.props, 'titleDetails'), false);
    }
    assert.deepEqual(f.calls, []);
});


// Reproduce the recorded native ordering: CSS hides More and the browser moves
// activeElement to BODY before resize closes the menu. These execute the actual
// ControlBar layout effect; compiled acceptance owns browser event/geometry proof.
function openMoreForResize(f, props = {}) {
    f.document.activeElement = f.trigger;
    f.bar(props);
    const cleanup = f.effects.at(-1)();
    assert.equal(typeof f.listeners.get('resize'), 'function');
    return cleanup;
}
function hideMoreToBody(f) {
    f.setTriggerVisible(false);
    f.document.activeElement = f.document.body;
}
function assertInlineHandoff(f, close = 'close more') {
    assert.deepEqual(f.calls, [close, 'focus inline']);
    assert.equal(f.document.activeElement, f.inlineButton);
    assert.equal(f.focusOptions.length, 1);
    assert.equal(f.focusOptions[0].preventScroll, true);
}

test('resize retains More focus ownership when CSS has already moved activeElement to BODY', () => {
    for (const controlled of [false, true]) {
        const f = fixture({ localOpen: !controlled });
        const cleanup = openMoreForResize(f, controlled ? {
            controlsMenuOpen: true, onCloseControlsMenu: () => f.calls.push('owned close')
        } : {});
        hideMoreToBody(f);
        f.emit('resize');
        assertInlineHandoff(f, controlled ? 'owned close' : 'close more');
        cleanup();
    }
});

test('a hidden-trigger blur with no new target preserves the pending resize handoff', () => {
    for (const useBodyTarget of [false, true]) {
        const f = fixture(), cleanup = openMoreForResize(f);
        hideMoreToBody(f);
        f.emit('focusout', { target: f.trigger, relatedTarget: useBodyTarget ? f.document.body : null });
        f.emit('focusin', { target: f.document.body });
        f.emit('resize');
        assertInlineHandoff(f);
        cleanup();
    }
});

test('resize closes More without stealing deliberate focus from another control', () => {
    for (const backToBody of [false, true]) {
        const f = fixture(), cleanup = openMoreForResize(f), outside = {};
        f.document.activeElement = outside;
        f.emit('focusout', { target: f.trigger, relatedTarget: outside });
        f.emit('focusin', { target: outside });
        f.setTriggerVisible(false);
        if (backToBody) f.document.activeElement = f.document.body;
        f.emit('resize');
        assert.deepEqual(f.calls, ['close more']);
        assert.equal(f.document.activeElement, backToBody ? f.document.body : outside);
        cleanup();
    }
});

test('a current outside focus prevents handoff even without a prior focus event', () => {
    const f = fixture(), cleanup = openMoreForResize(f), outside = {};
    f.setTriggerVisible(false); f.document.activeElement = outside;
    f.emit('resize');
    assert.deepEqual(f.calls, ['close more']);
    assert.equal(f.document.activeElement, outside);
    cleanup();
});

test('deliberate blur to BODY while More is still visible revokes resize ownership', () => {
    const f = fixture(), cleanup = openMoreForResize(f);
    f.document.activeElement = f.document.body;
    f.emit('focusout', { target: f.trigger, relatedTarget: null });
    f.setTriggerVisible(false); f.emit('resize');
    assert.deepEqual(f.calls, ['close more']);
    assert.equal(f.document.activeElement, f.document.body);
    cleanup();
});

test('window blur revokes ownership even if document focus returns before resize', () => {
    for (const regainedFocus of [false, true]) {
        const f = fixture(), cleanup = openMoreForResize(f);
        f.setDocumentFocused(false); f.emit('blur');
        hideMoreToBody(f);
        f.setDocumentFocused(regainedFocus); f.emit('resize');
        assert.deepEqual(f.calls, ['close more']);
        assert.equal(f.document.activeElement, f.document.body);
        cleanup();
    }
});

test('document focus is required at handoff even when a window blur event was not observed', () => {
    const f = fixture(), cleanup = openMoreForResize(f);
    hideMoreToBody(f); f.setDocumentFocused(false); f.emit('resize');
    assert.deepEqual(f.calls, ['close more']);
    assert.equal(f.document.activeElement, f.document.body);
    cleanup();
});

test('pointer interaction outside More revokes ownership while its own icon preserves it', () => {
    for (const outside of [false, true]) {
        const f = fixture(), cleanup = openMoreForResize(f);
        f.emit('pointerdown', { target: outside ? f.document.body : f.triggerChild });
        hideMoreToBody(f); f.emit('resize');
        if (outside) {
            assert.deepEqual(f.calls, ['close more']);
            assert.equal(f.document.activeElement, f.document.body);
        } else assertInlineHandoff(f);
        cleanup();
    }
});

test('native focus returning to More renews the current open effect ownership', () => {
    const f = fixture(), cleanup = openMoreForResize(f), outside = {};
    f.document.activeElement = outside; f.emit('focusin', { target: outside });
    f.document.activeElement = f.trigger; f.emit('focusin', { target: f.trigger });
    hideMoreToBody(f); f.emit('resize');
    assertInlineHandoff(f);
    cleanup();
});

test('reopening by Enter seeds More ownership without requiring another focus event', () => {
    const f = fixture(), firstCleanup = openMoreForResize(f);
    firstCleanup();
    assert.equal(f.listeners.size, 0);
    assert.equal(f.document.activeElement, f.trigger);
    f.bar();
    const secondCleanup = f.effects.at(-1)();
    hideMoreToBody(f); f.emit('resize');
    assertInlineHandoff(f);
    secondCleanup();
    assert.equal(f.listeners.size, 0);
});

test('a hidden trigger without native focus ownership closes without moving BODY focus', () => {
    const f = fixture();
    f.bar();
    const cleanup = f.effects.at(-1)();
    hideMoreToBody(f); f.emit('resize');
    assert.deepEqual(f.calls, ['close more']);
    assert.equal(f.document.activeElement, f.document.body);
    cleanup();
});

test('resize ignores a missing, replaced or disconnected trigger owned by an older effect', () => {
    for (const invalidation of ['missing', 'replacement', 'disconnected']) {
        const f = fixture(), cleanup = openMoreForResize(f);
        hideMoreToBody(f);
        if (invalidation === 'missing') f.triggerRef.current = null;
        if (invalidation === 'replacement') f.triggerRef.current = { getClientRects: () => [] };
        if (invalidation === 'disconnected') f.trigger.isConnected = false;
        f.emit('resize');
        assert.deepEqual(f.calls, [], invalidation);
        assert.equal(f.document.activeElement, f.document.body);
        cleanup();
    }
});

test('handoff skips disconnected, disabled, non-rendered and visibility-hidden fallback controls', () => {
    for (const unavailable of ['disconnected', 'disabled', 'non-rendered', 'hidden']) {
        const f = fixture(), cleanup = openMoreForResize(f);
        if (unavailable === 'disconnected') f.inlineButton.isConnected = false;
        if (unavailable === 'disabled') f.inlineButton.disabled = true;
        if (unavailable === 'non-rendered') f.inlineButton.getClientRects = () => [];
        if (unavailable === 'hidden') f.inlineButton.visibility = 'hidden';
        hideMoreToBody(f); f.emit('resize');
        assert.deepEqual(f.calls, ['close more'], unavailable);
        assert.equal(f.document.activeElement, f.document.body);
        cleanup();
    }
});

test('resize consumes focus ownership once and cleanup makes retained callbacks inert', () => {
    const f = fixture(), cleanup = openMoreForResize(f), resize = f.listeners.get('resize');
    hideMoreToBody(f); resize();
    assertInlineHandoff(f);
    f.document.activeElement = f.document.body; resize();
    assert.equal(f.calls.filter((call) => call === 'focus inline').length, 1);
    assert.equal(f.document.activeElement, f.document.body);
    cleanup();
    assert.equal(f.listeners.size, 0);
    const callsBeforeStale = [...f.calls];
    f.document.activeElement = f.trigger; resize();
    assert.deepEqual(f.calls, callsBeforeStale);
});

test('a visible More resize and a closed menu neither close nor transfer focus', () => {
    const f = fixture(), cleanup = openMoreForResize(f);
    f.emit('resize');
    assert.deepEqual(f.calls, []);
    assert.equal(f.document.activeElement, f.trigger);
    cleanup();
    f.bar({ controlsMenuOpen: false });
    assert.equal(f.effects.at(-1)(), undefined);
    assert.equal(f.listeners.size, 0);
    assert.deepEqual(f.calls, []);
});


test('More exposes its own measured panel ref without forwarding the ref prop to the dock DOM', () => {
    const f = fixture(), controlsMenuRef = { current: null };
    const tree = f.bar({ controlsMenuOpen: true, controlsMenuRef });
    const menu = findClass(tree, 'control-bar-buttons-menu-container');
    assert.equal(menu.ref, controlsMenuRef);
    assert.equal(tree.props.controlsMenuRef, undefined);
    assert.equal(descendants(tree).filter((node) => node.ref === controlsMenuRef).length, 1);
});
