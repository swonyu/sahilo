const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { EventEmitter } = require('node:events');
const { createHash, webcrypto } = require('node:crypto');

const plain = (value) => JSON.parse(JSON.stringify(value));
const noop = () => {};
const deferred = () => {
    let resolve;
    const promise = new Promise((yes) => { resolve = yes; });
    return { promise, resolve };
};
const track = (id, lang, extra = {}) => ({ id, lang, label: id, ...extra });
const { subtitleSourceHandoff, createSubtitleSourceHandoff } = require('../src/routes/Player/subtitleSourceHandoff');
const source = path.resolve(__dirname, '../src/routes/Player/useSubtitles.ts');
function load(filename, dependencies, browser = {}) {
    const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
        reportDiagnostics: true, fileName: filename,
    });
    assert.equal(compiled.diagnostics.filter((item) => item.category === ts.DiagnosticCategory.Error).length, 0);
    const module = { exports: {} };
    vm.runInNewContext(compiled.outputText, { module, exports: module.exports, require: dependencies, performance,
        document: { addEventListener: noop, removeEventListener: noop }, window: { addEventListener: noop, removeEventListener: noop }, ...browser,
    }, { filename });
    return module.exports;
}

function harness({ cryptoImpl = webcrypto } = {}) {
    let cursor = 0, pendingLayout = [], pendingPassive = [], drop;
    const slots = [], commands = [], saved = [], shortcuts = new Map(), events = new EventEmitter(), keyListeners = new Map();
    const timer = () => ({ callback: null, start(fn) { this.callback = fn; }, cancel() { this.callback = null; } });
    const interval = timer(), timeout = timer();
    const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
    const effect = (kind) => (fn, deps) => {
        const index = cursor++, prior = slots[index];
        if (!prior || !same(prior.deps, deps)) {
            const slot = slots[index] = { kind, fn, deps };
            (kind === 'layout' ? pendingLayout : pendingPassive).push(() => { prior?.cleanup?.(); slot.cleanup = fn(); });
        }
    };
    const react = {
        useRef(value) { const index = cursor++; return slots[index] ??= { current: value }; },
        useMemo(fn, deps) { const index = cursor++; if (!slots[index] || !same(slots[index].deps, deps)) slots[index] = { deps, value: fn() }; return slots[index].value; },
        useCallback(fn, deps) { return react.useMemo(() => fn, deps); },
        useLayoutEffect: effect('layout'), useEffect: effect('passive'),
    };
    const toast = { show: () => null, remove: noop };
    const common = {
        CONSTANTS: require('../src/common/CONSTANTS'),
        languages: { find: (value) => ({ en: { code: 'eng' }, eng: { code: 'eng' }, ar: { code: 'ara' }, ara: { code: 'ara' }, fra: { code: 'fra' } })[value] },
        useFileDrop: () => ({ read: async () => {} }),
        useToast: () => toast, useInterval: () => interval, useTimeout: () => timeout,
        useShortcut: (name, callback) => shortcuts.set(name, callback), getKeyboardShortcutKeys: () => ['KeyH'],
        useFileDropListener: (_types, listener, options) => { drop = { listener, options }; },
    };
    const dependency = (name) => {
        if (name === 'react') return react;
        if (name === 'stremio/common') return common;
        if (name === 'stremio/core/accountStorage') return { getActiveAccountId: () => 'fixture-account' };
        if (name === 'react-i18next') return { useTranslation: () => ({ t: (key) => key }) };
        if (name === './subtitleDelay') return load(path.resolve(path.dirname(source), 'subtitleDelay.ts'), dependency);
        if (name.startsWith('.')) return require(path.resolve(path.dirname(source), name));
        throw Error('Unexpected dependency: ' + name);
    };
    const useSubtitles = load(source, dependency, { crypto: cryptoImpl, document: {
        addEventListener: (name, fn) => keyListeners.set(name, fn), removeEventListener: (name) => keyListeners.delete(name),
    } }).default;
    const setters = Object.fromEntries(['setSubtitlesTrack', 'setExtraSubtitlesTrack', 'setSubtitlesDelay', 'setSubtitlesSize', 'setSubtitlesOffset',
        'setSubtitlesTextColor', 'setSubtitlesBackgroundColor', 'setSubtitlesOutlineColor', 'retryExtraSubtitlesTrack'].map((name) => [name, (...args) => commands.push([name, ...args])]));
    const args = { player: { selected: { stream: {} }, subtitles: [], streamState: {} },
        video: { state: { stream: {}, subtitlesTracks: [track('E', 'ara')], extraSubtitlesTracks: [track('X', 'ara')],
            selectedSubtitlesTrackId: null, selectedExtraSubtitlesTrackId: null, subtitlesSize: 100, subtitlesOffset: 0, extraSubtitlesDelay: 0 },
        events, ...setters, addExtraSubtitlesTracks: noop, addLocalSubtitles(name) {
            // The pinned engine emits the added event synchronously, before a React state commit.
            events.emit('extraSubtitlesTrackAdded', track('LOCAL_0', 'local', { label: name, local: true }));
        } }, settings: { subtitlesLanguage: null, interfaceLanguage: 'en' }, streamStateChanged: (value) => saved.push(plain(value)),
        menusOpen: false, closeMenus: noop, closeSubtitlesMenu: noop, toggleSubtitlesMenu: noop,
    };
    args.video.state.streamSelection = args.player.selected;
    return { args, commands, saved, events, shortcuts, interval, timeout, keyup: () => keyListeners.get('keyup')?.({}),
        render({ commit = true, full = false } = {}) {
            const prior = slots.slice(); cursor = 0; pendingLayout = []; pendingPassive = [];
            const result = useSubtitles(args);
            if (commit) { pendingLayout.forEach((fn) => fn()); pendingPassive.forEach((fn) => fn()); }
            else slots.splice(0, slots.length, ...prior);
            return full ? result : result.subtitlesMenuProps;
        },
        updateVideo(state, setters = {}) { args.video = { ...args.video, ...setters, state: { ...args.video.state, ...state } }; },
        clear() { commands.length = 0; saved.length = 0; },
        unmount() { slots.forEach((slot) => slot?.cleanup?.()); },
        hide() { slots.filter((slot) => slot?.kind === 'layout').forEach((slot) => slot.cleanup?.()); },
        reveal() { slots.filter((slot) => slot?.kind === 'layout').forEach((slot) => { slot.cleanup = slot.fn(); }); },
        readGuard: () => drop.options.captureReadGuard(),
        import: (name = 'fixture.srt', buffer = new TextEncoder().encode('1\n00:00:00,000 --> 00:00:01,000\nFixture').buffer) => drop.listener({ name }, buffer),
    };
}

