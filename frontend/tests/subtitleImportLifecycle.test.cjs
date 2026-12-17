const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { EventEmitter } = require('node:events');
const { createHash, webcrypto } = require('node:crypto');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { createInstance } = require('i18next');
const { interfaceI18nOptions, syncInterfaceLanguage, applyInterfaceDocument } = require('../src/common/interfaceLanguage');
const { harness: createSubtitleRuntime, response, srt, tick } = require('./helpers/remoteSubtitleHarness.cjs');

function load(relative, mocks = {}, browser = {}) {
    const filename = path.resolve(__dirname, '../src', relative);
    const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true },
        reportDiagnostics: true, fileName: filename,
    });
    assert.equal(result.diagnostics.filter((entry) => entry.category === ts.DiagnosticCategory.Error).length, 0);
    const module = { exports: {} };
    vm.runInNewContext(result.outputText, { module, exports: module.exports, performance, Buffer, TextDecoder, ...browser,
        document: { addEventListener() {}, removeEventListener() {} }, window: { addEventListener() {}, removeEventListener() {} },
        require(name) {
            if (Object.hasOwn(mocks, name)) return mocks[name];
            if (name.startsWith('.')) {
                const target = path.resolve(path.dirname(filename), name);
                return fs.existsSync(target + '.ts') ? load(path.relative(path.resolve(__dirname, '../src'), target + '.ts'), mocks, browser) : require(target);
            }
            return require(name);
        },
    }, { filename });
    return module.exports;
}

const languages = load('common/languages.ts');
const plain = (value) => JSON.parse(JSON.stringify(value));
const noop = () => {};
const originalSrt = () => new TextEncoder().encode('1\n00:00:00,000 --> 00:00:01,000\nOriginal fixture').buffer;
const differentSrt = () => new TextEncoder().encode('1\n00:00:00,000 --> 00:00:01,000\nDifferent fixture').buffer;
const fingerprint = (buffer) => 'LOCAL_FILE_SHA256_' + createHash('sha256').update(new Uint8Array(buffer)).digest('hex');
const deferred = () => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
};
const { createFileDropReader } = load('common/FileDrop/FileDrop.tsx', {
    './styles.less': {}, 'stremio/common/CONSTANTS': require('../src/common/CONSTANTS'),
});

function harness({ language = 'eng', interfaceLanguage = 'en', settings = null, translate = (value) => value, emitLocal = true, immutablePlayer = false, cryptoImpl = webcrypto, runtime = null } = {}) {
    const slots = [], effects = [], cleanups = new Map(), notices = [], selections = [], saved = [];
    let cursor = 0, result, drop, localCount = 0, accountId = 'fixture-account';
    let chooserSubscriptions = [];
    const chooserReader = createFileDropReader(() => chooserSubscriptions);
    const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => value === b[index]);
    const react = {
        useRef(value) { const index = cursor++; return slots[index] ??= { current: value }; },
        useMemo(fn, deps) { const index = cursor++; if (!slots[index] || !same(slots[index].deps, deps)) slots[index] = { deps, value: fn() }; return slots[index].value; },
        useCallback(fn, deps) { return react.useMemo(() => fn, deps); },
        useEffect(fn, deps) {
            const index = cursor++;
            if (!slots[index] || !same(slots[index], deps)) {
                slots[index] = deps;
                effects.push(() => { cleanups.get(index)?.(); cleanups.set(index, fn()); });
            }
        },
    };
    react.useLayoutEffect = react.useEffect;
    const events = new EventEmitter();
    const video = {
        state: { stream: {}, subtitlesTracks: [], extraSubtitlesTracks: [], selectedSubtitlesTrackId: null,
            selectedExtraSubtitlesTrackId: null, subtitlesSize: 100, subtitlesOffset: 0, extraSubtitlesDelay: 0 }, events,
        setSubtitlesTrack(id) { video.state.selectedSubtitlesTrackId = id; },
        setExtraSubtitlesTrack(id) {
            video.state.selectedExtraSubtitlesTrackId = id; selections.push(id);
            // The lightweight adapter reports successful local loads explicitly,
            // matching the real wrapper's commit event rather than trackAdded.
            const track = video.state.extraSubtitlesTracks.find((entry) => entry.id === id);
            if (!runtime && track?.local) events.emit('extraSubtitlesTrackLoaded', track);
        },
        setSubtitlesDelay(value) { if (video.state.selectedExtraSubtitlesTrackId !== null) video.state.extraSubtitlesDelay = value; }, setSubtitlesSize: noop, setSubtitlesOffset: noop, setSubtitlesTextColor: noop,
        setSubtitlesBackgroundColor: noop, setSubtitlesOutlineColor: noop, addExtraSubtitlesTracks: noop,
        addLocalSubtitles(filename, buffer) {
            const track = { id: `LOCAL_${localCount++}`, label: filename, lang: 'local', local: true, buffer: structuredClone(buffer) };
            video.state.extraSubtitlesTracks = [...video.state.extraSubtitlesTracks, track];
            if (emitLocal) events.emit('extraSubtitlesTrackAdded', track);
        },
    };
    let detachRuntime = noop;
    if (runtime) {
        // Match useVideo's command/event boundary while keeping its save callback
        // in this hook harness. IDs, load state and loaded events come from the
        // installed wrapper, including failed replacements that leave A active.
        Object.assign(video.state, runtime.state);
        let attached = true;
        const update = (name, value) => { if (attached) video.state = { ...video.state, [name]: value }; };
        const forward = new Map(['extraSubtitlesTrackAdded', 'extraSubtitlesTrackLoaded']
            .map((name) => [name, (track) => { if (attached) events.emit(name, track); }]));
        runtime.player.on('propChanged', update);
        for (const [name, listener] of forward) runtime.player.on(name, listener);
        video.setSubtitlesTrack = (id) => runtime.set('selectedSubtitlesTrackId', id);
        video.setExtraSubtitlesTrack = (id) => { selections.push(id); runtime.select(id); };
        video.setSubtitlesDelay = (value) => runtime.set('extraSubtitlesDelay', value);
        video.addExtraSubtitlesTracks = (tracks) => runtime.command('addExtraSubtitlesTracks', { tracks });
        video.addLocalSubtitles = (filename, buffer) => runtime.command('addLocalSubtitles', { filename, buffer });
        // The wrapper exposes on/dispatch; destroy removes its own listeners.
        detachRuntime = () => { attached = false; };
    }
    // Keep show-call history separate from the visible queue, like ToastProvider.
    const activeNotices = new Map();
    const toast = {
        show(value) {
            const id = notices.push(value);
            activeNotices.set(id, value);
            return id;
        },
        remove(id) { activeNotices.delete(id); },
    }, t = translate;
    const common = { languages, CONSTANTS: require('../src/common/CONSTANTS'),
        useInterval: () => ({ start: noop, cancel: noop }), useTimeout: () => ({ start: noop, cancel: noop }),
        useToast: () => toast, useFileDrop: () => ({ read: chooserReader.read }),
        useFileDropListener: (types, listener, options) => {
            if (drop?.listener !== listener || drop?.options !== options) {
                chooserSubscriptions = types.map(type => ({ type, listener, options }));
            }
            drop = { types, listener, options };
        },
        useShortcut: (name, callback) => { if (name === 'toggleSubtitles') common.toggleSubtitles = callback; }, getKeyboardShortcutKeys: () => [],
    };
    const useSubtitles = load('routes/Player/useSubtitles.ts', {
        react, 'stremio/common': common, 'react-i18next': { useTranslation: () => ({ t }) },
        'stremio/core/accountStorage': { getActiveAccountId: () => accountId },
    }, { crypto: cryptoImpl }).default;
    const args = { player: { selected: { stream: {} }, subtitles: [], streamState: {} }, video,
        settings: settings ?? { subtitlesLanguage: language, interfaceLanguage },
        streamStateChanged: (value) => { saved.push(plain(value)); const streamState = { ...args.player.streamState, ...value }; if (immutablePlayer) args.player = { ...args.player, streamState }; else args.player.streamState = streamState; },
        menusOpen: false, closeMenus: noop, closeSubtitlesMenu: noop, toggleSubtitlesMenu: noop };
    video.state.streamSelection = args.player.selected;
    const render = () => { cursor = 0; result = useSubtitles(args); effects.splice(0).forEach((effect) => effect()); return result; };
    render();
    return { args, video, events, notices, activeNotices, saved, selections, render,
        setAccount: value => { accountId = value; },
        enablePicker: () => { video.state.manifest = { commands: ['addLocalSubtitles'] }; return render(); },
        readGuard: () => drop.options.captureReadGuard(),
        readError: (reason) => drop.options.onError(reason),
        maximum: () => drop.options.maxBytes,
        import: (name = 'fixture.srt', buffer = originalSrt()) => drop.listener({ name }, buffer),
        off: () => result.subtitlesMenuProps.onExtraSubtitlesTrackSelected(null),
        select: (track) => result.subtitlesMenuProps.onExtraSubtitlesTrackSelected(track),
        toggle: () => common.toggleSubtitles(),
        fileReader: () => {
            const imports = [];
            const subscriptions = drop.types.map((type) => ({ type, options: drop.options,
                listener: (...args) => { imports.push(drop.listener(...args)); } }));
            return { imports, ...createFileDropReader(() => subscriptions) };
        },
        unmount: () => { for (const cleanup of cleanups.values()) cleanup?.(); detachRuntime(); },
    };
}

