// Actual keyboard hook, debounce and Player release callback with controlled time.
// These are source interaction checks, not browser or physical keyboard acceptance.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const playerFile = path.join(__dirname, '../src/routes/Player/Player.js');
const playerText = fs.readFileSync(playerFile, 'utf8');
const playerSource = ts.createSourceFile(playerFile, playerText, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JSX);
let releaseSource;
(function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(playerSource) === 'onKeyUp') {
        assert.equal(releaseSource, undefined, 'Select the unique real Player release callback');
        releaseSource = node.initializer.getText(playerSource);
    }
    ts.forEachChild(node, visit);
})(playerSource);
assert.equal(typeof releaseSource, 'string');

function clock() {
    let now = 0, next = 0;
    const tasks = new Map();
    const setTimeout = (callback, delay = 0) => {
        const id = ++next;
        tasks.set(id, { at: now + delay, callback });
        return id;
    };
    return {
        Date: class extends Date { static now() { return now; } },
        setTimeout,
        clearTimeout: id => tasks.delete(id),
        requestAnimationFrame: callback => setTimeout(() => callback(now), 16),
        advance(ms) {
            const until = now + ms;
            for (let count = 0; count < 1000; count++) {
                const pending = [...tasks.entries()].filter(([, task]) => task.at <= until)
                    .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
                if (!pending) { now = until; return; }
                const [id, task] = pending;
                tasks.delete(id); now = task.at; task.callback();
            }
            throw new Error('Unexpected recurring timer');
        },
    };
}

function loadModule(filename, dependencies, globals = {}, typescript = true) {
    const source = fs.readFileSync(filename, 'utf8');
    const code = typescript ? ts.transpileModule(source, {
        fileName: filename,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText : source;
    const module = { exports: {} };
    vm.runInNewContext(code, {
        module, exports: module.exports, ...globals,
        require(name) {
            assert.ok(Object.hasOwn(dependencies, name), 'Unexpected dependency: ' + name);
            return dependencies[name];
        },
    }, { filename });
    return module.exports;
}

function fixture({ time = 60000, duration = 120000 } = {}) {
    const timers = clock(), seeking = [], seeks = [], controls = [], cleanups = [];
    const debounce = loadModule(require.resolve('lodash.debounce'), {}, timers, false);
    const keyboard = loadModule(path.join(__dirname, '../src/common/Shortcuts/keyboard.ts'), {
        'stremio/common/Platform/device': { name: 'macos' },
    });
    const hook = loadModule(path.join(__dirname, '../src/routes/Player/useKeyboardSeek.ts'), {
        react: {
            useCallback: callback => callback,
            useMemo: factory => factory(),
            useRef: value => ({ current: value }),
            useState: initial => [initial, () => {}],
            useLayoutEffect: effect => cleanups.push(effect()),
        },
        'stremio/common': { useLiveRef: value => ({ current: value }) },
        'lodash.debounce': debounce,
    }, timers).default({ time, duration, onSeek: value => seeks.push(value), setSeeking: value => seeking.push(value) });
    const onKeyUp = vm.runInNewContext(releaseSource, {
        getKeyboardShortcutKeys: keyboard.getKeyboardShortcutKeys,
        releaseDetailsHold: () => controls.push('details'),
        releaseKeyboardSeek: hook.release,
        finishPlaybackSpeedHold: () => { controls.push('speed-release'); return 'pending'; },
        setImmersed: () => {}, setImmersedDebounced: () => {},
        isControlEvent: () => false, menusOpen: false,
        video: { state: { paused: false } },
        onPlayRequested: () => controls.push('play'),
        onPauseRequested: () => controls.push('pause'),
        setSeeking: value => seeking.push(value),
    });
    return { hook, timers, seeks, seeking, controls,
        keyup: (key, modifiers = {}) => onKeyUp({ key, code: key, ctrlKey: false, metaKey: false, altKey: false, ...modifiers }),
        unmount: () => cleanups.splice(0).forEach(cleanup => cleanup?.()),
    };
}

for (const modifier of ['ctrlKey', 'metaKey', 'altKey']) {
    test('changing ' + modifier + ' during an arrow seek still commits and releases seeking', () => {
        for (const [key, offset] of [['ArrowRight', 10000], ['ArrowLeft', -10000]]) {
            const h = fixture();
            h.hook.seekBy(offset);
            assert.equal(h.seeking.at(-1), true);
            h.keyup(key, { [modifier]: true });
            h.timers.advance(2000);
            assert.deepEqual(h.seeks, [60000 + offset], key + ' must complete the existing seek');
            assert.equal(h.seeking.at(-1), false, 'Time reporting must leave seeking mode');
            assert.deepEqual(h.controls, [], 'Completing a seek must not toggle playback');
            h.unmount();
        }
    });
}

test('ordinary arrow release preserves clamping and commits once', () => {
    const h = fixture({ time: 119000 });
    h.hook.seekBy(10000);
    h.keyup('ArrowRight');
    h.timers.advance(2000);
    assert.deepEqual(h.seeks, [120000]);
    assert.equal(h.seeking.at(-1), false);
    h.unmount();
});

test('a modified arrow release without a started seek does not invent one', () => {
    const h = fixture();
    for (const modifier of ['ctrlKey', 'metaKey', 'altKey']) h.keyup('ArrowRight', { [modifier]: true });
    h.timers.advance(2000);
    assert.deepEqual(h.seeks, []);
    assert.deepEqual(h.seeking, []);
    h.unmount();
});

test('source cancellation before modified release cannot apply the discarded seek', () => {
    const h = fixture();
    h.hook.seekBy(10000); h.hook.cancel();
    h.keyup('ArrowRight', { metaKey: true });
    h.timers.advance(2000);
    assert.deepEqual(h.seeks, []);
    assert.equal(h.seeking.at(-1), false);
    h.unmount();
});

test('teardown after modified release cancels the deferred seek', () => {
    const h = fixture();
    h.hook.seekBy(10000);
    h.keyup('ArrowRight', { altKey: true });
    h.unmount(); h.timers.advance(2000);
    assert.deepEqual(h.seeks, []);
});

test('modified Space release retains speed-hold cleanup without toggling pause', () => {
    const h = fixture();
    h.keyup('Space', { metaKey: true });
    h.timers.advance(2000);
    assert.deepEqual(h.controls, ['speed-release']);
    assert.deepEqual(h.seeks, []);
    h.unmount();
});
