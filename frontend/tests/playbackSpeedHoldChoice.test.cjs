const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Execute the actual hold hook and Player speed callbacks with a deterministic
// hook/timer host. This covers command ordering and cleanup, not media playback
// or physical keyboard/pointer acceptance in an installed browser.
const sourceRoot = process.env.STREAMIO_INPUT_REVIEW_ROOT || path.join(__dirname, '..');
const playerPath = path.join(sourceRoot, 'src/routes/Player/Player.js');
const hookPath = path.join(sourceRoot, 'src/routes/Player/usePlaybackSpeedHold.ts');
const playerSource = ts.createSourceFile(playerPath, fs.readFileSync(playerPath, 'utf8'),
    ts.ScriptTarget.ES2022, true, ts.ScriptKind.JSX);
let changedCallback, speedShortcut;
(function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(playerSource) === 'onPlaybackSpeedChanged') {
        changedCallback = node.initializer.getText(playerSource);
    }
    if (ts.isCallExpression(node) && node.expression.getText(playerSource) === 'useShortcut'
        && node.arguments[0]?.text === 'speed') {
        speedShortcut = node.arguments[1].getText(playerSource);
    }
    ts.forEachChild(node, visit);
})(playerSource);
assert.equal(typeof changedCallback, 'string');
assert.equal(typeof speedShortcut, 'string');
const hookCode = ts.transpileModule(fs.readFileSync(hookPath, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

const sameDeps = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
function fixture({ initialSpeed = 1 } = {}) {
    let index = 0, time = 0, nextTimer = 0, controls;
    let enabled = true, stream = { id: 'source-a' };
    const slots = [], pendingEffects = [], timers = new Map(), commands = [], saved = [];
    const video = { state: { playbackSpeed: initialSpeed }, setPlaybackSpeed(speed) {
        commands.push(speed);
        video.state.playbackSpeed = speed;
    } };
    const hooks = {
        useRef(value) {
            const slot = index++;
            if (!slots[slot]) slots[slot] = { current: value };
            return slots[slot];
        },
        useCallback(callback, deps) {
            const slot = index++;
            if (!slots[slot] || !sameDeps(slots[slot].deps, deps)) slots[slot] = { callback, deps };
            return slots[slot].callback;
        },
        useLayoutEffect(effect, deps) {
            const slot = index++;
            if (!slots[slot] || !sameDeps(slots[slot].deps, deps)) {
                pendingEffects.push(() => {
                    slots[slot]?.cleanup?.();
                    slots[slot] = { deps, cleanup: effect() };
                });
            }
        },
    };
    function useLiveRef(value) { const ref = hooks.useRef(value); ref.current = value; return ref; }
    const exports = {};
    vm.runInNewContext(hookCode, {
        exports,
        require(name) {
            if (name === 'react') return hooks;
            if (name === 'stremio/common/useLiveRef') return { default: useLiveRef };
            throw new Error('Unexpected hold-hook import: ' + name);
        },
        setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, due: time + delay }); return id; },
        clearTimeout(id) { timers.delete(id); },
    }, { filename: hookPath });

    function render() {
        index = 0;
        controls = exports.default(enabled, stream, video.state.playbackSpeed, video.setPlaybackSpeed);
        while (pendingEffects.length) pendingEffects.shift()();
    }
    function advance(milliseconds) {
        const deadline = time + milliseconds;
        while (true) {
            const entry = [...timers.entries()].filter(([, timer]) => timer.due <= deadline)
                .sort((a, b) => a[1].due - b[1].due)[0];
            if (!entry) break;
            const [id, timer] = entry;
            time = timer.due; timers.delete(id); timer.callback(); render();
        }
        time = deadline;
    }
    const callbackEnv = () => ({
        React: { useCallback: callback => callback }, video, setPlaybackSpeed: video.setPlaybackSpeed,
        cancelPlaybackSpeedHold: controls.cancel,
        streamStateChanged(state) { saved.push(state.playbackSpeed); },
    });
    function changeSpeed(speed) {
        vm.runInNewContext(changedCallback, callbackEnv())(speed);
        render();
    }
    function useSpeedShortcut(combo) {
        const env = callbackEnv();
        env.onPlaybackSpeedChanged = vm.runInNewContext(changedCallback, env);
        vm.runInNewContext(speedShortcut, env)(combo);
        render();
    }
    render();
    return {
        commands, saved, video, advance, changeSpeed, useSpeedShortcut,
        start: source => controls.start(source),
        finish: source => { const phase = controls.finish(source); render(); return phase; },
        consumeClick: () => controls.consumeClick(),
        isActive: () => controls.isActive(),
        cancel: () => { controls.cancel(); render(); },
        setEnabled(value) { enabled = value; render(); },
        changeStream() { stream = { id: 'source-b' }; render(); },
        unmount() { for (const slot of slots) slot?.cleanup?.(); },
        timerCount: () => timers.size,
    };
}