for (const action of ['embedded', 'external', 'off', 'delay', 'size', 'offset']) {
    test(`retained ${action} control cannot modify a replacement source with reused track IDs`, () => {
        const h = harness(), old = h.render();
        h.updateVideo({ stream: {}, subtitlesTracks: [track('E', 'fra')], extraSubtitlesTracks: [track('X', 'fra')] });
        h.args.player.selected = { stream: { name: 'replacement' } };
        h.updateVideo({ streamSelection: h.args.player.selected });
        h.render(); h.clear();
        if (action === 'embedded') old.onSubtitlesTrackSelected(track('E', 'ara'));
        if (action === 'external') old.onExtraSubtitlesTrackSelected(track('X', 'ara'));
        if (action === 'off') old.onSubtitlesTrackSelected(null);
        if (action === 'delay') old.onExtraSubtitlesDelayChanged(500);
        if (action === 'size') old.onSubtitlesSizeChanged(125);
        if (action === 'offset') old.onSubtitlesOffsetChanged(10);
        assert.deepEqual(h.commands, []); assert.deepEqual(h.saved, []);
    });
}

test('new player selection invalidates old controls before the engine stream changes', () => {
    const h = harness(), old = h.render();
    h.args.player.selected = { stream: { name: 'next episode' } }; h.render(); h.clear();
    old.onSubtitlesTrackSelected(track('E', 'ara'));
    assert.deepEqual(h.commands, []); assert.deepEqual(h.saved, []);
});

