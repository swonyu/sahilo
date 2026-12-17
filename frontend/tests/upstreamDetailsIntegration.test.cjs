// Exercises the actual 5.1 navigation hook and adapter, rather than copying their implementation.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const policy = require('../src/common/episodeAutoplay');
const load = (file, dependencies) => {
    const filename = path.join(__dirname, '../src', file);
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(code, { module, exports: module.exports, URLSearchParams, require(name) {
        if (Object.hasOwn(dependencies, name)) return dependencies[name];
        throw Error(`Unexpected dependency ${name}`);
    } }, { filename });
    return module.exports.default;
};
const navigation = (state = null) => {
    const calls = [];
    const location = { pathname: '/detail/series/title', search: '', state };
    const hook = load('routes/Details/useEpisodeNavigation.ts', {
        react: { useCallback: fn => fn },
        'react-router': { useNavigate: () => (...args) => calls.push(args), useLocation: () => location },
        'stremio-router': { toPath: href => href.replace(/^#/, '') },
        'stremio/common/episodeAutoplay': policy,
    });
    return { calls, view: hook() };
};
const video = { id: 'title:1:2', season: 1, episode: 2, upcoming: false,
    deepLinks: { metaDetailsVideos: '#/detail/series/title' } };

test('new Details episode clicks carry only the selected episode autoplay intent and preserve origin', () => {
    const h = navigation({ from: '/discover', streamioEpisodeAutoplay: { id: 'previous' } });
    h.view.openEpisode('#/detail/series/title/title%3A1%3A2', video);
    assert.equal(h.calls[0][0], '/detail/series/title/title%3A1%3A2');
    assert.equal(h.calls[0][1].state.streamioEpisodeAutoplay.id, video.id);
    assert.equal(h.calls[0][1].state.fromVideos, true);
    assert.equal(h.calls[0][1].state.from, '/discover');
});
test('future episodes, unknown metadata and non-episode navigation never inherit auto-play intent', () => {
    for (const candidate of [undefined, { ...video, upcoming: true }, { ...video, season: undefined }]) {
        const h = navigation({ streamioEpisodeAutoplay: { id: 'previous' } });
        h.view.openEpisode('#/detail/series/title', candidate);
        assert.equal(h.calls[0][1].state.streamioEpisodeAutoplay, undefined);
    }
});
test('back to episode list removes autoplay and direct episode insertion preserves the current request', () => {
    let h = navigation({ from: '/', streamioEpisodeAutoplay: { id: video.id } });
    h.view.openVideos(video);
    assert.equal(h.calls[0][0], '/detail/series/title?season=1');
    assert.equal(h.calls[0][1].state.streamioEpisodeAutoplay, undefined);
    h = navigation({ fromVideos: true });h.view.openVideos(video);assert.equal(h.calls[0][0], -1);
    h = navigation({ streamioEpisodeAutoplay: { id: video.id } });h.view.insertVideos(video);
    assert.equal(h.calls.length, 2);
    assert.equal(h.calls[0][1].state.streamioEpisodeAutoplay, undefined);
    assert.equal(h.calls[1][1].state.streamioEpisodeAutoplay.id, video.id);
});

test('managed Details retains strict source controls and passes request readiness without changing media', () => {
    let managed = true;
    const element = (type, props, ...children) => ({ type, props, children });
    const Adapter = load('routes/Details/Streams/Streams.tsx', {
        react: { createElement: element }, classnames: () => '',
        'react-i18next': {}, 'stremio-router': {}, '@stremio/stremio-icons/react': {},
        'stremio/components/Button': 'Button', 'stremio/components/SegmentedControl': 'Segmented',
        'stremio/common': {}, '../format': {}, '../Panel': 'Panel', '../useEpisodeNavigation': {},
        '../Placeholder': 'Placeholder', '../Message': 'Message', '../EpisodePicker': 'Picker',
        './Stream': 'Stream', './useStreamsByAddon': {}, './Streams.less': {},
        '../../MetaDetails/StreamsList': 'StreamioSources', 'stremio/core/accountStorage': { isWebsiteAccount: () => managed },
    });
    const props = { streams: [{ content: { type: 'Loading' } }], video, type: 'series', canMarkWatched: true,
        sourceVideoId: 'title:1:3', sourceRequestReady: false, onEpisodeSearch() {} };
    const tree = Adapter(props), controls = tree.children[0];
    assert.equal(tree.type, 'Panel');assert.equal(controls.type, 'StreamioSources');
    assert.equal(controls.props.sourceRequestReady, false);
    assert.equal(controls.props.sourceVideoId, 'title:1:3');
    assert.equal(controls.props.streams, props.streams);
    assert.equal(controls.props.externalPlayerCallbackCanMarkWatched, true);
    managed = false;assert.equal(typeof Adapter(props).type, 'function');
});