test('an explicit speed shortcut during an active hold remains selected after release', () => {
    for (const source of ['keyboard', 'pointer']) {
        const f = fixture();
        f.start(source); f.advance(400);
        assert.equal(f.video.state.playbackSpeed, 2);
        f.useSpeedShortcut(0); // Actual Player shortcut selects 1.75 from temporary 2x.
        assert.equal(f.saved.at(-1), 1.75);
        f.finish(source);
        assert.equal(f.video.state.playbackSpeed, 1.75, source + ' release must preserve the explicit choice');
        assert.equal(f.isActive(), false);
    }
});

test('an explicit rate before the hold delay cancels the delayed temporary override', () => {
    for (const source of ['keyboard', 'pointer']) {
        const f = fixture();
        f.start(source); f.advance(100);
        f.useSpeedShortcut(0); // Actual Player shortcut selects 0.75 before hold activation.
        assert.equal(f.saved.at(-1), 0.75);
        f.advance(500);
        assert.equal(f.video.state.playbackSpeed, 0.75, source + ' old hold timer must not override the choice');
        f.finish(source);
        assert.equal(f.video.state.playbackSpeed, 0.75);
        assert.equal(f.timerCount(), 0);
    }
});

test('explicit selection restores the temporary hold first and then persists the chosen rate once', () => {
    const f = fixture({ initialSpeed: 1.25 });
    f.start('keyboard'); f.advance(400); f.changeSpeed(1.5);
    assert.deepEqual(f.commands, [2, 1.25, 1.5]);
    assert.deepEqual(f.saved, [1.5]);
    assert.equal(f.finish('keyboard'), null, 'later key release must not toggle playback as a pending hold');
    assert.equal(f.video.state.playbackSpeed, 1.5);
});

test('ordinary explicit speed selection and short presses preserve existing behavior', () => {
    const f = fixture();
    f.changeSpeed(1.5);
    assert.deepEqual(f.commands, [1.5]);
    assert.deepEqual(f.saved, [1.5]);
    f.start('keyboard'); f.advance(100);
    assert.equal(f.finish('keyboard'), 'pending');
    f.advance(500);
    assert.deepEqual(f.commands, [1.5]);
});

test('ordinary long holds restore the previous rate and suppress one pointer release click', () => {
    for (const source of ['keyboard', 'pointer']) {
        const f = fixture({ initialSpeed: 1.25 });
        f.start(source); f.advance(400);
        assert.equal(f.finish(source), 'held');
        assert.deepEqual(f.commands, [2, 1.25]);
        assert.equal(f.consumeClick(), source === 'pointer');
        assert.equal(f.consumeClick(), false);
        assert.deepEqual(f.saved, [], 'a temporary hold is not persisted');
    }
});

test('menu, source, blur and unmount cancellation clear pending and active holds', () => {
    for (const reason of ['menu', 'source', 'blur', 'unmount']) {
        for (const activated of [false, true]) {
            const f = fixture({ initialSpeed: 1.5 });
            f.start('keyboard'); f.advance(activated ? 400 : 100);
            if (reason === 'menu') f.setEnabled(false);
            if (reason === 'source') f.changeStream();
            if (reason === 'blur') f.cancel();
            if (reason === 'unmount') f.unmount();
            f.advance(500);
            assert.equal(f.isActive(), false, reason);
            assert.equal(f.timerCount(), 0, reason);
            assert.deepEqual(f.commands, activated ? [2, 1.5] : [], reason);
            assert.deepEqual(f.saved, []);
        }
    }
});