test('local import is a remembered manual choice and survives preferred provider arrival', async () => {
    const h = harness();
    await h.import(); h.render();
    assert.equal(h.video.state.selectedExtraSubtitlesTrackId, 'LOCAL_0');
    assert.deepEqual(h.saved, [{ subtitleTrack: { id: fingerprint(originalSrt()), embedded: false, language: 'local' }, subtitlesEnabled: true }]);
    h.video.state.extraSubtitlesTracks = [...h.video.state.extraSubtitlesTracks, { id: 'late-eng', lang: 'eng' }];
    h.render();
    assert.equal(h.video.state.selectedExtraSubtitlesTrackId, 'LOCAL_0');
    assert.deepEqual(h.selections, ['LOCAL_0']);
});

test('newer local selection wins and Off is not undone by late local events or provider arrivals', async () => {
    const h = harness();
    await h.import('first.srt'); h.render(); await h.import('second.srt'); h.render();
    assert.equal(h.video.state.selectedExtraSubtitlesTrackId, 'LOCAL_1');
    h.off(); h.render();
    h.events.emit('extraSubtitlesTrackAdded', { id: 'late-local', label: 'first.srt', lang: 'local', local: true });
    h.video.state.extraSubtitlesTracks = [...h.video.state.extraSubtitlesTracks, { id: 'late-eng', lang: 'eng' }];
    h.render();
    assert.equal(h.video.state.selectedExtraSubtitlesTrackId, null);
    assert.deepEqual(h.saved.at(-1), { subtitlesEnabled: false });
});

test('pending file reads are cancelled by Off, another manual selection, stream and title changes', () => {
    for (const change of ['off', 'selection', 'stream', 'title']) {
        const h = harness();
        const valid = h.readGuard();
        assert.equal(valid(), true);
        if (change === 'off') h.off();
        if (change === 'selection') {
            const chosen = { id: 'chosen', lang: 'ara' };
            h.video.state.extraSubtitlesTracks = [chosen]; h.render(); h.select(chosen);
        }
        if (change === 'stream') h.video.state.stream = {};
        if (change === 'title') h.args.player.selected = { stream: { name: 'new title' } };
        h.render();
        assert.equal(valid(), false, change);
    }
});

test('new stream clears the manual lock and follows its own preference', async () => {
    const h = harness(); await h.import(); h.render();
    h.args.player.streamState = {};
    h.video.state.stream = {};
    h.video.state.selectedExtraSubtitlesTrackId = null;
    h.video.state.extraSubtitlesTracks = [{ id: 'next-eng', lang: 'eng' }];
    h.render();
    assert.equal(h.video.state.selectedExtraSubtitlesTrackId, 'next-eng');
});

test('explicit import can enable subtitles when global preference is Off without changing settings', async () => {
    const h = harness({ language: null }); await h.import(); h.render();
    assert.equal(h.video.state.selectedExtraSubtitlesTrackId, 'LOCAL_0');
    assert.equal(h.args.settings.subtitlesLanguage, null);
    assert.equal(h.saved.at(-1).subtitlesEnabled, true);
});

test('failed reads and size errors preserve existing captions and provide English feedback for legacy locales', async () => {
    for (const interfaceLanguage of ['en', 'ar-SA', 'ar-AR']) {
        const h = harness({ interfaceLanguage }); await h.import(); h.render();
        const before = JSON.stringify(h.saved), noticesBefore = h.notices.length;
        h.readError('too-large'); h.readError('read-failed');
        assert.equal(h.maximum(), 2 * 1024 * 1024);
        assert.equal(h.video.state.selectedExtraSubtitlesTrackId, 'LOCAL_0');
        assert.equal(JSON.stringify(h.saved), before);
        assert.equal(h.notices.length, noticesBefore + 2);
        assert.match(h.notices[noticesBefore].message, /2 MiB/);
        assert.match(h.notices[noticesBefore + 1].message, /could not be read/);
        assert.equal(h.args.settings.interfaceLanguage, interfaceLanguage);
    }
});

