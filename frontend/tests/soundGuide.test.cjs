const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const babel = require('@babel/core');
const code = babel.transformSync(fs.readFileSync(require.resolve('../src/routes/Player/StreamGuide'), 'utf8'), {
    babelrc: false, configFile: false, presets: [require.resolve('@babel/preset-react')],
}).code;
const render = (sound, language = 'en', overrides = {}, savedQualities = null) => {
    const mocks = {
        'stremio/common/workspaceUiCopy': require('../src/common/workspaceUiCopy'),
        'stremio/router/Modal': ({ children, dir, returnFocus }) => React.createElement('div', { dir, 'data-return-focus': !!returnFocus }, children),
        'react-i18next': { useTranslation: () => ({ t: (key) => key, i18n: { language } }) },
        './StreamGuide.less': new Proxy({}, { get: (_, key) => key }),
        './playbackPolicy': require('../src/routes/Player/playbackPolicy'),
        '../MetaDetails/StreamsList/streamListState': require('../src/routes/MetaDetails/StreamsList/streamListState'),
    };
    const context = { module: { exports: {} }, require: (name) => name in mocks ? mocks[name] : require(name),
        sessionStorage: { getItem: () => savedQualities } };
    vm.runInNewContext(code, context);
    return renderToStaticMarkup(React.createElement(context.module.exports, {
        quality: { level: 'standard' }, format: { resolution: 1080 }, pathKind: 'https', warning: false, sound,
        onContinue: () => {}, onClose: () => {}, onChoose: () => {},
        onRestoreSound: () => {}, onChooseAudio: () => {}, onChooseSource: () => {}, ...overrides,
    }));
};
test('no sound recovery UI is shown outside supported managed browser context', () => {
    assert.doesNotMatch(render(null), /soundTitle|soundChooseSource/);
});
test('muted source exposes unmute and alternative tracks without assuming codec failure', () => {
    const html = render({ muted: true, zeroVolume: false, canRestoreVolume: true, trackCount: 2 });
    for (const key of ['soundTitle', 'soundCheckOutput', 'soundMuted', 'soundUnmute', 'soundChooseTrack', 'soundChooseSource', 'soundAdvice']) assert.match(html, new RegExp(key));
    assert.doesNotMatch(html, /soundRestore|soundNoTracks|soundZero/);
});
test('zero volume and unavailable track enumeration have distinct honest instructions', () => {
    const html = render({ muted: false, zeroVolume: true, canRestoreVolume: true, trackCount: 0 });
    assert.match(html, /soundZero/);
    assert.match(html, /soundRestore/);
    assert.match(html, /soundNoTracks/);
    assert.doesNotMatch(html, /soundChooseTrack|soundUnmute/);
});
test('nonzero unmuted playback never shows a volume-changing action', () => {
    const html = render({ muted: false, zeroVolume: false, canRestoreVolume: false, trackCount: 1 });
    assert.doesNotMatch(html, /soundRestore|soundUnmute|soundChooseTrack|soundNoTracks/);
    assert.match(html, /soundChooseSource/);
});

test('direct audio help opens the existing recovery section and guide closure requests focus return', () => {
    const sound = { muted: false, zeroVolume: false, canRestoreVolume: false, trackCount: 0 };
    assert.doesNotMatch(render(sound), /<details class="sound-help" open=""/);
    const html = render(sound, 'en', { soundHelpRequested: true });
    assert.match(html, /<details class="sound-help" open=""/);
    assert.match(html, /data-return-focus="true"/);
    assert.match(html, /soundChooseSource/);
    assert.doesNotMatch(render(null, 'en', { soundHelpRequested: true }), /soundChooseSource/);
});

