// Actual Player callbacks and StreamsList render paths; no browser/provider acceptance claim.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const babel = require('@babel/core');
const { episodePlaybackState } = require('../src/common/episodeAutoplay');

const playerFile = path.join(__dirname, '../src/routes/Player/Player.js');
const playerText = fs.readFileSync(playerFile, 'utf8');
const playerSource = ts.createSourceFile(playerFile, playerText, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JSX);
const callbacks = new Map();
let nextShortcut;
(function visit(node) {
    if (ts.isVariableDeclaration(node) && node.initializer && node.name.getText(playerSource).match(/^(handleNextVideoNavigation|onNextVideoRequested|onEnded|outroControls)$/)) {
        callbacks.set(node.name.getText(playerSource), node.initializer.getText(playerSource));
    }
    if (ts.isCallExpression(node) && node.expression.getText(playerSource) === 'useShortcut' && node.arguments[0]?.text === 'playNext') {
        nextShortcut = node.arguments[1].getText(playerSource);
    }
    ts.forEachChild(node, visit);
})(playerSource);
assert.equal(callbacks.size, 4);
assert.equal(typeof nextShortcut, 'string');

const candidate = (overrides = {}) => ({ id: 'qa-next:show:1:2', season: 1, episode: 2, upcoming: false,
    deepLinks: { metaDetailsStreams: '#/metadetails/series/qa-next%3Ashow/qa-next%3Ashow%3A1%3A2' }, ...overrides });
const plain = value => JSON.parse(JSON.stringify(value));
function playerFixture({ next = candidate(), bingeWatching = true, isEpg = false } = {}) {
    const calls = [];
    const env = { React: { useCallback: fn => fn }, episodePlaybackState, isEpg,
        introSession: { id: 'source-a' }, completedPlaybackSession: { current: null },
        skipProps: {}, savedSegments: null, useIntroSkip: props => props,
        player: { nextVideo: next }, profile: { settings: { bingeWatching } },
        navigate: (...args) => calls.push(['navigate', ...plain(args)]), goBack: () => calls.push(['back']),
        nextVideo: () => calls.push(['next']), ended: () => calls.push(['ended']),
        cancelKeyboardSeek: () => calls.push(['cancel-seek']), closeMenus: () => calls.push(['close']),
        toPath: href => href.replace(/^#/, '') };
    env.handleNextVideoNavigation = vm.runInNewContext(callbacks.get('handleNextVideoNavigation'), env);
    const callback = name => vm.runInNewContext(name === 'shortcut' ? nextShortcut : callbacks.get(name), env);
    return { calls, run: name => callback(name)(), changeSession: () => { env.introSession = { id: 'source-b' }; },
        outro: () => { env.onEnded = callback('onEnded'); return vm.runInNewContext(callbacks.get('outroControls'), env); } };
}
for (const entry of ['onNextVideoRequested', 'onEnded', 'shortcut']) {
    test('chooser-only next episode carries safe automatic intent through ' + entry, () => {
        const f = playerFixture(); f.run(entry);
        const navigation = f.calls.find(call => call[0] === 'navigate');
        assert.deepEqual(navigation, ['navigate', candidate().deepLinks.metaDetailsStreams.slice(1),
            { replace: true, state: { streamioEpisodeAutoplay: { id: candidate().id } } }]);
        assert.equal(f.calls.filter(call => call[0] === 'next').length, 1);
    });
}
test('explicit next still carries episode intent when binge watching is disabled', () => {
    const f = playerFixture({ bingeWatching: false }); f.run('onNextVideoRequested');
    assert.deepEqual(f.calls.find(call => call[0] === 'navigate')[2].state,
        { streamioEpisodeAutoplay: { id: candidate().id } });
});
test('an ended episode with binge watching disabled returns without automatic intent', () => {
    const f = playerFixture({ bingeWatching: false }); f.run('onEnded');
    assert.deepEqual(f.calls, [['ended'], ['next'], ['back']]);
});
test('a cached next-player route remains direct and receives no synthetic approval', () => {
    const next = candidate(); next.deepLinks.player = '#/player/cached-next';
    const f = playerFixture({ next }); f.run('onEnded');
    assert.deepEqual(f.calls.find(call => call[0] === 'navigate'), ['navigate', '/player/cached-next', { replace: true }]);
});
test('upcoming and incomplete episode metadata never acquire automatic intent', () => {
    for (const next of [candidate({ upcoming: true }), candidate({ season: undefined }), candidate({ episode: 1.5 })]) {
        const f = playerFixture({ next }); f.run('onNextVideoRequested');
        assert.deepEqual(f.calls.find(call => call[0] === 'navigate'), ['navigate', next.deepLinks.metaDetailsStreams.slice(1), { replace: true }]);
    }
});
test('live programmes and an absent next video retain their existing boundaries', () => {
    const live = playerFixture({ isEpg: true }); live.run('onNextVideoRequested'); live.run('shortcut'); live.run('onEnded');
    assert.deepEqual(live.calls, [['close'], ['ended']]);
    const last = playerFixture({ next: null }); last.run('onNextVideoRequested'); last.run('onEnded');
    assert.deepEqual(last.calls, [['ended'], ['back']]);
});

const listFile = path.join(__dirname, '../src/routes/MetaDetails/StreamsList/StreamsList.js');
const listCode = babel.transformSync(fs.readFileSync(listFile, 'utf8'), {
    babelrc: false, configFile: false, presets: [require.resolve('@babel/preset-react')],
}).code;
const EpisodePicker = () => null;
const Stream = () => null; Stream.Placeholder = () => null;
const hooks = { ...React, useMemo: fn => fn(), useCallback: fn => fn, useEffect: () => {},
    useRef: () => ({ current: null }), useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}] };