for (const savedLocale of ['en-US', 'ar-AR']) {
    for (const reason of ['too-large', 'read-failed']) {
        test(`local subtitle feedback uses the English UI: ${savedLocale}, ${reason}`, async () => {
            const i18n = createInstance();
            await i18n.init(interfaceI18nOptions);
            await syncInterfaceLanguage(i18n);
            const document = { documentElement: { lang: '', dir: '' } };
            applyInterfaceDocument(document);
            assert.equal(i18n.language, 'en-US');
            assert.deepEqual(document.documentElement, { lang: 'en', dir: 'ltr' });
            const rawProfile = { auth: null, settings: { interfaceLanguage: savedLocale, subtitlesLanguage: 'ara', audioLanguage: 'ara' } };
            const before = JSON.stringify(rawProfile);
            const profile = load('common/useProfile.js', {
                'stremio/common/useModelState': ({ map }) => map({ profile: rawProfile }),
            })();
            assert.equal(profile.settings.interfaceLanguage, savedLocale);
            const h = harness({ settings: profile.settings, translate: i18n.t.bind(i18n) });
            try {
                h.video.state.subtitlesTracks = [{ id: 'arabic', lang: 'ara' }]; h.render();
                assert.equal(h.video.state.selectedSubtitlesTrackId, 'arabic');
                const reader = h.fileReader();
                const parts = reason === 'too-large' ? ['1\n', new Uint8Array(2 * 1024 * 1024)]
                    : ['1\n00:00:00,000 --> 00:00:01,000\nFixture'];
                const file = new File(parts, 'fixture.srt', { type: 'application/x-subrip' });
                file.arrayBuffer = async () => {
                    if (reason === 'too-large') assert.fail('the reader must reject the size before reading');
                    throw Error('Synthetic read failure');
                };
                await reader.read(file);
                assert.equal(reader.imports.length, 0);
                assert.equal(h.notices.length, 1);
                assert.equal(h.notices[0].title, i18n.t('ERROR'));
                const expected = reason === 'too-large' ? 'The subtitle file must be 2 MiB or smaller.'
                    : 'The subtitle file could not be read. Try choosing it again.';
                const ToastItem = load('common/Toast/ToastItem/ToastItem.js', {
                    react: React, 'react-i18next': { useTranslation: () => ({ t: i18n.t.bind(i18n) }) },
                    'stremio/components': { Button: ({ children, ...props }) => React.createElement('button', props, children) },
                    '@stremio/stremio-icons/react': { default: () => null },
                    './styles': {},
                });
                const html = renderToStaticMarkup(React.createElement(ToastItem, h.notices[0]));
                assert.equal(h.notices[0].message, expected);
                assert.ok(html.includes(expected), 'actual ToastItem renders the English error body');
                assert.doesNotMatch(html, /[\u0600-\u06ff]/);
                assert.equal(h.video.state.selectedSubtitlesTrackId, 'arabic');
                assert.equal(h.args.settings.subtitlesLanguage, 'ara');
                assert.equal(h.args.settings.audioLanguage, 'ara');
                assert.equal(JSON.stringify(rawProfile), before);
                assert.deepEqual(h.saved, []);
            } finally { h.unmount(); }
        });
    }
}

test('unsupported delayed engine events cannot claim an import after the command returns or unmount', async () => {
    const h = harness({ emitLocal: false });
    await h.import();
    h.events.emit('extraSubtitlesTrackAdded', h.video.state.extraSubtitlesTracks[0]);
    assert.equal(h.video.state.selectedExtraSubtitlesTrackId, null);
    assert.deepEqual(h.saved, []);
    h.unmount();
    assert.equal(h.events.listenerCount('extraSubtitlesTrackAdded'), 0);
    assert.equal(h.events.listenerCount('extraSubtitlesTrackLoaded'), 0);
});

test('no active stream accepts no local import', async () => {
    const h = harness(); h.video.state.stream = null; h.render();
    assert.equal(h.readGuard()(), false);
    await h.import();
    assert.equal(h.video.state.extraSubtitlesTracks.length, 0);
    assert.deepEqual(h.saved, []);
});

test('remote manual selection is remembered only after successful load and stale events cannot write after unmount', () => {
    const h = harness(); const track = { id: 'remote', lang: 'ara', origin: 'FIXTURE' };
    h.video.state.extraSubtitlesTracks = [track]; h.render(); h.select(track);
    assert.deepEqual(h.saved, []);
    h.video.state.extraSubtitlesLoadState = { id: track.id, status: 'failed', reason: 'timeout', previousActive: false }; h.render();
    assert.deepEqual(h.saved, []);
    h.events.emit('extraSubtitlesTrackLoaded', track);
    assert.deepEqual(h.saved, [{ subtitleTrack: { id: 'remote', embedded: false, language: 'ara' }, subtitlesEnabled: true }]);
    h.unmount(); h.events.emit('extraSubtitlesTrackLoaded', { ...track, id: 'late' }); assert.equal(h.saved.length, 1);
});
test('Retry targets only current failed selection; no retry while pending or after failure clears', () => {
    const h = harness(), retried = []; h.video.retryExtraSubtitlesTrack = (id, requestId) => retried.push([id, requestId]);
    h.video.state.extraSubtitlesLoadState = { id: 'remote', requestId: 123, status: 'failed', reason: 'network', previousActive: false };
    const pendingRead = h.readGuard(); assert.equal(pendingRead(), true); h.render().subtitlesMenuProps.onRetryExtraSubtitles(); assert.equal(pendingRead(), false);
    h.video.state.extraSubtitlesLoadState = { id: 'remote', status: 'loading', reason: null, previousActive: false }; h.render().subtitlesMenuProps.onRetryExtraSubtitles();
    h.video.state.extraSubtitlesLoadState = null; h.render().subtitlesMenuProps.onRetryExtraSubtitles(); assert.deepEqual(retried, [['remote', 123]]); h.unmount();
});

test('a stale rendered Retry callback cannot target a later stream that reuses the failed ID', () => {
    const h = harness(), calls = []; h.video.retryExtraSubtitlesTrack = (id, token) => calls.push([id, token]);
    h.video.state.extraSubtitlesLoadState = { id: 'reused', requestId: 11, status: 'failed', reason: 'timeout', previousActive: false };
    const oldRetry = h.render().subtitlesMenuProps.onRetryExtraSubtitles;
    h.video.state.stream = {}; h.video.state.extraSubtitlesLoadState = { id: 'reused', requestId: 22, status: 'failed', reason: 'timeout', previousActive: false };
    const currentRetry = h.render().subtitlesMenuProps.onRetryExtraSubtitles; const pendingRead = h.readGuard();
    oldRetry(); assert.deepEqual(calls, []); assert.equal(pendingRead(), true);
    currentRetry(); assert.deepEqual(calls, [['reused', 22]]); assert.equal(pendingRead(), false); h.unmount();
});


test('saved correction is restored after asynchronous loading resets the same track delay', () => {
    const h = harness(); const track = { id: 'A', lang: 'eng' };
    h.args.player.streamState = { subtitleTrack: { id: 'A', embedded: false, language: 'eng' }, subtitlesEnabled: true, subtitleDelay: 1500 };
    h.video.state.extraSubtitlesTracks = [track]; h.render();
    h.video.state.extraSubtitlesDelay = 0;
    h.events.emit('extraSubtitlesTrackLoaded', track);
    assert.equal(h.video.state.extraSubtitlesDelay, 1500);
});

test('switching subtitle files clears the previous files timing correction', () => {
    const h = harness(); const first = { id: 'A', lang: 'eng' }, second = { id: 'B', lang: 'eng' };
    h.args.player.streamState = { subtitleTrack: { id: 'A', embedded: false, language: 'eng' }, subtitlesEnabled: true, subtitleDelay: 1500 };
    h.video.state.extraSubtitlesTracks = [first, second]; h.render();
    h.select(second); h.video.state.extraSubtitlesDelay = 0; h.events.emit('extraSubtitlesTrackLoaded', second); h.render();
    assert.equal(h.video.state.extraSubtitlesDelay, 0);
    assert.equal(h.args.player.streamState.subtitleDelay, 0);
});

test('failed replacement keeps current track correction until a new track commits', () => {
    const h = harness(); const first = { id: 'A', lang: 'eng' };
    h.args.player.streamState = { subtitleTrack: { id: 'A', embedded: false, language: 'eng' }, subtitlesEnabled: true, subtitleDelay: -500 };
    h.video.state.extraSubtitlesTracks = [first]; h.render();
    h.video.state.extraSubtitlesLoadState = { status: 'failed', id: 'B', requestId: 2 }; h.render();
    assert.equal(h.args.player.streamState.subtitleTrack.id, 'A');
    assert.equal(h.video.state.extraSubtitlesDelay, -500);
});

