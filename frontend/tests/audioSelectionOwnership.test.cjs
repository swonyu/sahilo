const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { getPrivateHttpsPlaybackSettings } = require('../src/routes/Player/privateHttpsPlayback');
const { createPlaybackLoadGate } = require('../src/routes/Player/playbackRecovery');
const { findPlayerVariable, findPlayerEffect } = require('./helpers/playerSourceEffects.cjs');

// Execute the actual audio hook and verbatim Player load effects. The scheduler,
// engine commands and core saves are synthetic; this is not a React/browser or
// remote-event provenance claim. Layout commits precede passive effects, and
// the audio effect runs before Player's unload/load, as in Player.js.
const root = path.resolve(__dirname, '../src/routes/Player');
function load(filename, dependencies) {
    const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
        reportDiagnostics: true, fileName: filename,
    });
    assert.equal(result.diagnostics.filter((item) => item.category === ts.DiagnosticCategory.Error).length, 0);
    const module = { exports: {} };
    vm.runInNewContext(result.outputText, { module, exports: module.exports, require: dependencies }, { filename });
    return module.exports;
}
const playerSource = fs.readFileSync(path.join(root, 'Player.js'), 'utf8');
const player = ts.createSourceFile('Player.js', playerSource, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JSX);
const start = findPlayerVariable(player, 'playbackLoadGate').getStart(player);
const end = findPlayerEffect(player, null, 'loadVideo').statement.getEnd();
assert.ok(start > findPlayerVariable(player, 'onAudioTrackSelected').getStart(player) && end > start);
const playerLoadEffects = vm.runInNewContext(`(environment) => {
    const { React, createPlaybackLoadGate, getPrivateHttpsPlaybackSettings, window, streamingServer, player, streamSubtitles, forceTranscoding,
        casting, cancelKeyboardSeek, playbackAllowed, setError, video, isEpg, settings, platform, services, introStart } = environment;
    const { load: loadVideo, unload: unloadVideo } = video;
    ${playerSource.slice(start, end)}
}`);
const selection = (name) => ({ stream: { url: `https://fixture.invalid/${name}` }, streamRequest: null });
const plain = (value) => JSON.parse(JSON.stringify(value));
function harness({ automatic = false, playerEffects = false } = {}) {
    let cursor = 0, layout = [], passive = [];
    const slots = [], commands = [], saves = [];
    const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
    const effect = (queue) => (fn, deps) => {
        const index = cursor++, prior = slots[index];
        if (!prior || !same(prior.deps, deps)) {
            const slot = slots[index] = { deps, fn, queue };
            (queue === 'layout' ? layout : passive).push(() => { prior?.cleanup?.(); slot.cleanup = fn(); });
        }
    };
    const react = {
        useRef(value) { return slots[cursor++] ??= { current: value }; },
        useMemo(fn, deps) { const index = cursor++; if (!slots[index] || !same(slots[index].deps, deps)) slots[index] = { value: fn(), deps }; return slots[index].value; },
        useCallback(fn, deps) { return react.useMemo(() => fn, deps); },
        useLayoutEffect: effect('layout'), useEffect: effect('passive'),
    };
    const languages = load(path.resolve(root, '../../common/languages.ts'), require);
    const useAudio = load(path.join(root, 'useAudio.ts'), (name) => {
        if (name === 'react') return react;
        if (name === 'stremio/common') return { languages };
        throw Error(name);
    }).default;
    const a = selection('A');
    const args = {
        player: { selected: a, stream: { type: 'Ready', content: a.stream }, streamState: {}, libraryItem: null },
        settings: { audioLanguage: automatic ? 'eng' : null },
        video: { state: { stream: { ...a.stream }, streamSelection: a,
            audioTracks: [{ id: 'one', lang: 'eng' }, { id: 'two', lang: 'ara' }], selectedAudioTrackId: 'one' },
        setAudioTrack: (id) => commands.push(['audio', id]),
        unload: () => commands.push(['unload']), load: (args, _options, owner) => commands.push(['load', args.stream.url, owner]),
        },
        streamStateChanged: (state) => saves.push(['A', plain(state)]),
    };
    const env = { React: react, createPlaybackLoadGate, getPrivateHttpsPlaybackSettings,
        window: { location: { origin: 'http://127.0.0.1:18080' } },
        streamingServer: { baseUrl: null, settings: { type: 'Ready' } },
        streamSubtitles: [], forceTranscoding: false, casting: false, playbackAllowed: true,
        cancelKeyboardSeek() {}, setError() {}, isEpg: false, introStart: { current: null },
        platform: { name: 'web', shell: { active: false, capabilities: {} } }, services: { chromecast: { active: false } },
    };
    return { args, env, commands, saves, selection: a,
        render({ commit = true, afterLayout } = {}) {
            const previous = slots.slice(); cursor = 0; layout = []; passive = [];
            const callback = useAudio(args);
            if (playerEffects) playerLoadEffects({ ...env, ...args });
            if (commit) { layout.forEach((fn) => fn()); afterLayout?.(callback); passive.forEach((fn) => fn()); }
            else slots.splice(0, slots.length, ...previous);
            return callback;
        },
        choose(name, status = 'Ready') {
            const chosen = selection(name);
            args.player = { ...args.player, selected: chosen, stream: { type: status, ...(status === 'Ready' ? { content: chosen.stream } : {}) }, streamState: { audioTrack: { id: 'two', language: 'ara' } } };
            args.streamStateChanged = (state) => saves.push([name, plain(state)]);
            return chosen;
        },
        publish(owner = args.player.selected, stream = { ...owner.stream }) { args.video = { ...args.video, state: { ...args.video.state, stream, streamSelection: owner } }; },
        clear() { commands.length = 0; saves.length = 0; },
        hide() { slots.filter((slot) => slot?.queue === 'layout').forEach((slot) => slot.cleanup?.()); },
        reveal() { slots.filter((slot) => slot?.queue === 'layout').forEach((slot) => { slot.cleanup = slot.fn(); }); },
        unmount() { slots.forEach((slot) => slot?.cleanup?.()); },
    };
}