test('current callback resolves tracks and persistence from the latest committed same-source state', () => {
    const h = harness(), retained = h.render(), latest = [], writes = [];
    h.updateVideo({ subtitlesTracks: [track('E', 'fra')] }, { setSubtitlesTrack: (id) => latest.push(id) });
    h.args.streamStateChanged = (value) => writes.push(plain(value)); h.render(); h.clear();
    retained.onSubtitlesTrackSelected(track('missing', 'ara'));
    retained.onSubtitlesTrackSelected(track('E', 'ara'));
    assert.deepEqual(latest, ['E']); assert.deepEqual(h.commands, []); assert.deepEqual(h.saved, []);
    assert.deepEqual(writes, [{ subtitleTrack: { id: 'E', embedded: true, language: 'fra' }, subtitlesEnabled: true }]);
});

test('unloaded and unmounted controls cannot select, disable, retry or save', () => {
    for (const boundary of ['unload', 'unmount']) {
        const h = harness(); h.updateVideo({ extraSubtitlesLoadState: { status: 'failed', id: 'X', requestId: 'token' } });
        const old = h.render();
        if (boundary === 'unload') { h.updateVideo({ stream: null }); h.render(); } else h.unmount();
        h.clear(); old.onSubtitlesTrackSelected(track('E', 'ara')); old.onExtraSubtitlesTrackSelected(null); old.onRetryExtraSubtitles();
        assert.deepEqual(h.commands, [], boundary); assert.deepEqual(h.saved, [], boundary);
    }
});

test('returning to the same stream object does not revive an earlier session callback', () => {
    const h = harness(), stream = h.args.video.state.stream, old = h.render();
    h.updateVideo({ stream: null }); h.render(); h.updateVideo({ stream }); const current = h.render(); h.clear();
    old.onSubtitlesTrackSelected(track('E', 'ara')); assert.deepEqual(h.commands, []);
    current.onSubtitlesTrackSelected(track('E', 'ara')); assert.deepEqual(h.commands, [['setSubtitlesTrack', 'E']]);
});

test('aborted render cannot publish a speculative source, setter or persistence handler', () => {
    const h = harness(), current = h.render(), original = { ...h.args }, speculative = [];
    const validRead = h.readGuard();
    h.updateVideo({ stream: {} }, { setSubtitlesTrack: (id) => speculative.push(id) });
    h.args.player = { ...h.args.player, selected: { stream: {} } };
    h.args.streamStateChanged = (value) => speculative.push(value);
    const abandoned = h.render({ commit: false }); h.clear();
    assert.equal(validRead(), true);
    current.onSubtitlesTrackSelected(track('E', 'ara')); abandoned.onSubtitlesTrackSelected(track('E', 'ara'));
    assert.deepEqual(speculative, []); assert.deepEqual(h.commands, [['setSubtitlesTrack', 'E']]); assert.equal(h.saved.length, 1);
    Object.assign(h.args, original); h.render();
});

test('hidden source rejects controls and file reads, then restores its manual lock on reveal', () => {
    const h = harness(), current = h.render(); current.onSubtitlesTrackSelected(track('E', 'ara'));
    const validRead = h.readGuard(); h.hide(); h.clear();
    current.onExtraSubtitlesTrackSelected(null); assert.deepEqual(h.commands, []); assert.deepEqual(h.saved, []); assert.equal(validRead(), false);
    h.reveal(); h.args.settings = { ...h.args.settings, subtitlesLanguage: 'fra' };
    h.updateVideo({ subtitlesTracks: [track('E', 'ara'), track('F', 'fra')] }); h.render(); assert.deepEqual(h.commands, []);
    current.onExtraSubtitlesTrackSelected(null); assert.equal(h.saved.at(-1).subtitlesEnabled, false);
});