for (const failure of ['network', 'timeout']) test(`local A keeps its identity and saves +2000 after B ${failure} failure in the actual wrapper`, async (t) => {
    for (const immutablePlayer of [false, true]) {
        const runtime = createSubtitleRuntime();
        const h = harness({ immutablePlayer, runtime });
        t.after(() => { h.unmount(); runtime.dispose(); });
        await h.import('local-A.srt'); h.render(); await tick(); h.render();
        const localA = h.video.state.extraSubtitlesTracks.find((track) => track.local);
        assert.equal(localA.id, 'LOCAL_0', 'the wrapper generates the local engine ID');
        const savedTrack = { id: fingerprint(originalSrt()), embedded: false, language: 'local' };
        assert.deepEqual(plain(h.args.player.streamState.subtitleTrack), savedTrack);
        h.render().subtitlesMenuProps.onExtraSubtitlesDelayChanged(1500); h.render();
        runtime.base.emit('propChanged', 'time', 2250); runtime.render();
        assert.equal(runtime.text(), 'Original fixture');
        const beforeB = plain(h.args.player.streamState), writesBeforeB = h.saved.length;

        runtime.add('B', { lang: 'ara' }); h.render();
        h.select(h.video.state.extraSubtitlesTracks.find((track) => track.id === 'B'));
        h.render(); await tick();
        const pendingB = runtime.requests.at(-1);
        assert.equal(h.video.state.extraSubtitlesLoadState.id, 'B');
        assert.equal(h.video.state.extraSubtitlesLoadState.status, 'loading');
        assert.equal(h.video.state.extraSubtitlesLoadState.previousActive, true);
        assert.equal(h.video.state.selectedExtraSubtitlesTrackId, localA.id);
        assert.equal(h.video.state.extraSubtitlesDelay, 1500);
        assert.deepEqual(plain(h.args.player.streamState), beforeB);
        if (failure === 'network') pendingB.reject(new Error('Synthetic fixture failure'));
        else runtime.advance(15000);
        await tick(); h.render();
        assert.equal(h.video.state.extraSubtitlesLoadState.status, 'failed');
        assert.equal(h.video.state.extraSubtitlesLoadState.reason, failure);
        assert.equal(h.video.state.extraSubtitlesLoadState.previousActive, true);
        assert.equal(h.video.state.selectedExtraSubtitlesTrackId, localA.id);
        assert.equal(h.video.state.extraSubtitlesDelay, 1500);
        assert.equal(runtime.text(), 'Original fixture');
        assert.deepEqual(plain(h.args.player.streamState), beforeB);
        assert.equal(h.saved.length, writesBeforeB, 'a failed replacement cannot save B');

        h.render().subtitlesMenuProps.onExtraSubtitlesDelayChanged(2000); h.render();
        const savedAfterEdit = plain(h.args.player.streamState), writesAfterEdit = h.saved.length;
        assert.deepEqual(savedAfterEdit, { subtitleTrack: savedTrack, subtitlesEnabled: true, subtitleDelay: 2000 });
        assert.deepEqual(h.saved.at(-1), { subtitleDelay: 2000 });
        assert.equal(h.video.state.extraSubtitlesDelay, 2000);
        assert.equal(runtime.text(), 'Original fixture');
        if (failure === 'timeout') {
            assert.equal(pendingB.options.signal.aborted, true);
            const lateB = response(srt('Late B must never replace A'));
            pendingB.resolve(lateB); await tick(); h.render();
            assert.equal(lateB.state.reads, 0, 'an expired B response is never consumed');
            assert.ok(lateB.state.cancelled);
        }
        assert.equal(h.video.state.selectedExtraSubtitlesTrackId, localA.id);
        assert.equal(h.video.state.extraSubtitlesDelay, 2000);
        assert.equal(runtime.text(), 'Original fixture');
        assert.deepEqual(runtime.loaded, [localA.id], 'only A emits a successful load');
        assert.deepEqual(plain(h.args.player.streamState), savedAfterEdit);
        assert.equal(h.saved.length, writesAfterEdit);

        // Resolve the saved fingerprint back to A after Off and restore the new
        // correction after the wrapper's real asynchronous delay reset/load.
        h.off(); h.render(); h.toggle(); h.render(); await tick(); h.render();
        assert.equal(h.video.state.selectedExtraSubtitlesTrackId, localA.id);
        assert.equal(h.video.state.extraSubtitlesDelay, 2000);
        assert.deepEqual(plain(h.args.player.streamState.subtitleTrack), savedTrack);
        assert.equal(h.args.player.streamState.subtitleDelay, 2000);
        assert.equal(runtime.text(), 'Original fixture');
        assert.equal(runtime.errors.length, 0);
        assert.equal(runtime.timers.size, 0);
    }
});


test('delay restoration follows immutable player renders and resets on a new title', () => {
    const h = harness({ immutablePlayer: true }); const first = { id: 'shared-id', lang: 'eng' };
    h.args.player = { ...h.args.player, streamState: { subtitleTrack: { id: first.id, embedded: false, language: 'eng' }, subtitlesEnabled: true, subtitleDelay: 2500 } };
    h.video.state.extraSubtitlesTracks = [first]; h.render();
    h.video.state.extraSubtitlesDelay = 0; h.events.emit('extraSubtitlesTrackLoaded', first);
    assert.equal(h.video.state.extraSubtitlesDelay, 2500); h.render();
    h.args.player = { ...h.args.player, selected: { stream: { title: 'new-title' } }, streamState: {} };
    h.video.state.stream = {}; h.video.state.streamSelection = h.args.player.selected;
    h.video.state.selectedExtraSubtitlesTrackId = null; h.render();
    h.events.emit('extraSubtitlesTrackLoaded', first); h.render();
    assert.equal(h.video.state.extraSubtitlesDelay, 0);
    assert.equal(h.args.player.streamState.subtitleDelay, undefined);
});

test('reused local engine IDs cannot restore a different file correction after hook recreation', async () => {
    const original = harness(); await original.import('original-cut.srt'); original.render();
    original.render().subtitlesMenuProps.onExtraSubtitlesDelayChanged(1500);
    const restored = plain(original.args.player.streamState);
    const replacement = harness(); replacement.args.player.streamState = restored; replacement.render();
    await replacement.import('different-cut.srt', differentSrt());
    replacement.render();
    assert.equal(replacement.video.state.extraSubtitlesTracks[0].id, 'LOCAL_0');
    replacement.video.state.extraSubtitlesDelay = 0;
    replacement.events.emit('extraSubtitlesTrackLoaded', replacement.video.state.extraSubtitlesTracks[0]);
    assert.equal(replacement.video.state.extraSubtitlesDelay, 0);
    assert.equal(replacement.args.player.streamState.subtitleDelay, 0);
});

test('the same subtitle bytes restore their correction despite a renamed file and different engine ID', async () => {
    for (const immutablePlayer of [false, true]) {
        const original = harness({ immutablePlayer }); await original.import('original-cut.srt'); original.render();
        original.render().subtitlesMenuProps.onExtraSubtitlesDelayChanged(1500);
        const replacement = harness({ immutablePlayer });
        replacement.video.addLocalSubtitles('already-present.srt', differentSrt());
        replacement.args.player = { ...replacement.args.player, streamState: plain(original.args.player.streamState) };
        replacement.render();
        assert.equal(replacement.video.state.selectedExtraSubtitlesTrackId, null, 'local source marker is not a language fallback');
        await replacement.import('renamed-copy.srt'); replacement.render();
        assert.equal(replacement.video.state.selectedExtraSubtitlesTrackId, 'LOCAL_1');
        replacement.video.state.extraSubtitlesDelay = 0;
        replacement.events.emit('extraSubtitlesTrackLoaded', replacement.video.state.extraSubtitlesTracks[1]);
        assert.equal(replacement.video.state.extraSubtitlesDelay, 1500);
        assert.equal(replacement.args.player.streamState.subtitleTrack.id, fingerprint(originalSrt()));
        assert.deepEqual(Object.keys(replacement.args.player.streamState.subtitleTrack).sort(), ['embedded', 'id', 'language']);
    }
});

