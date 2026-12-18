const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');
const { getPrivateHttpsPlaybackSettings } = require('../src/routes/Player/privateHttpsPlayback');
const { isManagedBrowserPlayback, getPlaybackRecovery, getSourceRecoveryPath, recoverToSources, createPlaybackLoadGate } = require('../src/routes/Player/playbackRecovery');

test('browser recovery excludes native, shell, cast and configured external players', () => {
    const browser = { managed: true, shellActive: false, casting: false, external: false, playerType: null };
    assert.equal(isManagedBrowserPlayback(browser), true);
    for (const override of [{ managed: false }, { shellActive: true }, { casting: true }, { external: true }, { playerType: 'vlc' }]) {
        assert.equal(isManagedBrowserPlayback({ ...browser, ...override }), false);
    }
});

test('recovery selects a strictly lower offered cap and makes no codec guarantee', () => {
    assert.equal(getPlaybackRecovery(2160).lowerQuality, 1080);
    assert.equal(getPlaybackRecovery(1440).lowerQuality, 1080);
    assert.equal(getPlaybackRecovery(1080).lowerQuality, 720);
    assert.equal(getPlaybackRecovery(720).lowerQuality, 480);
    assert.equal(getPlaybackRecovery(480).lowerQuality, null);
    assert.equal(getPlaybackRecovery(null).lowerQuality, 720);
    assert.match(getPlaybackRecovery(1080).message, /may be unavailable/);
});

test('source recovery uses only the current core video local details link', () => {
    const make = (link) => ({ metaItem: { type: 'Ready', content: { videos: [
        { id: 'other', deepLinks: { metaDetailsStreams: '#/metadetails/series/other' } },
        { id: 'current', deepLinks: { metaDetailsStreams: link } },
    ] } } });
    assert.equal(getSourceRecoveryPath(make('#/metadetails/series/title/current'), 'current'), '/metadetails/series/title/current');
    assert.equal(getSourceRecoveryPath(make('#/detail/movie/title/current'), 'current'), '/detail/movie/title/current');
    for (const link of ['https://provider.invalid/private-token', '//provider.invalid/x', '#/player/encoded', '/detail/\\evil']) {
        assert.equal(getSourceRecoveryPath(make(link), 'current'), null);
    }
    assert.equal(getSourceRecoveryPath(make('#/metadetails/movie/title/current'), 'missing'), null);
    assert.equal(getSourceRecoveryPath({ metaItem: { type: 'Loading' } }, 'current'), null);
});

test('explicit source recovery leaves quality and library state untouched', () => {
    const calls = [];
    recoverToSources({ sourcePath: '/metadetails/movie/test/test',
        navigate: (...args) => calls.push(['navigate', ...args]), goBack: () => calls.push(['back']),
        storage: { setItem: (...args) => calls.push(['storage', ...args]) },
        notifyQuality: (...args) => calls.push(['quality', ...args]), onLeave: () => calls.push(['leave']),
    });
    assert.deepEqual(calls, [['leave'], ['navigate', '/metadetails/movie/test/test', { replace: true }]]);
});

test('lower-quality recovery updates only the quality hint, then returns without loading or retrying media', () => {
    const calls = [];
    recoverToSources({ sourcePath: null, navigate: () => assert.fail('No invented route'),
        goBack: () => calls.push(['back']), storage: { setItem: (...args) => calls.push(['storage', ...args]) },
        notifyQuality: (...args) => calls.push(['quality', ...args]), onLeave: () => calls.push(['leave']),
    }, 720);
    assert.deepEqual(calls, [['storage', 'streamio-quality-max', '720'], ['quality', 720], ['leave'], ['back']]);
    calls.length = 0;
    recoverToSources({ sourcePath: null, navigate() {}, goBack: () => calls.push('back'),
        storage: { setItem() { throw Error('Storage disabled'); } },
        notifyQuality: (value) => calls.push(value), onLeave() {},
    }, 480);
    assert.deepEqual(calls, [480, 'back']);
});