test('fingerprinted local import remains selectable before its track list reaches React', async () => {
    const h = harness(); h.render(); h.clear(); await h.import();
    assert.deepEqual(h.commands, [['setExtraSubtitlesTrack', 'LOCAL_0']]);
    assert.deepEqual(h.saved, [], 'trackAdded selects but does not persist an unvalidated file');
    h.events.emit('extraSubtitlesTrackLoaded', track('LOCAL_0', 'local', { local: true }));
    assert.deepEqual(h.saved, [{ subtitleTrack: { id: 'LOCAL_FILE_SHA256_' + createHash('sha256').update('1\n00:00:00,000 --> 00:00:01,000\nFixture').digest('hex'), embedded: false, language: 'local' }, subtitlesEnabled: true }]);
});

test('current external selection is persisted only after its successful loaded event', () => {
    const h = harness(), current = h.render(); h.clear();
    current.onExtraSubtitlesTrackSelected(track('X', 'ara'));
    assert.deepEqual(h.commands, [['setExtraSubtitlesTrack', 'X']]); assert.deepEqual(h.saved, []);
    h.events.emit('extraSubtitlesTrackLoaded', track('X', 'ara'));
    assert.deepEqual(h.saved, [{ subtitleTrack: { id: 'X', embedded: false, language: 'ara' }, subtitlesEnabled: true }]);
});


test('source change cancels a held delay before a replacement keyup can apply it', () => {
    const h = harness(); h.render(); h.shortcuts.get('subtitlesDelay')(1, 'H', false);
    assert.equal(typeof h.timeout.callback, 'function');
    h.updateVideo({ stream: {} }); h.render(); h.clear(); h.keyup();
    assert.deepEqual(h.commands, []); assert.deepEqual(h.saved, []);
    assert.equal(h.timeout.callback, null); assert.equal(h.interval.callback, null);
    h.shortcuts.get('subtitlesDelay')(1, 'H', false); h.keyup();
    assert.deepEqual(h.commands, [['setSubtitlesDelay', 100]]);
});

test('hiding a source cancels delay repeats without a release step after reveal', () => {
    const h = harness(); h.render(); h.shortcuts.get('subtitlesDelay')(1, 'H', false);
    h.timeout.callback(); h.interval.callback(); h.hide(); h.clear();
    assert.equal(h.timeout.callback, null); assert.equal(h.interval.callback, null);
    h.reveal(); h.keyup(); assert.deepEqual(h.commands, []); assert.deepEqual(h.saved, []);
});

test('new controls and import guard wait when core selection changes before the engine stream', async () => {
    const h = harness(); h.render();
    h.args.player.selected = { stream: { name: 'B' } };
    h.updateVideo({ extraSubtitlesLoadState: { status: 'failed', id: 'X', requestId: 'old-failure' } });
    const mixed = h.render(); h.clear();
    mixed.onSubtitlesTrackSelected(track('E', 'ara'));
    mixed.onExtraSubtitlesTrackSelected(track('X', 'ara'));
    mixed.onSubtitlesTrackSelected(null); mixed.onRetryExtraSubtitles();
    mixed.onSubtitlesSizeChanged(125); mixed.onSubtitlesOffsetChanged(10); mixed.onExtraSubtitlesDelayChanged(500);
    await h.import(); h.events.emit('extraSubtitlesTrackLoaded', track('X', 'ara'));
    assert.deepEqual(h.commands, []); assert.deepEqual(h.saved, []); assert.equal(h.readGuard()(), false);
    h.updateVideo({ stream: {}, streamSelection: h.args.player.selected, subtitlesTracks: [track('E', 'fra')], extraSubtitlesTracks: [], extraSubtitlesLoadState: null });
    const current = h.render(); h.clear(); current.onSubtitlesTrackSelected(track('E', 'fra'));
    assert.deepEqual(h.commands, [['setSubtitlesTrack', 'E']]); assert.equal(h.saved[0].subtitleTrack.language, 'fra');
});