test('a filename collision does not make different subtitle bytes inherit a correction', async () => {
    const original = harness(); await original.import('captions.srt'); original.render();
    original.render().subtitlesMenuProps.onExtraSubtitlesDelayChanged(1500);
    const replacement = harness(); replacement.args.player.streamState = plain(original.args.player.streamState); replacement.render();
    await replacement.import('captions.srt', differentSrt()); replacement.render();
    replacement.video.state.extraSubtitlesDelay = 0;
    replacement.events.emit('extraSubtitlesTrackLoaded', replacement.video.state.extraSubtitlesTracks[0]);
    assert.equal(replacement.video.state.extraSubtitlesDelay, 0);
    assert.equal(replacement.args.player.streamState.subtitleTrack.id, fingerprint(differentSrt()));
    assert.notEqual(replacement.args.player.streamState.subtitleTrack.id, original.args.player.streamState.subtitleTrack.id);
});

test('Off then toggle resolves the remembered local identity back to its engine ID and keeps its correction', async () => {
    for (const immutablePlayer of [false, true]) {
        const h = harness({ immutablePlayer }); h.video.addLocalSubtitles('unselected.srt', differentSrt());
        await h.import(); h.render();
        h.render().subtitlesMenuProps.onExtraSubtitlesDelayChanged(1500); h.render();
        h.off(); h.render(); h.selections.length = 0; h.toggle(); h.render();
        assert.deepEqual(h.selections, ['LOCAL_1']);
        h.video.state.extraSubtitlesDelay = 0;
        h.events.emit('extraSubtitlesTrackLoaded', h.video.state.extraSubtitlesTracks[1]);
        assert.equal(h.video.state.extraSubtitlesDelay, 1500);
        assert.equal(h.args.player.streamState.subtitleTrack.id, fingerprint(originalSrt()));
    }
});

test('legacy LOCAL_N state is replaced without trusting its old correction', async () => {
    const h = harness(); h.args.player.streamState = {
        subtitleTrack: { id: 'LOCAL_0', embedded: false, language: 'local' }, subtitlesEnabled: true, subtitleDelay: 1500,
    }; h.render(); await h.import(); h.render();
    h.video.state.extraSubtitlesDelay = 0; h.events.emit('extraSubtitlesTrackLoaded', h.video.state.extraSubtitlesTracks[0]);
    assert.equal(h.video.state.extraSubtitlesDelay, 0);
    assert.equal(h.args.player.streamState.subtitleDelay, 0);
    assert.equal(h.args.player.streamState.subtitleTrack.id, fingerprint(originalSrt()));
});

test('identity fingerprints the prepared bytes supplied to the engine after Arabic legacy decoding', async () => {
    const prefix = new TextEncoder().encode('1\n00:00:00,000 --> 00:00:01,000\n');
    const legacy = new Uint8Array([...prefix, 0xc7]).buffer;
    const original = harness({ language: 'ara' }); await original.import('arabic.srt', legacy); original.render();
    const prepared = original.video.state.extraSubtitlesTracks[0].buffer;
    assert.notEqual(fingerprint(legacy), fingerprint(prepared));
    assert.equal(original.args.player.streamState.subtitleTrack.id, fingerprint(prepared));
    original.render().subtitlesMenuProps.onExtraSubtitlesDelayChanged(1500);
    const replacement = harness(); replacement.args.player.streamState = plain(original.args.player.streamState); replacement.render();
    await replacement.import('unicode-copy.srt', prepared); replacement.render();
    replacement.video.state.extraSubtitlesDelay = 0;
    replacement.events.emit('extraSubtitlesTrackLoaded', replacement.video.state.extraSubtitlesTracks[0]);
    assert.equal(replacement.video.state.extraSubtitlesDelay, 1500);
});

test('missing or rejected WebCrypto permits import with a transient correction identity', async () => {
    for (const cryptoImpl of [null, { subtle: { digest: async () => { throw Error('Unavailable'); } } }]) {
        const original = harness({ cryptoImpl }); await original.import(); original.render();
        assert.match(original.args.player.streamState.subtitleTrack.id, /^LOCAL_FILE_TRANSIENT_/);
        original.render().subtitlesMenuProps.onExtraSubtitlesDelayChanged(1500); original.render();
        original.off(); original.render(); original.toggle(); original.render();
        original.video.state.extraSubtitlesDelay = 0;
        original.events.emit('extraSubtitlesTrackLoaded', original.video.state.extraSubtitlesTracks[0]);
        assert.equal(original.video.state.extraSubtitlesDelay, 1500, 'same-session controls keep their correction');
        const replacement = harness({ cryptoImpl }); replacement.args.player.streamState = plain(original.args.player.streamState); replacement.render();
        await replacement.import(); replacement.render();
        replacement.video.state.extraSubtitlesDelay = 0;
        replacement.events.emit('extraSubtitlesTrackLoaded', replacement.video.state.extraSubtitlesTracks[0]);
        assert.equal(replacement.video.state.extraSubtitlesDelay, 0, 'a transient identity cannot restore across sessions');
        assert.notEqual(replacement.args.player.streamState.subtitleTrack.id, original.args.player.streamState.subtitleTrack.id);
    }
});

test('a newer real file read cancels an older pending digest without invalidating the newer read', async () => {
    const digests = [];
    const h = harness({ cryptoImpl: { subtle: { digest() { const job = deferred(); digests.push(job); return job.promise; } } } });
    const reader = h.fileReader();
    const file = (name, buffer) => ({ name, type: 'application/x-subrip', size: buffer.byteLength, arrayBuffer: async () => buffer });
    await reader.read(file('older.srt', originalSrt()));
    assert.equal(digests.length, 1);
    const newerBytes = deferred();
    const newerRead = reader.read({ ...file('newer.srt', differentSrt()), arrayBuffer: () => newerBytes.promise });
    digests[0].resolve(await webcrypto.subtle.digest('SHA-256', originalSrt()));
    await reader.imports[0];
    assert.deepEqual(h.selections, []);
    newerBytes.resolve(differentSrt()); await newerRead;
    assert.equal(digests.length, 2, 'newer read still reaches its listener');
    digests[1].resolve(await webcrypto.subtle.digest('SHA-256', differentSrt()));
    await reader.imports[1]; h.render();
    assert.deepEqual(h.selections, ['LOCAL_0']);
    assert.equal(h.video.state.extraSubtitlesTracks[0].label, 'newer.srt');
    assert.equal(h.args.player.streamState.subtitleTrack.id, fingerprint(differentSrt()));
});

test('async import errors are handled when the real file reader does not await its listener', async () => {
    const h = harness(); h.video.addLocalSubtitles = () => { throw Error('Fixture engine rejected import'); };
    const reader = h.fileReader(), bytes = originalSrt();
    await reader.read({ name: 'fixture.srt', type: 'application/x-subrip', size: bytes.byteLength, arrayBuffer: async () => bytes });
    await Promise.all(reader.imports);
    assert.deepEqual(h.saved, []); assert.deepEqual(h.selections, []);
    assert.equal(h.notices.length, 1); assert.equal(h.notices[0].type, 'error');
    assert.match(h.notices[0].message, /could not be read/);
});

