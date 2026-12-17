// Deterministic source-choice integration fixtures; not a native playback receipt.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const React = require('react');
const babel = require('@babel/core');
const { getSourceFormat, getSourceResolutionLabel, comparePlaybackSources } = require('../src/routes/Player/playbackPolicy');

const loadComponent = (relative, mocks) => {
    const code = babel.transformSync(fs.readFileSync(path.join(__dirname, '../src', relative), 'utf8'), {
        babelrc: false, configFile: false, presets: [require.resolve('@babel/preset-react')],
    }).code;
    const context = { module: { exports: {} }, require: (name) => name in mocks ? mocks[name] : require(name) };
    vm.runInNewContext(code, context);
    return context.module.exports;
};
const plainHooks = { ...React, useMemo: (callback) => callback(), useCallback: (callback) => callback, useEffect: () => {} };
const styles = new Proxy({}, { get: (_, key) => key });
const binaryState = () => [false, () => {}, () => {}, () => {}];
const findElement = (node, predicate) => {
    if (!React.isValidElement(node)) return null;
    if (predicate(node)) return node;
    for (const child of React.Children.toArray(node.props.children)) {
        const match = findElement(child, predicate);
        if (match) return match;
    }
    return null;
};
const videoFixture = ({ deepLinks, mobile = false, isEpg = false, episode = {}, i18nInstance = null } = {}) => {
    const calls = [];
    const component = loadComponent('components/Video/Video.js', {
        react: plainHooks,
        '../../common/interfaceLanguage': require('../src/common/interfaceLanguage'),
        'stremio/common/episodeAutoplay': require('../src/common/episodeAutoplay'),
        'react-i18next': { useTranslation: () => ({ t: i18nInstance ? i18nInstance.t.bind(i18nInstance) : (key) => key, i18n: i18nInstance || { language: 'en-US' } }) },
        'stremio/translations/sourceLanguage': require('../src/translations/sourceLanguage'),
        'react-router': { useNavigate: () => (...args) => calls.push(['navigate', ...JSON.parse(JSON.stringify(args))]) },
        'stremio-router/toPath': { default: (value) => value.replace(/^#/, '') },
        'stremio/common/useRouteFocused': { default: () => true },
        '@stremio/stremio-icons/react': { default: 'icon' },
        'stremio/components': { Button: 'button', Image: 'img', Popup: 'popup' },
        'stremio/common/useBinaryState': binaryState,
        'stremio/common/useProfile': () => ({ settings: { hideSpoilers: false, interfaceLanguage: 'en' } }),
        'stremio/common/Platform': { usePlatform: () => ({ isMobile: mobile }) },
        'stremio/common/EPG': { formatEpgTimeRange: () => '' },
        'stremio/common/interfaceScale': { getInterfaceRect: () => ({}) },
        './VideoPlaceholder': () => null,
        './styles': styles,
    });
    const popup = component({ deepLinks, isEpg, ...episode, onSelect: () => calls.push(['select']) });
    const label = popup.props.renderLabel({});
    return { calls, button: findElement(label, (node) => node.props.className === 'play-button-container') };
};
const click = (button, calls) => button.props.onClick({
    preventDefault: () => calls.push(['preventDefault']), stopPropagation: () => calls.push(['stopPropagation']),
});

test('explicit scan metadata is preserved without changing numeric filtering/ranking inputs', () => {
    for (const [name, resolution, scan, label] of [
        ['720p', 720, 'p', '720p'], ['1080i', 1080, 'i', '1080i'], ['1080p', 1080, 'p', '1080p'],
        ['2160p', 2160, 'p', '4K'], ['2160i', 2160, 'i', '2160i'], ['4K', 2160, null, '4K'],
        ['FHD', 1080, null, '1080'], ['1080i 1080p', 1080, null, '1080'], ['unlabelled', null, null, null],
    ]) {
        const format = getSourceFormat({ name });
        assert.equal(format.resolution, resolution, name);
        assert.equal(format.scanType, scan, name);
        assert.equal(getSourceResolutionLabel(format), label, name);
    }
    assert.equal(getSourceResolutionLabel(getSourceFormat({ name: '4K' }), false), '2160');
    assert.equal(comparePlaybackSources({ name: '1080i H264 AAC' }, { name: '1080p H264 AAC' }, true), 0);
});

test('picker resolution and player quality guard agree for interlaced and conflicting labels', () => {
    const { getPlaybackQuality, getSourceFormat, canLoadStream } = require('../src/routes/Player/playbackPolicy');
    const { getSourceChoices } = require('../src/routes/MetaDetails/StreamsList/streamListState');
    for (const [name, resolution, level, visible, needsApproval] of [
        ['2160i', 2160, '4k', true, true], ['4320i', 4320, 'above4k', false, true],
        ['8K source 1080p', 4320, 'above4k', false, true], ['1080p 4K remaster', 1080, 'standard', true, false],
        ['3840x2160', 2160, '4k', true, true], ['3840×2160', 2160, '4k', true, true],
    ]) {
        const source = { name };
        const quality = getPlaybackQuality(source);
        assert.equal(getSourceFormat(source).resolution, resolution, name);
        assert.equal(quality.level, level, name);
        assert.equal(getSourceChoices([source], 2160).all.includes(source), visible, name);
        assert.equal(canLoadStream(quality, 'source', null), !needsApproval, name);
        assert.equal(canLoadStream(quality, 'source', 'source'), visible, name);
    }
});

test('episode Play opens source choice ahead of a cached player link with existing history behavior', () => {
    const deepLinks = { metaDetailsStreams: '#/metadetails/series/title/episode', player: '#/player/cached' };
    for (const mobile of [false, true]) {
        const fixture = videoFixture({ deepLinks, mobile });
        assert.equal(fixture.button.props.title, 'streamioSources:chooseSource');
        click(fixture.button, fixture.calls);
        assert.deepEqual(fixture.calls, [
            ['preventDefault'], ['stopPropagation'], ['select'],
            ['navigate', '/metadetails/series/title/episode', { replace: !mobile }],
        ]);
    }
});

test('chooser-only episodes expose Play; player-only entries retain the direct fallback; missing routes expose none', () => {
    const chooser = videoFixture({ deepLinks: { metaDetailsStreams: '#/metadetails/series/title/episode' } });
    assert.ok(chooser.button);
    click(chooser.button, chooser.calls);
    assert.deepEqual(chooser.calls.at(-1), ['navigate', '/metadetails/series/title/episode', { replace: true }]);
    for (const metaDetailsStreams of [undefined, null, '']) {
        const direct = videoFixture({ deepLinks: { metaDetailsStreams, player: '#/player/fallback' } });
        assert.equal(direct.button.props.title, 'CTX_WATCH');
        click(direct.button, direct.calls);
        assert.deepEqual(direct.calls.at(-1), ['navigate', '/player/fallback']);
    }
    const live = videoFixture({ isEpg: true, deepLinks: { metaDetailsStreams: '#/metadetails/tv/live', player: '#/player/live' } });
    click(live.button, live.calls);
    assert.deepEqual(live.calls.at(-1), ['navigate', '/player/live']);
    assert.equal(videoFixture({ isEpg: true, deepLinks: { metaDetailsStreams: '#/metadetails/tv/live' } }).button, null);
    for (const deepLinks of [undefined, {}, { metaDetailsStreams: '', player: '' }]) {
        assert.equal(videoFixture({ deepLinks }).button, null);
    }
});

const streamFixture = ({ language = 'en', playerType = 'vlc', shellActive = false, canMarkWatched = false, i18nInstance = null } = {}) => {
    const calls = [];
    const translations = require('../src/translations/streamioSources.en.json');
    const component = loadComponent('routes/MetaDetails/StreamsList/Stream/Stream.js', {
        react: plainHooks,
        'stremio/common/sourceLabel': require('../src/common/sourceLabel'),
        '@stremio/stremio-icons/react': { default: 'icon' },
        i18next: i18nInstance || { language, t: (key) => translations[key.replace(/^streamioSources:/, '')] || key },
        'stremio/translations/sourceLanguage': require('../src/translations/sourceLanguage'),
        'stremio/core': { useCore: () => ({ transport: { dispatch: (action) => calls.push(['dispatch', action]) } }) },
        'stremio/common': {
            useProfile: () => ({ settings: { playerType } }),
            usePlatform: () => ({ name: 'web', shell: { active: shellActive } }),
            useToast: () => ({ show: (value) => calls.push(['toast', value]) }),
            useBinaryState: binaryState,
        },
        'stremio/components': { Button: 'button', Image: 'img', Popup: 'popup' },
        'stremio/components/MetaPreview/ActionButton': 'action',
        'stremio/common/useRouteFocused': { default: () => true },
        './StreamPlaceholder': () => null,
        './styles': styles,
    });
    const popup = component({ videoId: 'episode-current', videoReleased: undefined, name: '1080p',
        internalPlayerState: { streamioSubtitleSwitch: 'fixture-token' },
        externalPlayerCallbackCanMarkWatched: canMarkWatched,
        deepLinks: { player: '#/player/current', externalPlayer: playerType === null ? null : { openPlayer: { web: 'vlc://fixture' } } },
        onClick: () => calls.push(['clicked']),
    });
    return { calls, label: popup.props.renderLabel({}) };
};

test('external launch toast is informational and English while existing watched policy is unchanged', () => {
    for (const language of ['en', 'ar']) {
        const fixture = streamFixture({ language });
        fixture.label.props.onClick({ nativeEvent: {} });
        const toast = fixture.calls.find(([kind]) => kind === 'toast')[1];
        const copy = require('../src/translations/streamioSources.en.json');
        assert.equal(toast.type, 'info');
        assert.equal(toast.title, copy.externalPlayerLaunchAttempt);
        assert.doesNotMatch(toast.title, /Stream opened in external player/);
        const dispatch = fixture.calls.find(([kind]) => kind === 'dispatch')[1];
        assert.equal(dispatch.args.action, 'MarkVideoAsWatched');
        assert.equal(dispatch.args.args[0].id, 'episode-current');
        assert.equal(dispatch.args.args[1], true);
        assert.deepEqual(fixture.calls.at(-1), ['clicked']);
    }
});

test('external copy change preserves native Infuse callback, internal-player and prevented-click boundaries', () => {
    const infuse = streamFixture({ playerType: 'infuse', shellActive: true, canMarkWatched: true });
    infuse.label.props.onClick({ nativeEvent: {} });
    assert.equal(infuse.calls.some(([kind]) => kind === 'dispatch'), false);
    assert.equal(infuse.calls.some(([kind]) => kind === 'toast'), true);
    const internal = streamFixture({ playerType: null });
    internal.label.props.onClick({ nativeEvent: {} });
    assert.deepEqual(internal.calls, [['clicked']]);
    assert.equal(internal.label.props.state.streamioSubtitleSwitch, 'fixture-token');
    assert.equal(infuse.label.props.state, undefined);
    const prevented = streamFixture();
    prevented.label.props.onClick({ nativeEvent: { togglePopupPrevented: true } });
    assert.deepEqual(prevented.calls, []);
});

// Use the current production English-only policy for real translator fixtures.
test('source-choice copy preserves English-only policy after legacy locale requests', async () => {
    const i18n = require('i18next').createInstance();
    const english = require('../src/translations/streamioSources.en.json');
    const { interfaceI18nOptions } = require('../src/common/interfaceLanguage');
    await i18n.init(interfaceI18nOptions);
    assert.deepEqual(Object.keys(i18n.options.resources), ['en-US']);
    try {
        for (const language of ['ar-AR', 'ar', 'ar-SA', 'ara', 'en-US', 'en', 'en-GB']) {
            await i18n.changeLanguage(language);
            const languageBefore = i18n.language;
            const expected = english;
            const stream = streamFixture({ i18nInstance: i18n });
            stream.label.props.onClick({ nativeEvent: {} });
            assert.equal(stream.calls.find(([kind]) => kind === 'toast')[1].title, expected.externalPlayerLaunchAttempt, language);
            const video = videoFixture({ i18nInstance: i18n, deepLinks: { metaDetailsStreams: '#/metadetails/series/title/episode' } });
            assert.equal(video.button.props.title, expected.chooseSource, language);
            assert.equal(i18n.language, languageBefore, 'A source-copy lookup must not change the global language');
        }
    } finally { i18n.off(); }
});


test('an episode Play forwards one automatic intent and upcoming/EPG entries do not', () => {
    const deepLinks = { metaDetailsStreams: '#/metadetails/series/title/e7', player: '#/player/cached' };
    const fixture = videoFixture({ deepLinks, episode: { id: 'e7', season: 1, episode: 7 } });
    click(fixture.button, fixture.calls);
    assert.deepEqual(fixture.calls.at(-1)[2].state, { streamioEpisodeAutoplay: { id: 'e7' } });
    const future = videoFixture({ deepLinks, episode: { id: 'e7', season: 1, episode: 7, upcoming: true } });
    click(future.button, future.calls);
    assert.equal(future.calls.at(-1)[2].state, undefined);
});