test('automatic selection and saved styles do not target the old engine during a mixed transition', () => {
    const h = harness(); h.args.settings = { ...h.args.settings, subtitlesLanguage: 'ara' }; h.render(); h.clear();
    h.args.player = { ...h.args.player, selected: { stream: { name: 'B' } },
        streamState: { subtitleDelay: 500, subtitleSize: 125, subtitleOffset: 10 }, subtitles: [track('provider-B', 'fra')] };
    h.updateVideo({}, { addExtraSubtitlesTracks: (tracks) => h.commands.push(['addExtraSubtitlesTracks', plain(tracks)]) });
    h.render();
    assert.deepEqual(h.commands, []); assert.deepEqual(h.saved, []);
    h.updateVideo({ stream: {}, streamSelection: h.args.player.selected }); h.render();
    assert.ok(h.commands.some(([name, id]) => name === 'setSubtitlesTrack' && id === 'E'));
    assert.ok(h.commands.some(([name, value]) => name === 'setSubtitlesDelay' && value === 500));
    assert.ok(h.commands.some(([name]) => name === 'addExtraSubtitlesTracks'));
});

test('return to the still-loaded source preserves its manual Off choice while rejecting interim callbacks', () => {
    const h = harness(), selectedA = h.args.player.selected;
    h.args.settings = { ...h.args.settings, subtitlesLanguage: 'ara' }; const menuA = h.render(); menuA.onSubtitlesTrackSelected(null);
    h.args.player.selected = { stream: { name: 'B' } }; const mixed = h.render();
    h.args.player.selected = selectedA; h.clear(); h.render();
    assert.deepEqual(h.commands, []);
    mixed.onSubtitlesTrackSelected(track('E', 'ara')); assert.deepEqual(h.commands, []);
});


test('a newly observed engine stream keeps its actual load owner instead of adopting the newest core selection', () => {
    const h = harness(); h.render(); const sourceB = { stream: { name: 'B' } };
    h.args.player.selected = { stream: { name: 'C' } };
    h.updateVideo({ stream: {}, streamSelection: sourceB }); const mixed = h.render(); h.clear();
    mixed.onSubtitlesTrackSelected(track('E', 'ara')); h.events.emit('extraSubtitlesTrackLoaded', track('X', 'ara'));
    assert.deepEqual(h.commands, []); assert.deepEqual(h.saved, []); assert.equal(h.readGuard()(), false);
    h.updateVideo({ stream: {}, streamSelection: h.args.player.selected }); const current = h.render(); h.clear();
    current.onSubtitlesTrackSelected(track('E', 'ara')); assert.equal(h.saved.length, 1);
});

test('unowned engine streams cannot acquire subtitle controls or file-import ownership', async () => {
    const h = harness(); h.args.player.selected = null; h.updateVideo({ streamSelection: null });
    const menu = h.render(); h.clear(); menu.onSubtitlesTrackSelected(track('E', 'ara')); await h.import();
    assert.deepEqual(h.commands, []); assert.deepEqual(h.saved, []); assert.equal(h.readGuard()(), false);
});

test('loaded correction follows the latest committed immutable player state for the owned source', () => {
    const h = harness();
    h.args.player = { ...h.args.player, streamState: { subtitleTrack: { id: 'X', embedded: false, language: 'ara' }, subtitleDelay: 1500 } };
    h.render();
    h.args.player = { ...h.args.player, streamState: { ...h.args.player.streamState, subtitleDelay: 2400 } };
    h.render(); h.clear();
    h.events.emit('extraSubtitlesTrackLoaded', track('X', 'ara'));
    assert.deepEqual(h.commands, [['setSubtitlesDelay', 2400]]);
    assert.deepEqual(h.saved, [{ subtitleTrack: { id: 'X', embedded: false, language: 'ara' }, subtitlesEnabled: true }]);
});

