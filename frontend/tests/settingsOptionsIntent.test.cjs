const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const src = path.join(__dirname, '../src');
const CONSTANTS = require('../src/common/CONSTANTS');
function load(relative, dependencies, globals = {}) {
    const filename = path.join(src, relative);
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        fileName: filename,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
    }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(code, { module, exports: module.exports, ...globals, require(name) {
        if (Object.hasOwn(dependencies, name)) return dependencies[name];
        throw new Error('Unexpected dependency: ' + name);
    } }, { filename });
    return module.exports;
}

// Execute the production options, facade and queue. Only React's hook host and
// whole-replacement transport are synthetic; no worker, browser or disk claim.
function hooks() {
    const slots = [];
    let cursor = 0;
    const react = {
        createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
        forwardRef: component => component,
        useMemo(factory, deps) {
            const index = cursor++;
            if (!slots[index] || deps.some((value, i) => value !== slots[index].deps[i])) slots[index] = { deps, value: factory() };
            return slots[index].value;
        },
        useCallback(callback, deps) { return react.useMemo(() => callback, deps); },
        useState(initial) { const index = cursor++; slots[index] ||= { value: initial }; return [slots[index].value, value => { slots[index].value = value; }]; },
        useEffect() { cursor++; },
    };
    return { react, render(fn) { cursor = 0; return fn(); } };
}

const toggleFields = {
    interface: { hideSpoilersToggle: 'hideSpoilers', gamepadSupportToggle: 'gamepadSupport' },
    player: { assSubtitlesStylingToggle: 'assSubtitlesStyling', bingeWatchingToggle: 'bingeWatching' },
    device: { escExitFullscreenToggle: 'escExitFullscreen', quitOnCloseToggle: 'quitOnClose', surroundSoundToggle: 'surroundSound', hardwareDecodingToggle: 'hardwareDecoding', gpuVideoProcessingToggle: 'gpuVideoProcessing', pauseOnMinimizeToggle: 'pauseOnMinimize', discordRpcToggle: 'discordRpcEnabled' },
};
const initialSettings = () => ({
    ...Object.fromEntries(Object.values(toggleFields).flatMap(fields => Object.values(fields)).map(field => [field, false])),
    interfaceScale: 100, subtitlesLanguage: 'eng', subtitlesSize: 100, subtitlesOffset: 0,
    subtitlesTextColor: '#ffffff', subtitlesBackgroundColor: '#000000', subtitlesOutlineColor: '#111111',
    audioLanguage: 'eng', seekTimeDuration: 10000, seekShortTimeDuration: 3000, playerType: 'mpv',
    nextVideoNotificationDuration: 5000, videoMode: 'legacy',
    streamingServerWarningDismissed: '2026-11-12T00:00:00.000Z', futureSetting: 'preserve me',
});
function transport(settings = initialSettings()) {
    let current = { ...settings };
    const actions = [];
    return {
        actions, get settings() { return current; },
        async getState(model) { assert.equal(model, 'ctx'); return { profile: { auth: null, settings: { ...current } } }; },
        async dispatch(action) {
            assert.equal(action.action, 'Ctx'); assert.equal(action.args.action, 'UpdateSettings');
            actions.push(action); current = { ...action.args.args };
        },
    };
}
function harness() {
    const core = { transport: transport({ ...initialSettings(), futureSetting: 'newer worker field' }) };
    const profile = { auth: null, settings: { ...initialSettings(), streamingServerWarningDismissed: new Date('2026-11-12T00:00:00.000Z') } };
    let translate = key => key;
    const platform = { name: 'macos' };
    const common = {
        CONSTANTS, languageNames: { eng: 'English', ara: 'Arabic', fra: 'French' },
        useLanguageSorting: options => ({ sortedOptions: options }), usePlatform: () => platform,
        useToast: () => ({ show() {} }), useDiscord: () => ({ available: true }),
    };
    const notices = [];
    const window = { addEventListener() {}, dispatchEvent(event) { notices.push(event); } };
    const updates = load('core/settingsUpdates.js', { './accountStorage': { getActiveAccountId: () => null } }, { window });
    const scale = load('common/interfaceScale.ts', { './CONSTANTS': CONSTANTS });
    const make = (relative, extra = {}) => {
        const host = hooks();
        const dependencies = { react: host.react, 'stremio/core': { useCore: () => core },
            'react-i18next': { useTranslation: () => ({ t: translate }) }, 'stremio/common': common, ...extra };
        dependencies['stremio/common/useSettingsUpdater'] = load('common/useSettingsUpdater.ts', {
            react: host.react, 'stremio/core/useCore': () => core, 'stremio/core/settingsUpdates': updates,
        }, { window, CustomEvent: class { constructor(type, detail) { this.type = type; Object.assign(this, detail); } } }).default;
        const hook = load(relative, dependencies, { process: { env: { COMMIT_HASH: 'fixture' } } }).default;
        return () => host.render(() => hook(profile));
    };
    const renderInterface = make('routes/Settings/Interface/useInterfaceOptions.ts', {
        'stremio/common/CONSTANTS': CONSTANTS, 'stremio/common/interfaceScale': scale,
    });
    const renderPlayer = make('routes/Settings/Player/usePlayerOptions.ts');
    const renderDevice = make('routes/Settings/Device/useDeviceOptions.ts', { './useMpvConfig': () => ({}) });
    return {
        core, profile, platform, notices, translate(value) { translate = value; },
        render() { return { interface: renderInterface(), player: renderPlayer(), device: renderDevice() }; },
    };
}