const provider = (state = 'Ready') => ({ addon: { transportUrl: 'https://fixture.invalid/manifest.json', manifest: { name: 'Fixture' } },
    content: { type: state, content: state === 'Err' ? { type: 'Env' } : [] } });
function renderList(type, streams, managed = true, video = { id: 'qa-native:anime:1:1' }) {
    const calls = [], navigations = [];
    const deps = {
        react: hooks,
        'stremio/common/workspaceUiCopy': require('../src/common/workspaceUiCopy'),
        'stremio/common/sourceLabel': require('../src/common/sourceLabel'),
        'react-router': { useNavigate: () => (...args) => navigations.push(args), useParams: () => ({}), useLocation: () => ({ key: 'fixture', state: null }) },
        'stremio-router/toPath': { default: value => value.replace(/^#/, '') }, 'stremio-router': { useGoBack: () => () => {} },
        'react-i18next': { useTranslation: () => ({ i18n: { language: 'en' }, t: key => key }) },
        '@stremio/stremio-icons/react': { default: () => null },
        'stremio/components': { Button: 'button', Image: () => null, MultiselectMenu: () => null },
        'stremio/core': { useCore: () => ({ transport: {} }) },
        'stremio/common': { usePlatform: () => ({ name: 'web' }), useProfile: () => ({ auth: null, settings: { playerType: null } }) },
        'stremio/common/useWorkspaceAccess': { default: () => managed ? { accountId: 'fixture-account' } : null },
        'stremio/core/accountStorage': { isWebsiteAccount: () => managed, getActiveAccountId: () => 'fixture-account' },
        '../../Player/subtitleSourceHandoff': require('../src/routes/Player/subtitleSourceHandoff'),
        '../../Player/playbackPolicy': require('../src/routes/Player/playbackPolicy'),
        './streamListState': require('../src/routes/MetaDetails/StreamsList/streamListState'),
        './useEpisodeAutoplay': () => ({ status: 'idle', cancel() {} }),
        './Stream': Stream, './styles': new Proxy({}, { get: (_target, key) => key }),
        '../EpisodePicker': { default: EpisodePicker }, '/assets/images/empty.png': 'empty.png',
    };
    const module = { exports: {} };
    vm.runInNewContext(listCode, { module, URLSearchParams, require: name => name in deps ? deps[name] : require(name),
        localStorage: { getItem: () => null }, sessionStorage: { getItem: () => null } }, { filename: listFile });
    const tree = module.exports({ type, streams, video,
        onEpisodeSearch: (...args) => calls.push(args) });
    const pickers = [], backButtons = [];
    (function visit(node) {
        if (!React.isValidElement(node)) return;
        if (node.type === EpisodePicker) pickers.push(node);
        if (node.type === 'button' && node.props['aria-label'] === 'Back to episodes') backButtons.push(node);
        React.Children.forEach(node.props.children, visit);
    })(tree);
    return { pickers, calls, backButtons, navigations };
}
const seasonsFile = path.join(__dirname, '../src/common/useSeasons.ts');
const seasonsCode = ts.transpileModule(fs.readFileSync(seasonsFile, 'utf8'), {
    fileName: seasonsFile, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const seasonsModule = { exports: {} };
vm.runInNewContext(seasonsCode, { module: seasonsModule, exports: seasonsModule.exports, require(name) {
    if (name === 'react') return { useMemo: fn => fn() };
    if (name === 'react-i18next') return { useTranslation: () => ({ t: key => key }) };
    throw Error(name);
} });
for (const season of [undefined, 0, 2]) test('managed Back to episodes reopens its exact group: ' + String(season), () => {
    const video = { id: 'opaque-current', season, episode: season === undefined ? undefined : 1,
        deepLinks: { metaDetailsVideos: '#/detail/anime/provider%3Ashow' } };
    const f = renderList('anime', [provider()], true, video);
    assert.equal(f.backButtons.length, 1, 'the actual managed source screen exposes the native return control');
    f.backButtons[0].props.onClick();
    assert.equal(f.navigations.length, 1);
    const query = new URL(f.navigations[0][0], 'https://fixture.invalid').searchParams.get('season');
    const selection = query === 'other' ? 'other' : query === null ? null : Number(query);
    const reopened = seasonsModule.exports.default([video, { id: 'regular', season: 1, episode: 1 }], selection, null);
    assert.equal(reopened.selectedSeason, season === undefined ? 'other' : season);
    assert.deepEqual(Array.from(reopened.videos, item => item.id), [video.id], 'returning before playback has saved progress must not lose an unnumbered episode');
    assert.equal(f.navigations[0][1].replace, true);
});

for (const scenario of [
    { name: 'managed successful empty response', streams: [provider()] },
    { name: 'managed provider error', streams: [provider('Err')] },
    { name: 'managed missing providers', streams: [] },
    { name: 'legacy missing providers', streams: [], managed: false },
    { name: 'legacy provider error', streams: [provider('Err')], managed: false },
]) {
    test('native Anime retains the episode recovery picker for ' + scenario.name, () => {
        const f = renderList('anime', scenario.streams, scenario.managed);
        assert.equal(f.pickers.length, 1, 'Native Anime must offer the same recovery picker as Series');
        f.pickers[0].props.onSubmit(0, 0);
        assert.deepEqual(f.calls, [[0, 0]], 'The actual picker forwards zero coordinates to the route owner');
    });
}
test('recovery picker remains available for Series and absent for non-episodic content', () => {
    assert.equal(renderList('series', [provider()]).pickers.length, 1);
    for (const type of ['movie', 'tv', 'channel']) assert.equal(renderList(type, [provider()]).pickers.length, 0, type);
});


test('outro endpoint delegates to the actual existing Player completion policy', () => {
    for (const scenario of [{ bingeWatching: true }, { bingeWatching: false }, { next: null }]) {
        const f = playerFixture(scenario);
        const outro = f.outro();
        assert.equal(typeof outro.onVideoEnd, 'function');
        outro.onVideoEnd();
        if (scenario.bingeWatching === true) assert.deepEqual(f.calls.find(call => call[0] === 'navigate'),
            ['navigate', candidate().deepLinks.metaDetailsStreams.slice(1), { replace: true, state: { streamioEpisodeAutoplay: { id: candidate().id } } }]);
        else assert.equal(f.calls.filter(call => call[0] === 'back').length, 1);
        assert.equal(f.calls.filter(call => call[0] === 'ended').length, 1);
    }
});

test('native ended and explicit endpoint completion cannot advance the same playback session twice', () => {
    for (const nativeFirst of [false, true]) {
        const f = playerFixture(), outro = f.outro();
        assert.equal(typeof outro.onVideoEnd, 'function');
        if (nativeFirst) f.run('onEnded');
        outro.onVideoEnd();
        f.run('onEnded');
        assert.equal(f.calls.filter(call => call[0] === 'ended').length, 1);
        assert.equal(f.calls.filter(call => call[0] === 'next').length, 1);
        assert.equal(f.calls.filter(call => call[0] === 'navigate').length, 1);
    }
});

test('completion guard resets for a different loaded session and leaves live-ended policy unchanged', () => {
    const f = playerFixture(); f.run('onEnded'); f.run('onEnded');
    assert.equal(f.calls.filter(call => call[0] === 'ended').length, 1);
    f.changeSession(); f.run('onEnded');
    assert.equal(f.calls.filter(call => call[0] === 'ended').length, 2);
    const live = playerFixture({ isEpg: true }); live.run('onEnded'); live.run('onEnded');
    assert.deepEqual(live.calls, [['ended'], ['ended']]);
});