test('aborted same-source renders cannot publish a different saved subtitle correction', () => {
    for (const speculativeTrack of ['X', 'different-file']) {
        const h = harness();
        h.args.player = { ...h.args.player, streamState: { subtitleTrack: { id: 'X', embedded: false, language: 'ara' }, subtitleDelay: 1500 } };
        h.render();
        h.args.player = { ...h.args.player, streamState: { subtitleTrack: { id: speculativeTrack, embedded: false, language: 'ara' }, subtitleDelay: 7000 } };
        h.render({ commit: false }); h.clear();
        h.events.emit('extraSubtitlesTrackLoaded', track('X', 'ara'));
        assert.deepEqual(h.commands, [['setSubtitlesDelay', 1500]], speculativeTrack);
        assert.deepEqual(h.saved, [{ subtitleTrack: { id: 'X', embedded: false, language: 'ara' }, subtitlesEnabled: true }], speculativeTrack);
    }
});

for (const boundary of ['off', 'embedded', 'external', 'stream', 'selection', 'hide-reveal', 'unmount']) {
    test(`a pending local fingerprint cannot select after ${boundary}`, async () => {
        const digest = deferred(), h = harness({ cryptoImpl: { subtle: { digest: () => digest.promise } } });
        const menu = h.render(), operation = h.import();
        if (boundary === 'off') menu.onSubtitlesTrackSelected(null);
        if (boundary === 'embedded') menu.onSubtitlesTrackSelected(track('E', 'ara'));
        if (boundary === 'external') menu.onExtraSubtitlesTrackSelected(track('X', 'ara'));
        if (boundary === 'stream') { h.updateVideo({ stream: {} }); h.render(); }
        if (boundary === 'selection') { h.args.player.selected = { stream: { name: 'Next title' } }; h.render(); }
        if (boundary === 'hide-reveal') { h.hide(); h.reveal(); }
        if (boundary === 'unmount') h.unmount();
        h.clear(); digest.resolve(new Uint8Array(32).buffer); await operation;
        assert.deepEqual(h.commands, []); assert.deepEqual(h.saved, []);
    });
}

test('a newer local import wins when fingerprints complete out of order', async () => {
    const jobs = [], h = harness({ cryptoImpl: { subtle: { digest() { const job = deferred(); jobs.push(job); return job.promise; } } } });
    h.render(); h.clear();
    const older = h.import(), newer = h.import();
    jobs[1].resolve(new Uint8Array(32).fill(2).buffer); await newer;
    jobs[0].resolve(new Uint8Array(32).fill(1).buffer); await older;
    assert.deepEqual(h.commands, [['setExtraSubtitlesTrack', 'LOCAL_0']]);
    assert.deepEqual(h.saved, []);
    h.events.emit('extraSubtitlesTrackLoaded', track('LOCAL_0', 'local', { local: true }));
    assert.equal(h.saved.length, 1); assert.equal(h.saved[0].subtitleTrack.id, 'LOCAL_FILE_SHA256_' + '02'.repeat(32));
});

test('pending fingerprint uses the latest committed same-source import command', async () => {
    const digest = deferred(), h = harness({ cryptoImpl: { subtle: { digest: () => digest.promise } } });
    h.render(); const operation = h.import();
    h.updateVideo({}, { addLocalSubtitles: (name) => h.events.emit('extraSubtitlesTrackAdded', track('LOCAL_9', 'local', { label: name, local: true })) });
    h.render(); h.clear(); digest.resolve(new Uint8Array(32).buffer); await operation;
    assert.deepEqual(h.commands, [['setExtraSubtitlesTrack', 'LOCAL_9']]); assert.deepEqual(h.saved, []);
    h.events.emit('extraSubtitlesTrackLoaded', track('LOCAL_9', 'local', { local: true }));
    assert.equal(h.saved.length, 1);
});

test('an aborted render cannot steal a pending local fingerprint or publish its speculative import command', async () => {
    const digest = deferred(), h = harness({ cryptoImpl: { subtle: { digest: () => digest.promise } } });
    h.render(); const operation = h.import(), speculative = [];
    h.args.player = { ...h.args.player, selected: { stream: { name: 'Speculative' } } };
    h.updateVideo({ stream: {} }, { addLocalSubtitles: (...args) => speculative.push(args) });
    h.render({ commit: false }); h.clear();
    digest.resolve(new Uint8Array(32).buffer); await operation;
    assert.deepEqual(speculative, []); assert.deepEqual(h.commands, [['setExtraSubtitlesTrack', 'LOCAL_0']]);
    assert.deepEqual(h.saved, []);
    h.events.emit('extraSubtitlesTrackLoaded', track('LOCAL_0', 'local', { local: true }));
    assert.equal(h.saved.length, 1);
});