// Exercise the actual Player-to-guide callbacks, not a reimplementation of them.
const playerSource = fs.readFileSync(require.resolve('../src/routes/Player/Player'), 'utf8');
const guideMarkup = playerSource.slice(playerSource.indexOf('<StreamGuide '), playerSource.indexOf('/>', playerSource.indexOf('<StreamGuide ')) + 2);
const guideCode = babel.transformSync(`module.exports = (${guideMarkup});`, {
    babelrc: false, configFile: false, presets: [require.resolve('@babel/preset-react')],
}).code;
const playerGuide = (overrides = {}) => {
    const calls = [];
    const context = {
        module: { exports: {} }, React, StreamGuide: 'guide', quality: { level: 'standard' },
        streamPathKind: 'https', qualityWarning: false, streamGuideOpen: false, videoId: 'episode', preferenceKey: null,
        player: { selected: { stream: { name: '1080p AAC2.0' } }, stream: { type: 'Loading' } },
        video: { state: { muted: true, volume: 21, audioTracks: [{ id: 'a', label: 'English' }], selectedAudioTrackId: 'a' },
            setMuted: (v) => calls.push(['muted', v]), setVolume: (v) => calls.push(['volume', v]) },
        getSourceFormat: require('../src/routes/Player/playbackPolicy').getSourceFormat,
        ...require('../src/routes/Player/soundRecovery'), managedBrowser: true,
        setStreamGuideOpen: (v) => calls.push(['guide', v]), openAudioMenu: () => calls.push(['audio']),
        recoverPlayback: (...v) => calls.push(['recover', ...v]), setApprovedSelection: (v) => calls.push(['approve', v]),
        selectionKey: 'selected-source', goBack: () => calls.push(['back']), ...overrides,
    };
    context.audioGain = overrides.audioGain || { ...context.video.state, changeMuted: context.video.setMuted, changeVolume: context.video.setVolume };
    const callback = playerSource.match(/const onUnmuteRequested = React.useCallback\(([\s\S]*?), \[audioGain\.[^\n]+\]\);/)[1];
    vm.runInNewContext(`onUnmuteRequested = (${callback});`, context);
    vm.runInNewContext(guideCode, context);
    return { props: context.module.exports.props, calls };
};
test('actual Player hides sound help for native/cast/external contexts and quality warnings', () => {
    for (const overrides of [{ managedBrowser: false }, { qualityWarning: true }]) {
        assert.equal(playerGuide(overrides).props.sound, null);
    }
    assert.equal(playerGuide().props.sound.canRestoreVolume, true);
});
test('actual Player guide controls are idle until clicked, preserve volume, and close before opening tracks', () => {
    const { props, calls } = playerGuide();
    assert.deepEqual(calls, []);
    props.onRestoreSound();
    props.onChooseAudio();
    props.onChooseSource();
    props.onChoose(2160);
    assert.deepEqual(calls, [['muted', false], ['guide', false], ['audio'], ['recover'], ['recover', 2160]]);
});
test('actual Player close does not approve playback and repeated close remains harmless', () => {
    const normal = playerGuide();
    normal.props.onClose(); normal.props.onClose();
    assert.deepEqual(normal.calls, [['guide', false], ['guide', false]]);
    const warning = playerGuide({ qualityWarning: true });
    warning.props.onClose();
    assert.deepEqual(warning.calls, [['guide', false], ['back']]);
});

test('Arabic real guide SSR localizes warnings, flow labels, source states and close labels', () => {
    const copy = require('../src/common/workspaceUiCopy').workspaceUiCopy('ar');
    for (const [level, key] of [['standard', 'nowPlaying'], ['4k', 'play4KQuestion'], ['above4k', 'chooseUpTo4K']]) {
        const html = render(null, 'ar-SA', { quality: { level }, format: { resolution: level === 'above4k' ? 4320 : 2160 }, warning: level !== 'standard', pathKind: 'torbox' });
        assert.match(html, /dir="rtl"/);
        assert.ok(html.includes(copy[key]));
        for (const k of ['chooseQuality', 'pathSupport', 'findSource', 'videoDelivery', 'websiteLogin', 'routeNote', 'hostNote']) assert.ok(html.includes(copy[k]), k);
        assert.match(html, /TorBox|Torrentio/);
        assert.doesNotMatch(html, /Choose quality|Check sources|Find the source|Close playback details|Source label/);
        if (level === 'above4k') assert.ok(!html.includes(copy.play4K));
    }
});

// unapplied, untested proposal: scan-label regression fixtures; not an execution receipt.
test('guide source and current-quality labels retain explicit interlaced scan type', () => {
    const { getSourceFormat } = require('../src/routes/Player/playbackPolicy');
    for (const name of ['1080i', '2160i']) {
        const html = render(null, 'en', { format: getSourceFormat({ name }) });
        assert.ok(html.includes(`<strong>${name}</strong>`));
        assert.ok(html.includes(`<span>${name}</span>`));
        if (name === '2160i') {
            assert.match(html, /2160i \u00b7 /);
            assert.doesNotMatch(html, /2160p \u00b7 /);
        }
    }
});