for (const native of [false, true]) for (const immutablePlayer of [false, true]) test(`malformed local B preserves A correction until a valid replacement loads: native=${native}, immutable=${immutablePlayer}`, async (t) => {
    const runtime = createSubtitleRuntime({ native });
    const h = harness({ immutablePlayer, runtime });
    t.after(() => { h.unmount(); runtime.dispose(); });
    await h.import('A.srt'); h.render(); await tick(); h.render();
    const a = h.video.state.selectedExtraSubtitlesTrackId;
    h.render().subtitlesMenuProps.onExtraSubtitlesDelayChanged(1500); h.render();
    const before = plain(h.args.player.streamState), writes = h.saved.length, notices = h.notices.length;
    const reader = h.fileReader();
    await reader.read(new File(['1\ninvalid subtitle file'], 'B.srt', { type: 'text/plain' }));
    await Promise.all(reader.imports); h.render(); await tick(); h.render();
    assert.equal(reader.imports.length, 1, 'the actual FileDrop accepts the malformed file');
    assert.equal(h.video.state.extraSubtitlesLoadState.reason, 'invalid');
    assert.equal(h.video.state.extraSubtitlesLoadState.previousActive, true);
    assert.equal(h.video.state.selectedExtraSubtitlesTrackId, a);
    assert.equal(h.video.state.extraSubtitlesDelay, 1500);
    assert.deepEqual(plain(h.args.player.streamState), before);
    assert.equal(h.saved.length, writes, 'an invalid local candidate never persists its identity');
    assert.equal(h.notices.length, notices, 'invalid B cannot announce successful loading');
    runtime.base.emit('propChanged', 'time', 2250); runtime.render();
    assert.equal(runtime.text(), 'Original fixture');
    h.render().subtitlesMenuProps.onExtraSubtitlesDelayChanged(2000); h.render();
    assert.deepEqual(plain(h.args.player.streamState.subtitleTrack), before.subtitleTrack);
    assert.equal(h.args.player.streamState.subtitleDelay, 2000);
    h.off(); h.render(); h.toggle(); h.render(); await tick(); h.render();
    assert.equal(h.video.state.selectedExtraSubtitlesTrackId, a);
    assert.equal(h.video.state.extraSubtitlesDelay, 2000);
    const validC = new TextEncoder().encode(srt('Valid C')).buffer;
    await h.import('C.srt', validC); h.render(); await tick(); h.render();
    assert.equal(h.args.player.streamState.subtitleTrack.id, fingerprint(validC));
    assert.equal(h.args.player.streamState.subtitleDelay, 0);
    assert.equal(h.video.state.extraSubtitlesDelay, 0);
    assert.equal(runtime.errors.length, 0);
});

for (const native of [false, true]) test(`malformed first local import cannot enable or persist unloaded captions: native=${native}`, async (t) => {
    const runtime = createSubtitleRuntime({ native }); const h = harness({ language: null, runtime });
    t.after(() => { h.unmount(); runtime.dispose(); });
    const reader = h.fileReader();
    await reader.read(new File(['1\ninvalid subtitle file'], 'B.srt', { type: 'text/plain' }));
    await Promise.all(reader.imports); h.render(); await tick(); h.render();
    assert.equal(h.video.state.extraSubtitlesLoadState.reason, 'invalid');
    assert.equal(h.video.state.selectedExtraSubtitlesTrackId, null);
    assert.deepEqual(h.saved, []);
    assert.deepEqual(h.notices, []);
});

test('the real local-file path decodes BOM-less UTF-16 LE and BE subtitles without changing preferences', async (t) => {
    const runtime = createSubtitleRuntime(); const h = harness({ language: 'eng', runtime });
    t.after(() => { h.unmount(); runtime.dispose(); });
    const cue = 'مرحبا 123 (ABC)';
    const le = Buffer.from(srt(cue), 'utf16le');
    for (const [name, bytes] of [['LE.srt', le], ['BE.srt', Buffer.from(le).swap16()]]) {
        const reader = h.fileReader();
        await reader.read(new File([bytes], name, { type: 'text/plain' }));
        await Promise.all(reader.imports); h.render(); await tick(); h.render(); runtime.render();
        assert.equal(runtime.text(), cue, name);
        assert.equal(h.args.settings.subtitlesLanguage, 'eng');
    }
});


test('an empty-track browser source offers local subtitle selection only when its engine supports it', () => {
    const h = harness();
    assert.equal(h.render().canImportLocalSubtitles, false);
    const result = h.enablePicker();
    assert.equal(result.canImportLocalSubtitles, true);
    assert.equal(typeof result.subtitlesMenuProps.onLocalSubtitleFileSelected, 'function');
    h.video.state.streamSelection = null;
    assert.equal(h.render().canImportLocalSubtitles, false);
});

test('choosing the same local subtitle twice is allowed and preserves Unicode contents', { timeout: 5000 }, async (t) => {
    const h = harness();
    t.after(() => h.unmount());
    const select = h.enablePicker().subtitlesMenuProps.onLocalSubtitleFileSelected;
    const text = '1\n00:00:00,000 --> 00:00:01,000\nمرحبا ABC';
    const file = new File([text], 'تعليق.srt', { type: 'application/x-subrip' });
    for (const count of [1, 2]) {
        // FileDrop does not await its listener's WebCrypto work. Observe the
        // actual loaded event before choosing again; one event-loop turn is not completion.
        const loaded = new Promise(resolve => h.events.once('extraSubtitlesTrackLoaded', resolve));
        await select(file);
        await loaded;
        assert.equal(h.video.state.extraSubtitlesTracks.length, count);
    }
    assert.deepEqual(h.video.state.extraSubtitlesTracks.map(track => track.label), ['تعليق.srt', 'تعليق.srt']);
    assert.equal(new TextDecoder().decode(h.video.state.extraSubtitlesTracks[1].buffer), text);
    assert.equal(h.video.state.selectedExtraSubtitlesTrackId, 'LOCAL_1');
});

for (const replacement of ['source', 'account', 'unmount']) test('a chooser opened before ' + replacement + ' cannot import into its replacement', async () => {
    const h = harness();
    const select = h.enablePicker().subtitlesMenuProps.onLocalSubtitleFileSelected;
    let reads = 0;
    const file = { type: 'application/x-subrip', size: 48, name: 'late.srt', arrayBuffer: async () => { reads++; return originalSrt(); } };
    if (replacement === 'source') {
        h.args.player.selected = { stream: {} };
        h.video.state.stream = {};
        h.video.state.streamSelection = h.args.player.selected;
        h.render();
    } else if (replacement === 'account') h.setAccount('replacement-account');
    else h.unmount();
    await select(file); await tick();
    assert.equal(reads, 0);
    assert.equal(h.video.state.extraSubtitlesTracks.length, 0);
    assert.deepEqual(h.saved, []);
});

for (const replacement of ['source', 'account']) test('a pending file read cannot commit after ' + replacement + ' changes', async () => {
    const h = harness(), pending = deferred();
    const select = h.enablePicker().subtitlesMenuProps.onLocalSubtitleFileSelected;
    const operation = select({ type: 'application/x-subrip', name: 'late.srt', size: 48, arrayBuffer: () => pending.promise });
    if (replacement === 'source') {
        h.args.player.selected = { stream: {} };
        h.video.state.stream = {};
        h.video.state.streamSelection = h.args.player.selected;
        h.render();
    } else h.setAccount('replacement-account');
    pending.resolve(originalSrt());
    await operation; await tick();
    assert.equal(h.video.state.extraSubtitlesTracks.length, 0);
    assert.deepEqual(h.saved, []);
});