const switchScope = { accountId: 'fixture-account', titleId: 'title', videoId: 'title:1:1', type: 'series' };

for (const choice of [{ mode: 'off' }, { mode: 'language', language: 'ara' }]) {
    test(`pending ${choice.mode} handoff waits for the selected source to own a loaded controller`, () => {
        const h = harness();
        const prior = h.render({ full: true });
        const nextSelection = { stream: { name: 'replacement' } };
        const scope = { ...switchScope, token: subtitleSourceHandoff.start(switchScope, choice) };
        h.args.subtitleSwitch = scope;
        h.args.player.selected = nextSelection;
        h.args.player.streamState = { subtitlesEnabled: false };
        h.args.settings.subtitlesLanguage = 'eng';
        h.clear();
        h.render();
        prior.subtitlesMenuProps.onSubtitlesTrackSelected(track('E', 'ara'));
        assert.deepEqual(h.commands, [], 'old controller cannot act or consume the handoff');
        assert.deepEqual(h.saved, []);
        h.updateVideo({ stream: null, streamSelection: nextSelection });
        h.render();
        assert.deepEqual(h.commands, [], 'an unloaded replacement cannot consume the handoff');
        h.updateVideo({ stream: {}, selectedSubtitlesTrackId: 'new-arabic',
            subtitlesTracks: [track('new-arabic', 'ara')], extraSubtitlesTracks: [] });
        const current = h.render({ full: true });
        assert.deepEqual(plain(current.getSubtitleSwitchPreference()), choice);
        assert.deepEqual(h.commands, choice.mode === 'off'
            ? [['setSubtitlesTrack', null], ['setExtraSubtitlesTrack', null]]
            : [['setSubtitlesTrack', 'new-arabic']]);
        assert.equal(subtitleSourceHandoff.consume(scope.token, scope), null, 'only committed owner consumes once');
        assert.deepEqual(h.saved, [], 'automatic carry does not write another source’s saved state');
        h.unmount();
    });
}

test('an abandoned render cannot consume a source-switch handoff before a committed replacement', () => {
    const h = harness();
    h.render();
    const selected = { stream: { name: 'replacement' } };
    const choice = { mode: 'language', language: 'ara' };
    h.args.subtitleSwitch = { ...switchScope, token: subtitleSourceHandoff.start(switchScope, choice) };
    h.args.player.selected = selected;
    h.args.player.streamState = { subtitlesEnabled: false };
    h.updateVideo({ stream: {}, streamSelection: selected, subtitlesTracks: [track('new-arabic', 'ara')], extraSubtitlesTracks: [] });
    h.clear();
    const abandoned = h.render({ full: true, commit: false });
    assert.equal(abandoned.getSubtitleSwitchPreference(), null);
    assert.deepEqual(h.commands, []);
    const committed = h.render({ full: true });
    assert.deepEqual(plain(committed.getSubtitleSwitchPreference()), choice);
    assert.deepEqual(h.commands, [['setSubtitlesTrack', 'new-arabic']]);
    h.unmount();
});

test('a handoff is valid for exactly one matching account/title/episode and expires', () => {
    let now = 0;
    const handoff = createSubtitleSourceHandoff({ now: () => now });
    const token = handoff.start(switchScope, { mode: 'language', language: 'ara', id: 'old-track' });
    assert.ok(token);
    for (const scope of [{ accountId: 'other' }, { titleId: 'other' }, { videoId: 'title:1:2' }, { type: 'movie' }]) {
        assert.equal(handoff.consume(token, { ...switchScope, ...scope }), null);
    }
    assert.deepEqual(handoff.consume(token, switchScope), { mode: 'language', language: 'ara' });
    assert.equal(handoff.consume(token, switchScope), null);
    const expiring = handoff.start(switchScope, { mode: 'off' });
    now += 300000;
    assert.equal(handoff.consume(expiring, switchScope), null);
});