for (const status of ['Loading', 'Ready', 'Err']) {
    test(`${status}: new selection rejects retained and new audio callbacks before Player unload`, () => {
        const h = harness({ playerEffects: true }); const old = h.render(); h.choose('B', status); h.clear();
        h.render({ afterLayout(current) { old('two'); current('two'); } });
        assert.deepEqual(h.saves, [], 'A track must never be saved into B');
        assert.deepEqual(h.commands.filter(([command]) => command === 'audio'), [], 'old engine cannot receive new source audio');
        assert.equal(h.commands[0][0], 'unload');
        assert.equal(h.commands.filter(([command]) => command === 'load').length, status === 'Ready' ? 1 : 0);
    });
    test(`${status}: new saved preference cannot act on A before actual Player load effect`, () => {
        const h = harness({ automatic: true, playerEffects: true }); h.render(); h.choose('B', status); h.clear(); h.render();
        assert.deepEqual(h.commands.filter(([command]) => command === 'audio'), []);
        assert.equal(h.commands[0][0], 'unload');
    });
}

test('loaded B becomes selectable and applies its saved preference once after the ownership gap', () => {
    const h = harness({ automatic: true }); const old = h.render(); const b = h.choose('B'); const gap = h.render(); h.clear();
    h.publish(b); const current = h.render(); h.render();
    assert.deepEqual(h.commands, [['audio', 'two']]); h.clear(); old('one'); gap('one');
    assert.deepEqual(h.commands, []); current('two');
    assert.deepEqual(h.saves, [['B', { audioTrack: { id: 'two', language: 'ara' } }]]);
});

test('missing, null or different published owner blocks automatic and manual selection', () => {
    for (const owner of [undefined, null, selection('other')]) {
        const h = harness({ automatic: true }); h.args.video.state.streamSelection = owner;
        h.render()('two'); assert.deepEqual(h.commands, []); assert.deepEqual(h.saves, []);
    }
});

test('equal URLs and reused stream object do not substitute for selection ownership', () => {
    const h = harness(); const old = h.render(); old('one');
    const sameStream = h.args.video.state.stream; const b = h.choose('A'); h.render(); h.clear();
    h.publish(b, sameStream); const current = h.render();
    assert.deepEqual(h.commands, [['audio', 'two']], 'a new published owner resets the prior manual lock');
    h.clear(); old('one'); assert.deepEqual(h.saves, []); current('two'); assert.equal(h.saves.length, 1);
});

test('A to B to A selection does not revive a retained A callback', () => {
    const h = harness(); const old = h.render(); h.choose('B'); h.render();
    h.args.player = { ...h.args.player, selected: h.selection, streamState: {} }; const current = h.render(); h.clear();
    old('two'); assert.deepEqual(h.commands, []); current('two'); assert.deepEqual(h.commands, [['audio', 'two']]);
});

test('an abandoned selection render leaves committed A callback and persistence intact', () => {
    const h = harness(); const current = h.render(); const previous = { ...h.args }; h.choose('B');
    const abandoned = h.render({ commit: false }); h.clear(); current('two'); abandoned('one');
    assert.deepEqual(h.saves, [['A', { audioTrack: { id: 'two', language: 'ara' } }]]);
    Object.assign(h.args, previous); h.render(); h.clear(); h.render(); assert.deepEqual(h.commands, []);
});

test('hide and reveal preserve the same committed manual lock; unmount rejects retained controls', () => {
    const h = harness({ automatic: true }); const current = h.render(); current('two'); h.hide(); h.clear(); current('one');
    assert.deepEqual(h.commands, []); h.reveal(); h.render(); assert.deepEqual(h.commands, []);
    current('one'); assert.deepEqual(h.commands, [['audio', 'one']]); h.unmount(); h.clear(); current('two'); assert.deepEqual(h.commands, []);
});

test('queued B engine state remains ineligible when core selection already advanced to C', () => {
    const h = harness({ automatic: true }); h.render(); const b = h.choose('B'); h.render(); h.publish(b); h.choose('C'); h.clear();
    h.render()('two'); assert.deepEqual(h.commands, []); assert.deepEqual(h.saves, []);
    h.publish(); h.render(); assert.deepEqual(h.commands, [['audio', 'two']]);
});

test('null core selection and null owner never form a playable match', () => {
    const h = harness({ automatic: true }); h.args.player.selected = null; h.args.video.state.streamSelection = null;
    h.render()('two'); assert.deepEqual(h.commands, []); assert.deepEqual(h.saves, []);
});

test('selected-only A to B to A preserves manual lock while invalidating both earlier callbacks', () => {
    const h = harness({ automatic: true }); const old = h.render(); old('two'); const a = h.args.player;
    h.choose('B'); const interim = h.render(); h.args.player = a; h.clear(); const current = h.render();
    assert.deepEqual(h.commands, [], 'returning to still-loaded A must not reapply automatic English');
    old('one'); interim('one'); assert.deepEqual(h.commands, []); assert.deepEqual(h.saves, []);
    current('one'); assert.deepEqual(h.commands, [['audio', 'one']]);
});
