const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { normalizeSubtitleLanguage: normalize, normalizeSubtitleTracks, sortSubtitleVariants } = require('../src/routes/Player/subtitleLanguage');
const { prepareLocalSubtitleBuffer } = require('../src/routes/Player/localSubtitleEncoding');

// Execute the real TS exports; only React hooks/browser services are replaced.
function loadTS(relative, mocks = {}) {
    const filename = path.resolve(__dirname, '../src', relative);
    const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true },
        reportDiagnostics: true, fileName: filename,
    });
    assert.equal(result.diagnostics.filter(d => d.category === ts.DiagnosticCategory.Error).length, 0);
    const module = { exports: {} };
    const context = { module, exports: module.exports, performance, console,
        document: { addEventListener() {}, removeEventListener() {} },
        window: { addEventListener() {}, removeEventListener() {} },
        require(id) {
            if (Object.hasOwn(mocks, id)) return mocks[id];
            if (id.startsWith('.')) {
                const target = path.resolve(path.dirname(filename), id);
                if (fs.existsSync(target + '.ts')) return loadTS(path.relative(path.resolve(__dirname, '../src'), target + '.ts'), mocks);
                return require(target);
            }
            return require(id);
        },
    };
    vm.runInNewContext(result.outputText, context, { filename });
    return module.exports;
}
const languages = loadTS('common/languages.ts');
const plain = value => JSON.parse(JSON.stringify(value));
function hooks() {
    const effects = [];
    return { effects, useRef: value => ({ current: value }), useMemo: fn => fn(), useCallback: fn => fn, useLayoutEffect: fn => effects.push(fn), useEffect: fn => effects.push(fn) };
}
const timer = () => ({ callback: null, start(fn) { this.callback = fn; }, cancel() { this.callback = null; } });
function playerModule(react = hooks()) {
    const shortcuts = {};
    const common = { languages, CONSTANTS: { DEFAULT_SUBTITLES_LANGUAGE: 'eng', SUBTITLES_SIZES: [100], SUPPORTED_LOCAL_SUBTITLES: [] },
        useFileDrop: () => ({ read: async () => {} }),
        useInterval: timer, useTimeout: timer, useToast: () => () => {}, useFileDropListener() {},
        useShortcut: (name, fn) => { shortcuts[name] = fn; }, getKeyboardShortcutKeys: () => [] };
    return { ...loadTS('routes/Player/useSubtitles.ts', { react, 'react-i18next': { useTranslation: () => ({ t: text => text }) }, 'stremio/common': common, 'stremio/core/accountStorage': { getActiveAccountId: () => 'fixture-account' } }), react, shortcuts };
}

test('normalizes Arabic ISO, regional and name aliases, preserving other language resolution', () => {
    for (const value of ['ar', 'ara', 'arb', 'AR-SA', ' ar_EG ', 'ara-SA', 'Arabic', 'العربية', 'عربي', 'عربى']) assert.equal(normalize(value, languages.find), 'ara', value);
    for (const value of ['en-US', 'English', 'eng']) assert.equal(normalize(value, languages.find), 'eng');
    assert.equal(normalize('French', languages.find), languages.find('fra').code);
    assert.equal(normalize('local', languages.find), 'local');
    for (const value of [null, undefined, 12, {}, '', ' '.repeat(5), 'x'.repeat(129), 'not-a-language', ...Object.getOwnPropertyNames(Object.prototype)]) assert.equal(normalize(value, languages.find), undefined, String(value));
});