test('failed file choices report bounded size, unreadable and unsupported inputs without losing current captions', async () => {
    const h = harness(); await h.import();
    const select = h.enablePicker().subtitlesMenuProps.onLocalSubtitleFileSelected;
    let fullReads = 0;
    await select({ type: 'application/x-subrip', name: 'large.srt', size: 2 * 1024 * 1024 + 1,
        arrayBuffer: async () => { fullReads++; return originalSrt(); } });
    await select({ type: 'application/x-subrip', name: 'unreadable.srt', size: 48,
        arrayBuffer: async () => { throw Error('read failure'); } });
    await select(new File(['not a subtitle'], 'other.txt', { type: 'text/plain' }));
    await tick();
    assert.equal(fullReads, 0);
    assert.equal(h.video.state.selectedExtraSubtitlesTrackId, 'LOCAL_0');
    assert.match(h.notices.at(-3).message, /2 MiB/);
    assert.match(h.notices.at(-2).message, /could not be read/);
    assert.match(h.notices.at(-1).message, /SRT or WebVTT/);
});


test('successive subtitle imports keep one current success while errors survive replacement and unmount', async () => {
    const h = harness({ language: null });
    h.readError('too-large');
    for (let index = 0; index < 6; index++) {
        await h.import(`owned-${index}.srt`, new TextEncoder().encode(`1\n00:00:00,000 --> 00:00:01,000\nOriginal ${index}`).buffer);
        h.render();
    }
    assert.equal(h.notices.filter(notice => notice.type === 'success').length, 6, 'Each completed import still reports success');
    assert.equal([...h.activeNotices.values()].filter(notice => notice.type === 'success').length, 1, 'Only the current success stays visible');
    assert.equal([...h.activeNotices.values()].filter(notice => notice.type === 'error').length, 1, 'Error delivery is preserved');
    h.unmount();
    assert.equal(h.activeNotices.size, 1);
    assert.equal([...h.activeNotices.values()][0].type, 'error', 'Unmount removes only this hook\'s success');
});

test('a committed source departure removes only the previous source subtitle success', async () => {
    const h = harness({ language: null });
    h.readError('too-large');
    await h.import();
    h.render();
    assert.equal(h.activeNotices.size, 2);
    const selected = { stream: {} };
    h.args.player = { selected, subtitles: [], streamState: {} };
    h.video.state = { ...h.video.state, stream: {}, streamSelection: selected,
        subtitlesTracks: [], extraSubtitlesTracks: [], selectedSubtitlesTrackId: null, selectedExtraSubtitlesTrackId: null };
    h.render();
    assert.equal(h.activeNotices.size, 1);
    assert.equal([...h.activeNotices.values()][0].type, 'error');
    h.unmount();
});

// Routine engine/provider selection is visible in the menu/captions and must not
// obscure authored subtitle positions with a floating success notification.
for (const manual of [false, true]) for (const exclusive of [false, true]) {
    test(`provider load is quiet while preserving selection and saved delay: manual=${manual}, exclusive=${exclusive}`, () => {
        const h = harness({ language: manual ? null : 'eng' });
        try {
            const chosen = { id: 'owned-provider', lang: 'eng', origin: 'Owned provider', exclusive };
            if (!manual) h.args.player.streamState = { subtitleTrack: { id: chosen.id, embedded: false, language: 'eng' },
                subtitlesEnabled: true, subtitleDelay: 1750 };
            h.video.state.extraSubtitlesTracks = [chosen]; h.render();
            if (manual) {
                assert.equal(h.video.state.selectedExtraSubtitlesTrackId, null, 'No automatic selection when the preference is Off');
                h.select(chosen);
            }
            assert.equal(h.video.state.selectedExtraSubtitlesTrackId, chosen.id);
            h.video.state.extraSubtitlesDelay = 0;
            h.events.emit('extraSubtitlesTrackLoaded', chosen); h.render();
            assert.equal(h.video.state.extraSubtitlesDelay, manual ? 0 : 1750, 'A new choice starts at zero; the exact saved track restores its correction');
            assert.deepEqual(plain(h.args.player.streamState.subtitleTrack), { id: chosen.id, embedded: false, language: 'eng' });
            assert.equal(h.args.player.streamState.subtitlesEnabled, true);
            assert.deepEqual(h.notices, [], 'No provider or exclusive success popup obscures captions');
            const writes = h.saved.length;
            h.off(); h.render(); h.events.emit('extraSubtitlesTrackLoaded', chosen);
            assert.equal(h.video.state.selectedExtraSubtitlesTrackId, null);
            assert.equal(h.saved.length, writes + 1, 'A late loaded event cannot undo explicit Off');
            assert.deepEqual(h.notices, []);
        } finally { h.unmount(); }
    });
}

for (const manual of [false, true]) test(`embedded load remains quiet without changing its selected track: manual=${manual}`, () => {
    const h = harness({ language: manual ? null : 'eng' });
    try {
        const chosen = { id: 'owned-embedded', lang: 'eng' };
        h.video.state.subtitlesTracks = [chosen]; h.render();
        if (manual) h.render().subtitlesMenuProps.onSubtitlesTrackSelected(chosen);
        h.render();
        assert.equal(h.video.state.selectedSubtitlesTrackId, chosen.id);
        const before = JSON.stringify(h.saved);
        h.events.emit('subtitlesTrackLoaded'); h.render();
        assert.equal(h.video.state.selectedSubtitlesTrackId, chosen.id);
        assert.equal(JSON.stringify(h.saved), before, 'Loaded feedback does not add a state write');
        assert.deepEqual(h.notices, [], 'No embedded success popup obscures captions');
    } finally { h.unmount(); }
});

test('an exact owned local import retains its bounded success and independent errors through cleanup', async () => {
    const h = harness({ language: null });
    try {
        h.readError('too-large');
        await h.import('owned-confirmation.srt'); h.render();
        assert.equal(h.video.state.selectedExtraSubtitlesTrackId, 'LOCAL_0');
        assert.equal(h.args.player.streamState.subtitleTrack.id, fingerprint(originalSrt()));
        assert.equal(h.args.player.streamState.subtitlesEnabled, true);
        const successes = h.notices.filter(notice => notice.type === 'success');
        assert.deepEqual(successes.map(plain), [{ type: 'success', title: 'PLAYER_SUBTITLES_LOADED',
            message: 'PLAYER_SUBTITLES_LOADED_LOCAL', timeout: 3000 }]);
        const errors = h.notices.filter(notice => notice.type === 'error');
        assert.equal(errors.length, 1); assert.equal(errors[0].timeout, 5000);
        assert.match(errors[0].message, /2 MiB/);
        h.unmount();
        assert.deepEqual([...h.activeNotices.values()].map(notice => notice.type), ['error']);
    } finally { h.unmount(); }
});