const selections = [
    ['interface', 'interfaceSize', 'onChange', 125, 'interfaceScale', 125],
    ['player', 'subtitlesLanguageSelect', 'onSelect', null, 'subtitlesLanguage', null],
    ['player', 'subtitlesSizeSelect', 'onSelect', '150', 'subtitlesSize', 150],
    ['player', 'subtitlesOffsetSelect', 'onSelect', '15', 'subtitlesOffset', 15],
    ['player', 'subtitlesTextColorInput', 'onChange', '#123456', 'subtitlesTextColor', '#123456'],
    ['player', 'subtitlesBackgroundColorInput', 'onChange', '#234567', 'subtitlesBackgroundColor', '#234567'],
    ['player', 'subtitlesOutlineColorInput', 'onChange', '#345678', 'subtitlesOutlineColor', '#345678'],
    ['player', 'audioLanguageSelect', 'onSelect', 'ara', 'audioLanguage', 'ara'],
    ['player', 'seekTimeDurationSelect', 'onSelect', '20000', 'seekTimeDuration', 20000],
    ['player', 'seekShortTimeDurationSelect', 'onSelect', '5000', 'seekShortTimeDuration', 5000],
    ['player', 'playInExternalPlayerSelect', 'onSelect', null, 'playerType', null],
    ['player', 'nextVideoPopupDurationSelect', 'onSelect', '0', 'nextVideoNotificationDuration', 0],
    ['device', 'videoModeSelect', 'onSelect', null, 'videoMode', null],
];
const toggleOptions = options => Object.entries(toggleFields).flatMap(([section, fields]) => Object.entries(fields).map(([option, field]) => ({ option: options[section][option], field })));

test('all 24 active Settings writers preserve choices before profile feedback and keep raw fields', async () => {
    const h = harness(); const options = h.render();
    const expected = { ...h.core.transport.settings };
    const operations = selections.map(([section, option, callback, value, field, result]) => {
        expected[field] = result; return options[section][option][callback](value);
    });
    for (const { option, field } of toggleOptions(options)) { expected[field] = true; operations.push(option.onClick()); }
    assert.equal(operations.length, 24);
    assert.deepEqual(await Promise.all(operations), Array(24).fill(true));
    assert.deepEqual(h.core.transport.settings, expected);
    assert.equal(h.core.transport.actions.length, 24);
    assert.equal(h.profile.settings.audioLanguage, 'eng'); // No simulated profile feedback.
    assert.deepEqual(h.notices, []);
});

test('every retained boolean callback toggles twice using current state without a rerender', async () => {
    const h = harness(); const options = h.render(); const expected = { ...h.core.transport.settings };
    const operations = [];
    for (let click = 0; click < 2; click++) for (const { option } of toggleOptions(options)) operations.push(option.onClick());
    assert.equal(operations.length, 22);
    assert.deepEqual(await Promise.all(operations), Array(22).fill(true));
    assert.deepEqual(h.core.transport.settings, expected);
});

test('unchanged displayed values still refresh all option callbacks when transport changes', async () => {
    const h = harness(); h.render(); const original = h.core.transport;
    h.core.transport = transport(); const current = h.render();
    const operations = selections.map(([section, option, callback, value]) => current[section][option][callback](value));
    operations.push(...toggleOptions(current).map(({ option }) => option.onClick()));
    assert.deepEqual(await Promise.all(operations), Array(24).fill(true));
    assert.equal(original.actions.length, 0);
    assert.equal(h.core.transport.actions.length, 24);
});

test('rendered options preserve nulls, percent and duration units, translation and platform choices', async () => {
    const h = harness(); let options = h.render();
    assert.equal(options.interface.interfaceSize.value, 100);
    assert.deepEqual(Array.from(options.interface.interfaceSize.options), [75, 100, 125, 150, 175]);
    assert.equal(options.player.subtitlesLanguageSelect.options[0].value, null);
    assert.equal(options.player.subtitlesSizeSelect.title(), '100%');
    assert.equal(options.player.subtitlesOffsetSelect.options[3].label, '15%');
    assert.equal(options.player.seekTimeDurationSelect.title(), '10 SECONDS');
    assert.equal(options.player.seekShortTimeDurationSelect.title(), '3 SECONDS');
    assert.equal(options.player.nextVideoPopupDurationSelect.options[0].label, 'SETTINGS_DISABLED');
    assert.equal(options.device.videoModeSelect.options[0].value, null);
    assert.equal(options.player.playInExternalPlayerSelect.options[0].value, null);
    assert.ok(options.player.playInExternalPlayerSelect.options.some(option => option.value === 'mpv'));
    assert.ok(!options.player.playInExternalPlayerSelect.options.some(option => option.value === 'vlc'));
    for (const { option } of toggleOptions(options)) assert.equal(option.checked, false);
    h.platform.name = 'ios'; h.translate(key => `translated:${key}`); options = h.render();
    assert.ok(options.player.playInExternalPlayerSelect.options.some(option => option.value === 'vlc'));
    assert.ok(!options.player.playInExternalPlayerSelect.options.some(option => option.value === 'mpv'));
    assert.equal(options.player.subtitlesLanguageSelect.options[0].label, 'translated:NONE');
    assert.equal(options.player.seekTimeDurationSelect.title(), '10 translated:SECONDS');
    assert.equal(await options.interface.interfaceSize.onChange(126), true);
    assert.equal(h.core.transport.settings.interfaceScale, 100);
});