test('managed quality recovery persists before navigation and is isolated by account on a fresh mount', () => {
    const { getSourcePreferenceKey, readSourceFilters, saveSourceFilters } = require('../src/routes/MetaDetails/StreamsList/streamListState');
    const data = new Map();
    const localStorage = { getItem: (key) => data.get(key), setItem: (key, value) => data.set(key, value) };
    const accountA = getSourcePreferenceKey('synthetic-a');
    const accountB = getSourcePreferenceKey('synthetic-b');
    const sessionData = new Map();
    saveSourceFilters(localStorage, accountA, { maxQuality: 2160, minQuality: 1080, subtitleLanguage: 'ar', requireSubtitles: true, includeUnknownSubtitles: false });
    saveSourceFilters(localStorage, accountB, { maxQuality: 480, subtitleLanguage: 'en' });
    const accountBOriginal = data.get(accountB);
    const storage = { setItem: (key, value) => sessionData.set(key, value) };
    const calls = [];
    const recover = (resolution) => recoverToSources({ sourcePath: '/metadetails/movie/test/test', storage, localStorage,
        managed: true, preferenceKey: accountA, notifyQuality: (...args) => calls.push(args), onLeave: () => {},
        navigate: () => calls.push(readSourceFilters(localStorage, accountA).maxQuality) }, resolution);
    recover(720);
    assert.equal(calls.at(-1), 720);
    const saved = readSourceFilters(localStorage, accountA);
    assert.equal(saved.minQuality, 720);
    assert.equal(saved.subtitleLanguage, 'ar');
    assert.equal(saved.requireSubtitles, true);
    assert.equal(saved.includeUnknownSubtitles, false);
    assert.equal(data.get(accountB), accountBOriginal);
    assert.equal(sessionData.has('streamio-quality-max'), false);
    const accountAOriginal = data.get(accountA);
    recover(4320);
    recover();
    assert.equal(data.get(accountA), accountAOriginal);
});

test('settings completion starts a waiting request once and later settings refresh does not restart it', () => {
    for (const status of ['Ready', 'Err']) {
        const gate = createPlaybackLoadGate();
        const identity = [null, { selected: true }, { type: 'Ready' }, []];
        let loads = 0;
        let resets = 0;
        for (const settings of ['Loading', 'Loading', status, status, 'Loading', status]) {
            const decision = gate(identity, settings !== 'Loading');
            if (decision.load) loads++;
            if (decision.reset) resets++;
        }
        assert.equal(loads, 1);
        assert.equal(resets, 1);
        const nextSource = [...identity];
        nextSource[1] = { selected: 'new' };
        assert.deepEqual(gate(nextSource, true), { reset: true, load: true });
    }
});

// Run the actual Player load effects with stable model references. This checks
// the dependency wiring as well as the gate, without any decoder or network.
const playerSource = fs.readFileSync(path.join(__dirname, '../src/routes/Player/Player.js'), 'utf8').replace(/\r\n/g, '\n');
const effectsStart = playerSource.indexOf('    const playbackLoadGate =');
const playerAst = ts.createSourceFile('Player.js', playerSource, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JSX);
let effectsEnd = -1;
(function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(playerAst) === 'React.useEffect'
        && node.arguments[0]?.getText(playerAst).includes('const decision = playbackLoadGate.current(')) effectsEnd = node.parent.getEnd();
    ts.forEachChild(node, visit);
})(playerAst);
assert.ok(effectsStart > 0 && effectsEnd > effectsStart);
const playerLoadEffects = vm.runInNewContext(`(environment) => {
    const introStart = { current: null };
    const { React, createPlaybackLoadGate, getPrivateHttpsPlaybackSettings, window, streamingServer, player, streamSubtitles, forceTranscoding,
        casting, cancelKeyboardSeek, playbackAllowed, setError, video, isEpg, settings, platform, services } = environment;
    const { load: loadVideo, unload: unloadVideo } = video;
    ${playerSource.slice(effectsStart, effectsEnd)}
}`);
const playerFixture = (status) => {
    const effects = [];
    let cursor = 0;
    let ref;
    const calls = { loads: [], selections: [], unloads: 0 };
    const environment = {
        React: {
            useRef: (value) => ref || (ref = { current: value }),
            useEffect: (setup, deps) => {
                const previous = effects[cursor];
                const changed = !previous || deps.some((value, index) => value !== previous.deps[index]);
                effects[cursor++] = { setup, deps, cleanup: previous?.cleanup, changed };
            },
        },
        createPlaybackLoadGate, getPrivateHttpsPlaybackSettings,
        window: { location: { origin: 'http://127.0.0.1:18080' } },
        streamingServer: { baseUrl: null, settings: { type: status } },
        player: { selected: { streamRequest: { path: { id: 'current' } } }, stream: { type: 'Ready', content: { url: 'https://example.invalid/video' } },
            libraryItem: { state: { video_id: 'current', timeOffset: 84000 } } },
        streamSubtitles: [], forceTranscoding: false, casting: false, playbackAllowed: true,
        cancelKeyboardSeek() {}, setError() {}, isEpg: false,
        video: { unload: () => calls.unloads++, load: (value, _options, selection) => { calls.loads.push(value); calls.selections.push(selection); } },
        settings: {}, platform: { name: 'web', shell: { active: false, capabilities: {} } }, services: { chromecast: { active: false } },
    };
    return { environment, calls,
        render(nextStatus) {
            if (nextStatus) environment.streamingServer.settings = { type: nextStatus };
            cursor = 0;
            playerLoadEffects(environment);
            for (const effect of effects) if (effect.changed) { effect.cleanup?.(); effect.cleanup = effect.setup(); }
        },
        replayEffects() {
            for (const effect of effects) effect.cleanup?.();
            for (const effect of effects) effect.cleanup = effect.setup();
        },
    };
};

