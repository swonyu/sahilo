// Sahlio local primary-menu activation regression, 2026. GPL-2.0; see frontend/LICENSE.md.
// Actual source callbacks/components with controlled React state. No browser, media or services.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const frontendRoot = process.env.PLAYER_PRIMARY_MENU_PACKAGE
    ? path.dirname(process.env.PLAYER_PRIMARY_MENU_PACKAGE) : path.join(__dirname, '..');
const req = createRequire(path.join(frontendRoot, 'package.json'));
const ts = req('typescript'), React = req('react');
const source = {
    player: fs.readFileSync(process.env.PLAYER_PRIMARY_MENU_SOURCE || path.join(frontendRoot, 'src/routes/Player/Player.js'), 'utf8'),
    bar: fs.readFileSync(path.join(frontendRoot, 'src/routes/Player/ControlBar/ControlBar.js'), 'utf8'),
    button: fs.readFileSync(path.join(frontendRoot, 'src/routes/Player/ControlBar/ControlButton.js'), 'utf8'),
    binary: fs.readFileSync(path.join(frontendRoot, 'src/common/useBinaryState.js'), 'utf8'),
    subtitles: fs.readFileSync(path.join(frontendRoot, 'src/routes/Player/useSubtitles.ts'), 'utf8'),
};
const ast = ts.createSourceFile('Player.jsx', source.player, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX);
function findAll(tree, predicate) {
    const found = [];
    (function visit(node) { if (predicate(node)) found.push(node); ts.forEachChild(node, visit); })(tree);
    return found;
}
const bars = findAll(ast, node => ts.isJsxSelfClosingElement(node) && node.tagName.getText(ast) === 'ControlBar');
assert.equal(bars.length, 1);
function attribute(name) {
    const node = bars[0].attributes.properties.find(item => item.name?.getText(ast) === name)?.initializer?.expression;
    assert.ok(node, 'Require the actual primary-control prop ' + name);
    return node.getText(ast);
}
function actualCallback(name) {
    const rows = findAll(ast, node => ts.isVariableDeclaration(node) && node.name.getText(ast) === name);
    assert.equal(rows.length, 1);
    return rows[0].initializer.arguments[0].getText(ast);
}
const mouseDownSource = actualCallback('onContainerMouseDown'), closeMenusSource = actualCallback('closeMenus');
const primary = ['audio', 'subtitles', 'controls'];
const titles = { audio: 'AUDIO_TRACKS', subtitles: 'Subtitles', controls: 'More playback controls' };
const menuNames = [...primary, 'options', 'speed', 'statistics', 'castDevices', 'sideDrawer', 'skipSegments'];
function fixture(initialOpen = []) {
    const state = Object.fromEntries([...menuNames, 'streamGuide', 'notes'].map(name => [name, initialOpen.includes(name)]));
    const queued = [];
    function binary(name) {
        const module = { exports: {} };
        const hooks = {
            useState: () => [state[name], value => queued.push([name, value])],
            useCallback: fn => fn,
        };
        vm.runInNewContext(source.binary, { module, require: name => {
            assert.equal(name, 'react'); return hooks;
        } });
        return module.exports(state[name]);
    }
    function flush() { for (const [name, value] of queued.splice(0)) state[name] = value; }
    function context() {
        const result = {};
        for (const name of menuNames) {
            const [open, , close, toggle] = binary(name);
            const title = name[0].toUpperCase() + name.slice(1);
            const suffix = name === 'sideDrawer' ? '' : 'Menu';
            result[name + (name === 'sideDrawer' ? 'Open' : 'MenuOpen')] = open;
            result['close' + title + suffix] = close;
            result['toggle' + title + suffix] = toggle;
        }
        result.setNotesOpen = value => queued.push(['notes', value]);
        result.setStreamGuideOpen = value => queued.push(['streamGuide', value]);
        result.closeMenus = vm.runInNewContext('(' + closeMenusSource + ')', result);
        result.video = { state: { audioTracks: [{ id: 'owned' }] } };
        result.canShowSoundHelp = false;
        result.onAudioMenuRequested = vm.runInNewContext('(' + actualCallback('onAudioMenuRequested') + ')', result);
        return result;
    }
    function render() {
        const ctx = context();
        const hooks = {
            ...React, useCallback: fn => fn, useMemo: fn => fn(), useState: value => [value, () => {}],
            useRef: value => ({ current: value }), useLayoutEffect() {}, useEffect() {},
        };
        const dependencies = {
            react: hooks, 'prop-types': req('prop-types'), classnames: req('classnames'),
            i18next: { t: (key, options) => options?.defaultValue ?? key },
            '@stremio/stremio-icons/react': { __esModule: true, default: () => null },
            'stremio/common': { useBinaryState: () => [false, () => {}, () => {}, () => {}], usePlatform: () => ({ isMobile: false }) },
            'stremio/common/workspaceUiCopy': req(path.join(frontendRoot, 'src/common/workspaceUiCopy.js')),
        };
        function load(key) {
            const module = { exports: {} };
            const compiled = ts.transpileModule(source[key], {
                fileName: 'component.tsx',
                compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
                    jsx: ts.JsxEmit.React, esModuleInterop: true },
            }).outputText;
            vm.runInNewContext(compiled, { module, exports: module.exports, require(name) {
                if (name === './styles') return new Proxy({}, { get: (_target, key) => key });
                if (name === './ControlButton') return load('button');
                if (name === './SeekBar' || name === './VolumeSlider') return () => null;
                return dependencies[name] ?? req(name);
            } });
            return module.exports;
        }
        const props = { paused: true, muted: false, playbackSpeed: 1, audioTracks: [{ id: 'owned' }],
            subtitlesTracks: [{ id: 'owned' }], canImportLocalSubtitles: true };
        for (const name of ['controlsMenuOpen', 'onToggleControlsMenu', 'onCloseControlsMenu',
            'onToggleAudioMenu', 'onToggleSubtitlesMenu']) {
            props[name] = vm.runInNewContext('(' + attribute(name) + ')', ctx);
        }
        const tree = load('bar').render(props, null);
        function descendants(node) {
            return node && typeof node === 'object'
                ? [node, ...React.Children.toArray(node.props?.children).flatMap(descendants)] : [];
        }
        const buttons = Object.fromEntries(primary.map(name => {
            const node = descendants(tree).find(item => item.props?.label === titles[name]);
            assert.ok(node, 'Actual primary control exists: ' + name);
            const button = node.type.render(node.props, null);
            assert.equal(button.type, 'button');
            assert.equal(button.props.disabled || false, false);
            return [name, button];
        }));
        return { ctx, buttons };
    }
    function event(key) {
        return { key, nativeEvent: {}, stopped: false, prevented: false,
            stopPropagation() { this.stopped = true; }, preventDefault() { this.prevented = true; } };
    }
    function activate(target, method) {
        let current = render();
        if (method === 'pointer') {
            const e = event();
            current.buttons[target].props.onMouseDown(e);
            vm.runInNewContext('(' + mouseDownSource + ')', current.ctx)(e);
            flush(); current = render(); // React flushes discrete mousedown before click.
        } else if (method === 'Enter' || method === 'Space') {
            for (const handler of ['onKeyDown', 'onKeyUp']) {
                const e = event(method === 'Space' ? ' ' : method);
                current.buttons[target].props[handler](e);
                assert.equal(e.stopped, true);
                assert.equal(e.prevented, false, 'Keep native button activation');
            }
        } else assert.equal(method, 'click-only');
        current.buttons[target].props.onClick(); flush();
        return Object.keys(state).filter(name => state[name]);
    }
    return { state, context, activate, flush };
}

