const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { findPlayerEffect } = require('./helpers/playerSourceEffects.cjs');

// Run the real Player callbacks, progress effect and keyboard-seek hook together.
// React commits and engine events are controlled here; this does not simulate a
// physical gamepad, browser timing or native media delivery.
const root = path.resolve(__dirname, '../src/routes/Player');
const playerText = fs.readFileSync(path.join(root, 'Player.js'), 'utf8');
const player = ts.createSourceFile('Player.js', playerText, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JSX);
function findSource(predicate) {
    const found = [];
    function visit(node) {
        if (predicate(node)) found.push(node);
        ts.forEachChild(node, visit);
    }
    visit(player);
    assert.equal(found.length, 1, 'The regression must execute one exact production callback');
    return found[0].getText(player);
}
const callback = (name) => findSource((node) => ts.isVariableStatement(node)
    && node.declarationList.declarations.some((declaration) => declaration.name.getText(player) === name));
const reportProgress = findPlayerEffect(player, null, 'timeChanged').callback.getText(player);
const hookFilename = path.join(root, 'useKeyboardSeek.ts');
const compiled = ts.transpileModule(fs.readFileSync(hookFilename, 'utf8'), {
    fileName: hookFilename, reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
assert.equal(compiled.diagnostics.filter((item) => item.category === ts.DiagnosticCategory.Error).length, 0);

function harness({ time = 10000, duration = 60000, minimum = 0, maximum = duration, canSeek = true,
    menusOpen = false, nextVideoPopupOpen = false } = {}) {
    let seeking = false;
    const targets = [], savedSeeks = [], progress = [], cleanups = [], frames = [];
    const react = {
        useCallback: (fn) => fn,
        useMemo: (factory) => factory(),
        useRef: (current) => ({ current }),
        useState: (value) => [value, () => {}],
        useLayoutEffect: (fn) => { const cleanup = fn(); if (cleanup) cleanups.push(cleanup); },
    };
    const selected = { stream: { url: 'https://fixture.invalid/direct-seek' } };
    const env = {
        React: react, canSeek, seekStart: minimum, seekEnd: maximum, menusOpen, nextVideoPopupOpen,
        player: { selected },
        video: { state: { time, duration, streamSelection: selected, manifest: { name: 'HTMLVideo' } }, setTime: (value) => targets.push(value) },
        settings: { seekTimeDuration: 10000, seekShortTimeDuration: 5000 },
        setSeeking: (value) => { seeking = value; },
        seek: (...args) => savedSeeks.push(args),
        cancelIntroAutoSkip() {},
        shouldReportTime: (value) => Number.isFinite(value),
        timeChanged: (...args) => progress.push(args),
    };
    env.setTime = env.video.setTime;
    Object.defineProperty(env, 'seeking', { get: () => seeking });
    const commitSeek = vm.runInNewContext(callback('commitSeek') + '\ncommitSeek;', env);
    const module = { exports: {} };
    vm.runInNewContext(compiled.outputText, {
        module, exports: module.exports, requestAnimationFrame: (fn) => frames.push(fn),
        require(name) {
            if (name === 'react') return react;
            if (name === 'stremio/common') return { useLiveRef: (current) => ({ current }) };
            return require(name);
        },
    }, { filename: hookFilename });
    const keyboard = module.exports.default({
        time, duration: maximum, minimum, onSeek: commitSeek, setSeeking: env.setSeeking,
    });
    env.seekToRequested = keyboard.seekTo;
    const controls = vm.runInNewContext(
        ['onSeekRequested', 'onSeekPrev', 'onSeekNext'].map(callback).join('\n')
        + '\n({ onSeekPrev, onSeekNext, reportProgress: ' + reportProgress + ' });',
        env,
    );
    return {
        keyboard, targets, savedSeeks, progress,
        get seeking() { return seeking; },
        direct(direction, event) { controls[direction === 'previous' ? 'onSeekPrev' : 'onSeekNext'](event); },
        advance(value) { env.video.state.time = value; controls.reportProgress(); },
        flush() { frames.splice(0).forEach((fn) => fn()); keyboard.flush(); },
        cleanup() { cleanups.forEach((fn) => fn()); },
    };
}

for (const direction of ['previous', 'next']) {
    for (const pending of [false, true]) {
        test(direction + ' direct seek keeps progress reporting active; pending keyboard seek: ' + pending, (t) => {
            const h = harness(); t.after(() => h.cleanup());
            if (pending) {
                h.keyboard.seekBy(5000);
                assert.equal(h.seeking, true, 'Keyboard preview must retain its existing progress guard');
                h.keyboard.release();
            }
            h.direct(direction);
            const expected = direction === 'previous' ? 0 : 20000;
            assert.deepEqual(h.targets, [expected]);
            assert.deepEqual(h.savedSeeks, [[expected, 60000, 'HTMLVideo']]);
            assert.equal(h.seeking, false, 'An immediate seek must not retain the keyboard preview guard');
            h.flush();
            assert.deepEqual(h.targets, [expected], 'A cancelled keyboard preview must not overwrite the direct seek');
            h.advance(expected + 1000);
            assert.deepEqual(h.progress, [[expected + 1000, 60000, 'HTMLVideo']]);
        });
    }
}

for (const scenario of [
    { label: 'movie start', time: 2000, direction: 'previous', expected: 0 },
    { label: 'movie end', time: 58000, direction: 'next', expected: 60000 },
    { label: 'seekable window start', time: 12000, minimum: 10000, maximum: 40000, direction: 'previous', expected: 10000 },
    { label: 'seekable window end', time: 38000, minimum: 10000, maximum: 40000, direction: 'next', expected: 40000 },
    { label: 'short backward step', time: 10000, direction: 'previous', shiftKey: true, expected: 5000 },
    { label: 'short forward step', time: 10000, direction: 'next', shiftKey: true, expected: 15000 },
]) {
    test('direct seek respects ' + scenario.label, (t) => {
        const h = harness(scenario); t.after(() => h.cleanup());
        h.direct(scenario.direction, { shiftKey: scenario.shiftKey });
        assert.deepEqual(h.targets, [scenario.expected]);
        assert.equal(h.seeking, false);
    });
}

for (const scenario of [
    { label: 'unseekable media', canSeek: false },
    { label: 'an open menu', menusOpen: true },
    { label: 'the next-episode dialog', nextVideoPopupOpen: true },
    { label: 'an unavailable media time', time: null },
]) {
    test('direct seek does nothing with ' + scenario.label, (t) => {
        const h = harness(scenario); t.after(() => h.cleanup());
        h.direct('previous');
        h.direct('next');
        assert.deepEqual(h.targets, []);
        assert.deepEqual(h.savedSeeks, []);
        assert.equal(h.seeking, false);
    });
}