test('normalizing and sorting tracks preserves IDs, URLs, metadata and stable source order without mutation', () => {
    const tracks = [
        { id: 'remote1', lang: 'AR-SA', url: 'https://example.test/a.srt', origin: 'ADDON', custom: { score: 7 } },
        { id: 'exclusive', lang: 'ara', exclusive: true }, { id: 'embedded', lang: 'ar', embedded: true },
        { id: 'local', lang: 'local', local: true }, { id: 'remote2', lang: 'unknown', origin: 'ADDON' },
    ];
    const before = structuredClone(tracks);
    const normalized = normalizeSubtitleTracks(tracks, languages.find);
    assert.equal(normalized[0].lang, 'ara'); assert.equal(normalized[4].lang, 'unknown');
    assert.deepEqual(normalized[0], { ...tracks[0], lang: 'ara' });
    assert.deepEqual(sortSubtitleVariants(normalized).map(t => t.id), ['local', 'embedded', 'exclusive', 'remote1', 'remote2']);
    assert.deepEqual(tracks, before); assert.notEqual(normalized[0], tracks[0]);
    assert.deepEqual(normalizeSubtitleTracks(null, languages.find), []);
});

test('local Arabic cp1256 is converted while UTF8, UTF16 BOMs and non-Arabic preferences remain byte-identical', () => {
    const legacy = Uint8Array.from([0xe3, 0xd1, 0xcd, 0xc8, 0xc7]).buffer; // مرحبا, Windows-1256
    const converted = prepareLocalSubtitleBuffer(legacy, 'ar-SA', languages.find);
    assert.equal(new TextDecoder().decode(converted), 'مرحبا');
    assert.notEqual(converted, legacy);
    for (const bytes of [new TextEncoder().encode('مرحبا\n1 --> 2'), Uint8Array.from([0xef, 0xbb, 0xbf, 65]), Uint8Array.from([0xff, 0xfe, 0x45, 0x06]), Uint8Array.from([0xfe, 0xff, 0x06, 0x45]), new Uint8Array()]) {
        assert.equal(prepareLocalSubtitleBuffer(bytes.buffer, 'Arabic', languages.find), bytes.buffer);
    }
    for (const preference of ['eng', null, undefined]) assert.equal(prepareLocalSubtitleBuffer(legacy, preference, languages.find), legacy);
});

test('real candidate selection prioritizes saved language across sources, then global and interface languages', () => {
    const { buildCandidates, resolveBestCandidate } = playerModule();
    const candidates = buildCandidates({ id: 'missing', language: 'ar-SA', embedded: true }, true, 'en-US', 'fr');
    assert.deepEqual(plain(candidates).slice(0, 5), [
        { source: 'embedded', id: 'missing', language: 'ara' }, { source: 'embedded', language: 'ara' },
        { source: 'external', language: 'ara' }, { source: 'embedded', language: 'eng' }, { source: 'external', language: 'eng' },
    ]);
    const result = resolveBestCandidate(candidates, [{ id: 'english', lang: 'eng' }], [{ id: 'arabic', lang: 'arb' }]);
    assert.equal(result.track.id, 'arabic'); assert.equal(result.source, 'external');
    const saved = buildCandidates({ id: 'chosen', language: 'en', embedded: false }, true, 'ar', 'ar');
    assert.equal(resolveBestCandidate(saved, [{ id: 'arabic', lang: 'ara' }], [{ id: 'chosen', lang: 'en-GB' }]).track.id, 'chosen');
    assert.equal(resolveBestCandidate(saved, [], [{ id: 'chosen', lang: 'ar' }]).track.id, 'chosen'); // stale ID is rejected at rank 0, then Arabic fallback
    assert.ok(resolveBestCandidate(saved, [], [{ id: 'chosen', lang: 'ar' }]).rank > 0);
    assert.equal(resolveBestCandidate(candidates, [], []), undefined);
    assert.deepEqual(plain(buildCandidates(null, undefined, null, 'ar')), []);
});