test('actual Player dependencies resume Loading→Ready and Loading→Err without interrupting subsequent playback', () => {
    for (const status of ['Ready', 'Err']) {
        const f = playerFixture('Loading');
        f.render();
        assert.equal(f.calls.loads.length, 0);
        f.render(status);
        assert.equal(f.calls.loads.length, 1);
        assert.equal(f.calls.loads[0].time, 84000, 'saved playback position is preserved');
        assert.equal(f.calls.selections[0], f.environment.player.selected, 'engine load is bound to the exact core source selection');
        f.render('Loading');
        f.render(status);
        assert.equal(f.calls.loads.length, 1);
        assert.equal(f.calls.unloads, 1);
    }
});

test('progress and settings updates leave playback alone until the selected source changes', () => {
    const f = playerFixture('Ready');
    f.render();
    const { player, settings, platform } = f.environment;
    player.libraryItem = { state: { video_id: 'current', timeOffset: 95000 } };
    settings.hardwareDecoding = true;
    platform.shell = { ...platform.shell };
    f.render();
    assert.equal(f.calls.loads.length, 1);
    assert.equal(f.calls.unloads, 1);

    player.selected = { ...player.selected };
    f.render();
    assert.equal(f.calls.unloads, 2);
    assert.equal(f.calls.loads.length, 2);
    assert.equal(f.calls.loads[1].time, 95000);
    assert.equal(f.calls.loads[1].hardwareDecoding, true);
});

test('actual Player cleanup resets the gate for StrictMode recreation of the video engine', () => {
    const f = playerFixture('Ready');
    f.render();
    assert.equal(f.calls.loads.length, 1);
    f.replayEffects();
    assert.equal(f.calls.loads.length, 2);
    assert.equal(f.calls.loads[1].time, 84000);
});

const errorSource = fs.readFileSync(path.join(__dirname, '../src/routes/Player/Error/Error.js'), 'utf8');
const errorCode = ts.transpileModule(errorSource, { fileName: 'Error.tsx', compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React,
} }).outputText;
const renderError = (props) => {
    const mocks = {
        'stremio/common/workspaceUiCopy': require('../src/common/workspaceUiCopy'),
        react: { ...React, forwardRef: (render) => render, useMemo: (compute) => compute() },
        'react-i18next': { useTranslation: () => ({ i18n: { language: 'en' }, t: (key) => key }) },
        'prop-types': require('prop-types'), classnames: require('classnames'),
        '@stremio/stremio-icons/react': { default: () => null },
        'stremio/components': { Button: (value) => React.createElement('a', value, value.children) },
        './styles': {},
    };
    const context = { module: { exports: {} }, require: (name) => {
        assert.ok(Object.hasOwn(mocks, name), `Unexpected dependency ${name}`);
        return mocks[name];
    } };
    vm.runInNewContext(errorCode, context);
    const tree = context.module.exports(props, null);
    const buttons = [];
    const walk = (node) => {
        if (!React.isValidElement(node)) return;
        if (node.type === 'button') buttons.push(node.props);
        React.Children.forEach(node.props.children, walk);
    };
    walk(tree);
    return { html: renderToStaticMarkup(tree), buttons };
};

test('managed error renders sanitized recovery and only user activation invokes the callbacks', () => {
    const calls = [];
    const { html, buttons } = renderError({ code: 2, message: 'https://private.invalid/secret-token',
        stream: { deepLinks: { externalPlayer: { playlist: 'https://private.invalid/secret-playlist', fileName: 'private.m3u' } } },
        recovery: { ...getPlaybackRecovery(1080), onChooseSource: () => calls.push('source'), onLowerQuality: () => calls.push('lower') },
    });
    assert.match(html, /role="alert"/);
    assert.match(html, /Choose another source/);
    assert.match(html, /Find 720p or lower/);
    assert.doesNotMatch(html, /private|secret|EXTERNAL_PLAYER|download=/);
    assert.equal(buttons.length, 2);
    assert.deepEqual(calls, []);
    for (const button of buttons) { assert.equal(button.type, 'button'); button.onClick(); }
    assert.deepEqual(calls, ['source', 'lower']);
});

test('lowest-quality recovery has one button; native/external errors retain their original controls', () => {
    const managed = renderError({ recovery: { ...getPlaybackRecovery(480), onChooseSource() {}, onLowerQuality() {} } });
    assert.equal(managed.buttons.length, 1);
    const native = renderError({ code: 2, message: 'Native error',
        stream: { deepLinks: { externalPlayer: { playlist: 'https://example.invalid/list', fileName: 'movie.m3u' } } },
    });
    assert.match(native.html, /Native error/);
    assert.match(native.html, /EXTERNAL_PLAYER_HINT/);
    assert.match(native.html, /download="movie.m3u"/);
    assert.equal(native.buttons.length, 0);
});