test('guide ignores invalid or cross-account quality hints even for the same episode', () => {
    const preferenceKey = 'streamio-source-filters:v1:synthetic-a';
    const props = { videoId: 'episode', preferenceKey };
    const available = { id: 'episode', preferenceKey, qualities: [720, 2160] };
    assert.equal((render(null, 'en', props, JSON.stringify(available)).match(/>Found</g) || []).length, 2);
    for (const hint of [{ ...available, id: 'other-episode' }, { ...available, preferenceKey: 'other' },
        { id: available.id, qualities: [720] }, { ...available, qualities: null }, { ...available, qualities: '720' }]) {
        assert.doesNotMatch(render(null, 'en', props, JSON.stringify(hint)), />Found</);
    }
});

test('actual Player sound guide uses intended mute while captured output owns native mute', () => {
    const { props } = playerGuide({ audioGain: { muted: false, volume: 150 } });
    assert.equal(props.sound.muted, false);assert.equal(props.sound.canRestoreVolume, false);
});

test('the actual audio button and shortcut share current-source guarded help without changing playback', () => {
    const menuExpression = playerSource.match(/const blockingMenusOpen = ([\s\S]*?);/)[1];
    const menuState = Object.fromEntries(['notesOpen', 'controlsMenuOpen', 'optionsMenuOpen', 'subtitlesMenuOpen',
        'audioMenuOpen', 'speedMenuOpen', 'statisticsMenuOpen', 'castDevicesMenuOpen', 'sideDrawerOpen',
        'streamGuideOpen', 'qualityWarning', 'skipSegmentsMenuOpen'].map(name => [name, false]));
    assert.equal(vm.runInNewContext(menuExpression, menuState), false);
    assert.equal(vm.runInNewContext(menuExpression, { ...menuState, streamGuideOpen: 'sound' }), true,
        'Typed subtitle and intro consumers keep a boolean while direct sound help is open');
    const guard = playerSource.match(/const currentBrowserPlayback = ([^\n]+);/);
    assert.ok(guard);
    const selected = {};
    const owned = { managedBrowser: true, routeActive: true, routeFocused: true, playbackFailed: false,
        player: { selected }, video: { state: { streamSelection: selected, stream: {} } } };
    for (const [context, expected] of [[owned, true],
        [{ ...owned, managedBrowser: false }, false], [{ ...owned, routeActive: false, routeFocused: false }, false],
        [{ ...owned, playbackFailed: true }, false],
        [{ ...owned, video: { state: { streamSelection: {}, stream: {} } } }, false],
        [{ ...owned, video: { state: { streamSelection: selected, stream: null } } }, false]]) {
        assert.equal(vm.runInNewContext(`Boolean(${guard[1]})`, context), expected);
    }
    const callback = playerSource.match(/const onAudioMenuRequested = React.useCallback\(([\s\S]*?), \[[^\n]+\]\);/);
    assert.ok(callback, 'The player has one shared audio-menu request callback');
    assert.match(playerSource, /useShortcut\('audioMenu', onAudioMenuRequested\)/);
    assert.match(playerSource, /onToggleAudioMenu=\{onAudioMenuRequested\}/);
    for (const [audioTracks, canShowSoundHelp, expected] of [
        [[], true, [['close'], ['guide', 'sound']]],
        [[], false, [['close']]],
        [[{ id: 'en' }], true, [['close'], ['audio']]],
        [[{ id: 'en' }], false, [['close'], ['audio']]],
    ]) {
        const calls = [];
        const context = { video: { state: { audioTracks } }, currentBrowserPlayback: canShowSoundHelp,
            closeMenus: () => calls.push(['close']), toggleAudioMenu: () => calls.push(['audio']),
            setStreamGuideOpen: (value) => calls.push(['guide', value]) };
        vm.runInNewContext(`(${callback[1]})()`, context);
        assert.deepEqual(calls, expected);
    }
    assert.equal(playerGuide({ streamGuideOpen: 'sound' }).props.soundHelpRequested, true);
    assert.equal(playerGuide({ streamGuideOpen: true }).props.soundHelpRequested, false);
});