for (const method of ['pointer', 'Enter', 'Space', 'click-only']) {
    for (const from of primary) for (const to of primary.filter(name => name !== from)) {
        test(method + ': ' + from + ' → ' + to + ' leaves exactly the requested primary panel', () => {
            const current = fixture([from]);
            assert.deepEqual(current.activate(to, method), [to]);
        });
    }
    test(method + ': activating an already-open primary target closes it', () => {
        for (const target of primary) assert.deepEqual(fixture([target]).activate(target, method), []);
    });
}

for (const target of primary) {
    test('Keyboard ' + target + ' closes each other blocking surface without requiring mousedown', () => {
        for (const other of [...menuNames.filter(name => name !== target), 'streamGuide']) {
            const current = fixture([other]);
            assert.deepEqual(current.activate(target, 'Enter'), [target], other);
        }
    });
}

function shortcut(tree, name, context) {
    const calls = findAll(tree, node => ts.isCallExpression(node) &&
        node.expression.getText(tree) === 'useShortcut' && node.arguments[0]?.text === name);
    assert.equal(calls.length, 1);
    const expression = calls[0].arguments[1];
    const callback = ts.isIdentifier(expression) ? expression.getText(tree) : expression.arguments[0].getText(tree);
    return vm.runInNewContext('(' + callback + ')', context);
}
for (const target of ['audio', 'subtitles']) {
    test('Existing ' + target + ' menu shortcut keeps exclusive open/close semantics', () => {
        const tree = target === 'audio' ? ast :
            ts.createSourceFile('useSubtitles.ts', source.subtitles, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
        for (const initiallyOpen of [false, true]) {
            const current = fixture(initiallyOpen ? [target, 'controls'] : ['controls']);
            const context = { ...current.context(), hasMenu: true, video: { state: { audioTracks: [{}] } } };
            shortcut(tree, target + 'Menu', context)(); current.flush();
            assert.deepEqual(Object.keys(current.state).filter(name => current.state[name]), initiallyOpen ? [] : [target]);
        }
    });
}