function runPlayer({ enabled, global = 'ar', selected = 'arabic' }) {
    const mod = playerModule(); const calls = [];
    const noop = () => {};
    const video = { state: { stream: {}, subtitlesTracks: [{ id: 'arabic', lang: 'ar-SA' }], extraSubtitlesTracks: [], selectedSubtitlesTrackId: selected, selectedExtraSubtitlesTrackId: null }, events: { on: noop, off: noop } };
    for (const name of ['setSubtitlesTrack', 'setExtraSubtitlesTrack', 'setSubtitlesDelay', 'setSubtitlesSize', 'setSubtitlesOffset', 'setSubtitlesTextColor', 'setSubtitlesBackgroundColor', 'setSubtitlesOutlineColor', 'addExtraSubtitlesTracks']) video[name] = value => calls.push([name, value]);
    const selectedSource = { stream: {} };
    video.state.streamSelection = selectedSource;
    mod.default({ player: { selected: selectedSource, streamState: { subtitlesEnabled: enabled } }, video, settings: { subtitlesLanguage: global, interfaceLanguage: 'ar' }, streamStateChanged: noop, menusOpen: false, closeMenus: noop, closeSubtitlesMenu: noop, toggleSubtitlesMenu: noop });
    const cleanups = mod.react.effects.map(fn => fn());
    cleanups.forEach(fn => typeof fn === 'function' && fn());
    return calls;
}

test('actual selection effect respects explicit Off and global Off despite Arabic interface or available tracks', () => {
    for (const options of [{ enabled: false }, { enabled: undefined, global: null }]) {
        const selections = runPlayer(options).filter(([name]) => ['setSubtitlesTrack', 'setExtraSubtitlesTrack'].includes(name));
        assert.deepEqual(selections, [['setSubtitlesTrack', null], ['setExtraSubtitlesTrack', null]]);
    }
    assert.ok(runPlayer({ enabled: true, selected: null }).some(([name, value]) => name === 'setSubtitlesTrack' && value === 'arabic'));
});

function stepper() {
    const react = hooks(); const intervals = timer(); const timeouts = timer(); const values = [];
    react.createElement = (type, props, ...children) => ({ type, props, children });
    const Component = loadTS('routes/Player/SubtitlesMenu/Stepper/Stepper.tsx', {
        react, 'react-i18next': { useTranslation: () => ({ t: text => text }) }, classnames: () => '',
        '@stremio/stremio-icons/react': () => null, './Stepper.less': {},
        'stremio/common': { useInterval: () => intervals, useTimeout: () => timeouts },
    }).default;
    const tree = Component({ label: 'Delay', value: 0, unit: 'ms', step: 100, accelerate: true, onChange: v => values.push(v), min: -1000, max: 1000 });
    const buttons = tree.children[1].children.filter(child => child.type === 'button');
    return { buttons, intervals, timeouts, values };
}

test('real Stepper pointer tap changes once; hold does not add an extra release step; keyboard remains usable', () => {
    const { buttons, values, intervals, timeouts } = stepper(); const plus = buttons[1].props;
    plus.onPointerDown({ button: 0, isPrimary: true }); plus.onPointerUp(); plus.onClick();
    assert.deepEqual(values, [100]);
    plus.onPointerDown({ button: 0, isPrimary: true }); timeouts.callback(); intervals.callback();
    assert.deepEqual(values, [100, 300]);
    plus.onPointerUp(); plus.onClick(); assert.deepEqual(values, [100, 300]);
    plus.onKeyDown({ key: 'Enter' }); plus.onClick(); assert.deepEqual(values, [100, 300, 100]);
    assert.equal(intervals.callback, null); assert.equal(timeouts.callback, null);
    assert.equal(plus['aria-label'], 'Delay +'); assert.equal(buttons[0].props['aria-label'], 'Delay −');
});

test('Stepper cancellation stops pending repeats', () => {
    for (const event of ['onPointerCancel', 'onPointerLeave', 'onBlur']) {
        const { buttons, timeouts, intervals } = stepper();
        buttons[0].props.onPointerDown({ button: 0, isPrimary: true });
        buttons[0].props[event](); assert.equal(timeouts.callback, null); assert.equal(intervals.callback, null);
    }
});

test('Stepper ignores right/middle mouse and secondary touch pointers', () => {
    for (const pointer of [{ button: 1, isPrimary: true }, { button: 2, isPrimary: true }, { button: 0, isPrimary: false }]) {
        for (const index of [0, 1]) {
            const { buttons, timeouts, intervals, values } = stepper();
            buttons[index].props.onPointerDown(pointer);
            assert.equal(timeouts.callback, null); assert.equal(intervals.callback, null);
            assert.deepEqual(values, []);
        }
    }
});