for (const replacement of ['source', 'account']) test(`a stale local loaded callback cannot recreate success after ${replacement} ownership changes`, async () => {
    const h = harness({ language: null });
    try {
        h.readError('read-failed');
        await h.import('owned-before-departure.srt'); h.render();
        const track = h.video.state.extraSubtitlesTracks[0];
        const lateLoaded = h.events.listeners('extraSubtitlesTrackLoaded')[0];
        assert.equal(typeof lateLoaded, 'function');
        const noticeCalls = h.notices.length;
        if (replacement === 'account') h.setAccount('different-owner');
        else {
            const selected = { stream: {} };
            h.args.player = { selected, subtitles: [], streamState: {} };
            h.video.state = { ...h.video.state, stream: {}, streamSelection: selected, subtitlesTracks: [],
                extraSubtitlesTracks: [], selectedSubtitlesTrackId: null, selectedExtraSubtitlesTrackId: null };
        }
        h.render(); const writes = h.saved.length;
        lateLoaded(track);
        assert.equal(h.saved.length, writes, 'Departed loaded callback cannot persist into the new owner');
        assert.equal(h.notices.length, noticeCalls, 'Departed loaded callback cannot create a success notification');
        assert.deepEqual([...h.activeNotices.values()].map(notice => notice.type), ['error']);
    } finally { h.unmount(); }
});

// The local-file confirmation describes the active choice. A newer accepted
// selection clears only that confirmation; rejected and departed callbacks do not.
for (const destination of ['provider', 'exclusive', 'embedded', 'off']) {
    test(`leaving a local subtitle choice clears its success and preserves errors: ${destination}`, async () => {
        const h = harness({ language: null });
        try {
            h.readError('read-failed');
            await h.import('previous-local.srt'); h.render();
            const priorSuccess = [...h.activeNotices].find(([, notice]) => notice.type === 'success');
            assert.ok(priorSuccess, 'The local import has a visible confirmation to invalidate');
            const errors = [...h.activeNotices].filter(([, notice]) => notice.type === 'error');
            const noticeCalls = h.notices.length;
            const chosen = { id: 'next-choice', lang: 'eng', exclusive: destination === 'exclusive' };
            if (destination === 'embedded') {
                h.video.state.subtitlesTracks = [chosen];
                h.render().subtitlesMenuProps.onSubtitlesTrackSelected(chosen);
                assert.equal(h.video.state.selectedSubtitlesTrackId, chosen.id);
            } else if (destination === 'off') {
                h.off();
                assert.equal(h.video.state.selectedSubtitlesTrackId, null);
                assert.equal(h.video.state.selectedExtraSubtitlesTrackId, null);
                assert.equal(h.args.player.streamState.subtitlesEnabled, false);
            } else {
                h.video.state.extraSubtitlesTracks = [...h.video.state.extraSubtitlesTracks, chosen];
                h.render(); h.select(chosen);
                assert.equal(h.video.state.selectedExtraSubtitlesTrackId, chosen.id);
            }
            assert.equal(h.activeNotices.has(priorSuccess[0]), false,
                'The accepted choice invalidates local feedback before any asynchronous loaded event');
            if (destination === 'embedded') h.events.emit('subtitlesTrackLoaded');
            else if (destination !== 'off') h.events.emit('extraSubtitlesTrackLoaded', chosen);
            h.render();
            assert.equal(h.notices.length, noticeCalls, 'No replacement success popup is created');
            assert.deepEqual([...h.activeNotices].map(plain), errors.map(plain), 'Independent errors remain exactly as they were');
            h.unmount(); h.unmount();
            assert.deepEqual([...h.activeNotices].map(plain), errors.map(plain), 'Repeated cleanup still preserves independent errors');
        } finally { h.unmount(); }
    });
}

for (const source of ['provider', 'embedded']) test(`an invalid ${source} choice cannot clear an active local confirmation`, async () => {
    const h = harness({ language: null });
    try {
        h.readError('read-failed');
        await h.import('still-selected.srt');
        const menu = h.render().subtitlesMenuProps;
        const notices = [...h.activeNotices].map(plain), saved = JSON.stringify(h.saved), selections = [...h.selections];
        const rejected = { id: 'absent-from-current-tracks', lang: 'eng' };
        if (source === 'embedded') menu.onSubtitlesTrackSelected(rejected);
        else menu.onExtraSubtitlesTrackSelected(rejected);
        assert.equal(h.video.state.selectedExtraSubtitlesTrackId, 'LOCAL_0');
        assert.equal(h.video.state.selectedSubtitlesTrackId, null);
        assert.equal(JSON.stringify(h.saved), saved);
        assert.deepEqual(h.selections, selections);
        assert.deepEqual([...h.activeNotices].map(plain), notices);
    } finally { h.unmount(); }
});

for (const replacement of ['source', 'account']) test(`departed ${replacement} selection callbacks cannot clear the new owner's local confirmation`, async () => {
    const h = harness({ language: null });
    try {
        h.readError('read-failed');
        await h.import('previous-owner.srt');
        const departed = h.render().subtitlesMenuProps;
        const chosen = { id: 'valid-in-current-session', lang: 'eng' };
        if (replacement === 'account') h.setAccount('new-account');
        else {
            const selected = { stream: {} };
            h.args.player = { selected, subtitles: [], streamState: {} };
            h.video.state = { ...h.video.state, stream: {}, streamSelection: selected,
                selectedSubtitlesTrackId: null, selectedExtraSubtitlesTrackId: null, extraSubtitlesTracks: [] };
        }
        h.video.state.subtitlesTracks = [chosen];
        h.video.state.extraSubtitlesTracks = [...h.video.state.extraSubtitlesTracks, chosen];
        h.render(); await h.import('new-owner.srt'); h.render();
        assert.equal(h.video.state.selectedExtraSubtitlesTrackId, 'LOCAL_1');
        assert.equal([...h.activeNotices.values()].filter(notice => notice.type === 'success').length, 1);
        const notices = [...h.activeNotices].map(plain), saved = JSON.stringify(h.saved), selections = [...h.selections];
        departed.onExtraSubtitlesTrackSelected(chosen);
        departed.onSubtitlesTrackSelected(chosen);
        departed.onExtraSubtitlesTrackSelected(null);
        assert.equal(h.video.state.selectedExtraSubtitlesTrackId, 'LOCAL_1');
        assert.equal(h.video.state.selectedSubtitlesTrackId, null);
        assert.equal(JSON.stringify(h.saved), saved);
        assert.deepEqual(h.selections, selections);
        assert.deepEqual([...h.activeNotices].map(plain), notices, 'Old handlers have no authority over the current confirmation or errors');
    } finally { h.unmount(); }
});

test('account changes invalidate selections before the next committed render without clearing feedback', async () => {
    const h = harness({ language: null });
    try {
        await h.import('account-owned.srt');
        const chosen = { id: 'valid-track', lang: 'eng' };
        h.video.state.subtitlesTracks = [chosen];
        h.video.state.extraSubtitlesTracks = [...h.video.state.extraSubtitlesTracks, chosen];
        const menu = h.render().subtitlesMenuProps;
        const notices = [...h.activeNotices].map(plain), saved = JSON.stringify(h.saved), selections = [...h.selections];
        h.setAccount('uncommitted-new-account');
        menu.onExtraSubtitlesTrackSelected(chosen);
        menu.onSubtitlesTrackSelected(chosen);
        menu.onExtraSubtitlesTrackSelected(null);
        assert.equal(h.video.state.selectedExtraSubtitlesTrackId, 'LOCAL_0');
        assert.equal(h.video.state.selectedSubtitlesTrackId, null);
        assert.equal(JSON.stringify(h.saved), saved);
        assert.deepEqual(h.selections, selections);
        assert.deepEqual([...h.activeNotices].map(plain), notices, 'Rejected callbacks leave feedback cleanup to the committed owner transition');
    } finally { h.unmount(); }
});