test('source switch preserves selected Arabic by language across track IDs and late tracks', () => {
    const old = harness();
    old.updateVideo({ selectedExtraSubtitlesTrackId: 'X' });
    const preference = old.render({ full: true }).getSubtitleSwitchPreference();
    assert.deepEqual(plain(preference), { mode: 'language', language: 'ara' });

    const next = harness();
    next.args.subtitleSwitch = { ...switchScope, token: subtitleSourceHandoff.start(switchScope, preference) };
    next.args.settings.subtitlesLanguage = 'eng';
    next.updateVideo({ subtitlesTracks: [], extraSubtitlesTracks: [track('english', 'eng'), track('local', 'ara', { local: true })] });
    next.render();
    assert.deepEqual(next.commands, []);
    next.updateVideo({ extraSubtitlesTracks: [track('english', 'eng'), track('new-arabic', 'ara')] });
    next.render();
    assert.deepEqual(next.commands, [['setExtraSubtitlesTrack', 'new-arabic']]);
    assert.deepEqual(next.saved, []);
});

test('explicit Off stays off and a local file never becomes a remote language preference', () => {
    const old = harness();
    const first = old.render({ full: true });
    first.subtitlesMenuProps.onSubtitlesTrackSelected(null);
    assert.deepEqual(plain(first.getSubtitleSwitchPreference()), { mode: 'off' });

    const next = harness();
    next.args.subtitleSwitch = { ...switchScope, token: subtitleSourceHandoff.start(switchScope, first.getSubtitleSwitchPreference()) };
    next.args.settings.subtitlesLanguage = 'eng';
    next.updateVideo({ selectedSubtitlesTrackId: 'english', subtitlesTracks: [track('english', 'eng')] });
    const nextView = next.render({ full: true });
    assert.deepEqual(next.commands, [['setSubtitlesTrack', null], ['setExtraSubtitlesTrack', null]]);
    assert.deepEqual(next.saved, []);
    assert.deepEqual(plain(nextView.getSubtitleSwitchPreference()), { mode: 'off' });
    nextView.subtitlesMenuProps.onSubtitlesTrackSelected(track('english', 'eng'));
    assert.deepEqual(next.commands.at(-1), ['setSubtitlesTrack', 'english']);

    const local = harness();
    local.updateVideo({ selectedExtraSubtitlesTrackId: 'private', extraSubtitlesTracks: [track('private', 'ara', { local: true })] });
    assert.deepEqual(plain(local.render({ full: true }).getSubtitleSwitchPreference()), { mode: 'off' });
});

test('carried language overrides the destination source’s saved Off until a new explicit choice', () => {
    const next = harness();
    const preference = { mode: 'language', language: 'ara' };
    next.args.subtitleSwitch = { ...switchScope, token: subtitleSourceHandoff.start(switchScope, preference) };
    next.args.player.streamState = { subtitlesEnabled: false };
    next.args.settings.subtitlesLanguage = 'eng';
    next.updateVideo({ subtitlesTracks: [], extraSubtitlesTracks: [track('english', 'eng')] });
    const waiting = next.render({ full: true });
    assert.deepEqual(next.commands, []);
    assert.deepEqual(plain(waiting.getSubtitleSwitchPreference()), preference);

    next.updateVideo({ extraSubtitlesTracks: [track('english', 'eng'), track('new-arabic', 'ara')] });
    const loaded = next.render({ full: true });
    assert.deepEqual(next.commands, [['setExtraSubtitlesTrack', 'new-arabic']]);
    assert.deepEqual(plain(loaded.getSubtitleSwitchPreference()), preference);

    loaded.subtitlesMenuProps.onExtraSubtitlesTrackSelected(null);
    assert.deepEqual(plain(loaded.getSubtitleSwitchPreference()), { mode: 'off' });
    assert.deepEqual(next.saved, [{ subtitlesEnabled: false }]);
});
