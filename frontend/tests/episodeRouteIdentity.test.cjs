const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Execute the actual production callback; no copied route-reconstruction logic.
const filename = path.join(__dirname, '../src/routes/Details/Details.tsx');
const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
const callbacks = [];
(function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'onEpisodeSearch'
        && ts.isCallExpression(node.initializer)) callbacks.push(node.initializer.arguments[0].getText(source));
    ts.forEachChild(node, visit);
})(source);
assert.equal(callbacks.length, 1);
const code = ts.transpileModule(`module.exports = ${callbacks[0]};`, {
    fileName: 'episodeSearchCallback.ts', compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

const cases = [
    { name: 'identical title and video IDs leave the title segment intact', id: 'tt123', videoId: 'tt123',
        pathname: '/detail/series/tt123/tt123', expected: '/detail/series/tt123/tt123%3A2%3A7' },
    { name: 'matching type/title/video text cannot rewrite the route type', id: 'series', videoId: 'series',
        pathname: '/detail/series/series/series', expected: '/detail/series/series/series%3A2%3A7' },
    { name: 'lowercase escapes and the exact encoded title prefix survive', id: 'provider:show', videoId: 'provider:show:1:2',
        pathname: '/detail/series/provider%3ashow/provider%3ashow%3a1%3a2', expected: '/detail/series/provider%3ashow/provider%3Ashow%3A2%3A7' },
    { name: 'legacy route prefix and encoded slashes stay unchanged', id: 'provider/show', videoId: 'provider/show:1:2',
        pathname: '/metadetails/series/provider%2fshow/provider%2fshow%3a1%3a2', expected: '/metadetails/series/provider%2fshow/provider%2Fshow%3A2%3A7' },
    { name: 'a selected episode keeps its terminal slash', id: 'show', videoId: 'show:1:2',
        pathname: '/detail/series/show/show%3A1%3A2/', expected: '/detail/series/show/show%3A2%3A7/' },
    { name: 'literal colon routes and multiple terminal separators remain structurally valid', id: 'show', videoId: 'show:1:2',
        pathname: '/detail/series/show/show:1:2//', expected: '/detail/series/show/show%3A2%3A7//' },
    { name: 'a missing video ID still appends one episode segment', id: 'show',
        pathname: '/detail/series/show', expected: '/detail/series/show/show%3A2%3A7' },
    { name: 'the existing trailing separator is reused when appending a first episode', id: 'show',
        pathname: '/detail/series/show/', expected: '/detail/series/show/show%3A2%3A7' },
    { name: 'season and episode zero remain part of the final video identity', id: 'show', videoId: 'show', season: 0, episode: 0,
        pathname: '/detail/series/show/show', expected: '/detail/series/show/show%3A0%3A0' },
    { name: 'native Anime recovery uses its declared absolute-style provider ID', type: 'anime',
        id: 'kitsu:15119', videoId: 'kitsu:15119:7', season: 1, episode: 8,
        pathname: '/detail/anime/kitsu%3A15119/kitsu%3A15119%3A7', expected: '/detail/anime/kitsu%3A15119/kitsu%3A15119%3A8',
        metaItem: { type: 'anime', id: 'kitsu:15119', videos: [{ id: 'kitsu:15119:8', season: 1, episode: 8 }] } },
    { name: 'a declared Series special keeps its opaque ID and zero coordinates', id: 'provider:show', videoId: 'current', season: 0, episode: 0,
        pathname: '/detail/series/provider%3Ashow/current', expected: '/detail/series/provider%3Ashow/special-prologue-v2',
        metaItem: { type: 'series', id: 'provider:show', videos: [{ id: 'special-prologue-v2', season: 0, episode: 0 }] } },
    { name: 'only the requested coordinate pair supplies an opaque ID', id: 'show', videoId: 'current',
        pathname: '/detail/series/show/current', expected: '/detail/series/show/provider%3Aepisode-seven',
        metaItem: { type: 'series', id: 'show', videos: [
            { id: 'wrong-season', season: 1, episode: 7 }, { id: 'wrong-episode', season: 2, episode: 6 },
            { id: 'provider:episode-seven', season: 2, episode: 7 }] } },
    { name: 'absent coordinates retain the manual legacy fallback', id: 'show', videoId: 'current',
        pathname: '/detail/series/show/current', expected: '/detail/series/show/show%3A2%3A7',
        metaItem: { type: 'series', id: 'show', videos: [{ id: 'other-episode', season: 1, episode: 1 }] } },
    { name: 'ambiguous coordinates do not choose an arbitrary provider cut', id: 'show', videoId: 'current',
        pathname: '/detail/series/show/current', expected: '/detail/series/show/show%3A2%3A7',
        metaItem: { type: 'series', id: 'show', videos: [{ id: 'cut-a', season: 2, episode: 7 }, { id: 'cut-b', season: 2, episode: 7 }] } },
    { name: 'another title cannot supply a recovery ID', id: 'show', videoId: 'current',
        pathname: '/detail/series/show/current', expected: '/detail/series/show/show%3A2%3A7',
        metaItem: { type: 'series', id: 'other-show', videos: [{ id: 'foreign', season: 2, episode: 7 }] } },
    { name: 'another metadata type cannot supply a recovery ID', id: 'show', videoId: 'current',
        pathname: '/detail/series/show/current', expected: '/detail/series/show/show%3A2%3A7',
        metaItem: { type: 'movie', id: 'show', videos: [{ id: 'foreign', season: 2, episode: 7 }] } },
    { name: 'a stale selected metadata request cannot supply a recovery ID', id: 'show', videoId: 'current',
        pathname: '/detail/series/show/current', expected: '/detail/series/show/show%3A2%3A7',
        metaItem: { type: 'series', id: 'show', videos: [{ id: 'foreign', season: 2, episode: 7 }] },
        metaPath: { resource: 'meta', type: 'series', id: 'old-show' } },
    { name: 'a non-metadata selection cannot supply a recovery ID', id: 'show', videoId: 'current',
        pathname: '/detail/series/show/current', expected: '/detail/series/show/show%3A2%3A7',
        metaItem: { type: 'series', id: 'show', videos: [{ id: 'foreign', season: 2, episode: 7 }] },
        metaPath: { resource: 'stream', type: 'series', id: 'show' } },
    { name: 'an empty declared video ID cannot remove the episode route segment', id: 'show', videoId: 'current',
        pathname: '/detail/series/show/current', expected: '/detail/series/show/show%3A2%3A7',
        metaItem: { type: 'series', id: 'show', videos: [{ id: '', season: 2, episode: 7 }] } },
];
for (const item of cases) test('episode route: ' + item.name, () => {
    const state = { origin: '/discover', retained: true }, calls = [], module = { exports: {} };
    vm.runInNewContext(code, { module, id: item.id, type: item.type ?? 'series', videoId: item.videoId,
        metaItem: item.metaItem ?? null, metaPath: item.metaPath ?? { resource: 'meta', type: item.type ?? 'series', id: item.id },
        location: { pathname: item.pathname, state }, navigate: (pathname, options) => calls.push({ pathname, options }) }, { filename });
    module.exports(item.season ?? 2, item.episode ?? 7);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].pathname, item.expected);
    assert.equal(calls[0].options.replace, true);
    assert.deepEqual({ ...calls[0].options.state }, { ...state, fromVideos: false },
        'retain navigation context while invalidating the previous episode-list return hint');
});


// Compose the production recovery callback and navigation hook with a small
// history host. Native focus, rendering and playback remain browser gates.
function recoveryHistory(initialPath) {
    const entries = [{ pathname: initialPath.split('?')[0], search: '?' + initialPath.split('?')[1],
        state: { from: '/library', retained: 'owned navigation context' } }];
    let index = 0;
    const navigations = [];
    return {
        get location() { return entries[index]; },
        navigations,
        navigate(destination, options = {}) {
            navigations.push(destination);
            if (typeof destination === 'number') { index += destination; assert.ok(index >= 0 && index < entries.length); return; }
            const url = new URL(destination, 'https://owned.invalid');
            const entry = { pathname: url.pathname, search: url.search, state: options.state ?? null };
            if (options.replace) entries[index] = entry;
            else { entries.splice(index + 1); entries.push(entry); index += 1; }
        },
    };
}
function navigationAt(history) {
    const file = path.join(__dirname, '../src/routes/Details/useEpisodeNavigation.ts');
    const script = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
        fileName: file, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const dependencies = {
        react: { useCallback: callback => callback },
        'react-router': { useLocation: () => history.location, useNavigate: () => history.navigate },
        'stremio-router': { toPath: href => href.startsWith('#') ? href.slice(1) : href },
        'stremio/common/episodeAutoplay': require('../src/common/episodeAutoplay'),
    };
    const loaded = { exports: {} };
    vm.runInNewContext(script, { module: loaded, exports: loaded.exports, URLSearchParams,
        require: name => { assert.ok(Object.hasOwn(dependencies, name), name); return dependencies[name]; } }, { filename: file });
    return loaded.exports.default();
}
for (const season of [0, 2]) test('recovered episode Back opens its own season ' + season + ' instead of the previous list', () => {
    const id = 'provider:show', type = 'series', list = '/detail/series/provider%3Ashow';
    const current = { id: 'provider:show:1:1', season: 1, episode: 1 };
    const target = { id: season === 0 ? 'special-prologue-v2' : 'opaque-second-season', season, episode: 0,
        deepLinks: { metaDetailsVideos: '#' + list } };
    const history = recoveryHistory(list + '?season=1');
    navigationAt(history).openEpisode('#' + list + '/' + encodeURIComponent(current.id), current);
    const previousState = history.location.state;
    assert.equal(previousState.fromVideos, true);
    const loaded = { exports: {} };
    vm.runInNewContext(code, { module: loaded, id, type, videoId: current.id,
        metaItem: { id, type, videos: [current, target] }, metaPath: { resource: 'meta', type, id },
        location: history.location, navigate: history.navigate }, { filename });
    loaded.exports(season, 0);
    assert.equal(history.location.pathname, list + '/' + encodeURIComponent(target.id));
    assert.equal(history.location.state.from, previousState.from);
    assert.equal(history.location.state.retained, previousState.retained);
    assert.equal(previousState.fromVideos, true, 'Recovery must not mutate the previous state object');
    // Details inserts a return entry when the current resolved video was not
    // opened from a list. Exercise that existing hook operation before Back.
    const recovered = navigationAt(history);
    if (!recovered.fromVideos) recovered.insertVideos(target);
    navigationAt(history).openVideos(target);
    assert.equal(history.location.pathname + history.location.search, list + '?season=' + season);
    assert.equal(history.location.state.from, '/library');
    assert.equal(history.navigations.some(value => typeof value === 'string' && value.includes('/player/')), false);
});
for (const season of [1, undefined]) test('ordinary episode Back retains its original ' + (season === undefined ? 'Other' : 'season') + ' list entry', () => {
    const group = season === undefined ? 'other' : String(season), list = '/detail/series/owned-title';
    const video = { id: season === undefined ? 'owned:behind-the-scenes-v2' : 'owned:regular', season,
        ...(season === undefined ? {} : { episode: 1 }), deepLinks: { metaDetailsVideos: '#' + list } };
    const history = recoveryHistory(list + '?season=' + group), original = history.location;
    navigationAt(history).openEpisode('#' + list + '/' + encodeURIComponent(video.id), video);
    assert.equal(navigationAt(history).fromVideos, true);
    navigationAt(history).openVideos(video);
    assert.equal(history.navigations.at(-1), -1, 'Ordinary selection still uses its existing history entry');
    assert.equal(history.location, original);
    assert.equal(history.location.pathname + history.location.search, list + '?season=' + group);
});

// Exercise the actual displayed-video selection and the managed Sources Back
// callback before any insertion effect or core streamPath update can occur.
function callbackFrom(ast, name) {
    const found = [];
    (function visit(node) {
        if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name
            && ts.isCallExpression(node.initializer)) found.push(node.initializer.arguments[0].getText(ast));
        ts.forEachChild(node, visit);
    })(ast);
    assert.equal(found.length, 1, name);
    return ts.transpileModule('module.exports = ' + found[0] + ';', {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
}
const selectedVideoCode = callbackFrom(source, 'video');
const streamsFilename = path.join(__dirname, '../src/routes/MetaDetails/StreamsList/StreamsList.js');
const streamsSource = ts.createSourceFile(streamsFilename, fs.readFileSync(streamsFilename, 'utf8'),
    ts.ScriptTarget.ES2022, true, ts.ScriptKind.JSX);
const managedBackCode = callbackFrom(streamsSource, 'backButtonOnClick');
function displayedVideo(context) {
    const loaded = { exports: {} };
    vm.runInNewContext(selectedVideoCode, { module: loaded, ...context }, { filename });
    return loaded.exports();
}
for (const season of [0, 2]) test('immediate recovered Back uses route season ' + season + ' before core selection catches up', () => {
    const id = 'provider:show', type = 'series', list = '/detail/series/provider%3Ashow';
    const current = { id: 'provider:show:1:1', season: 1, episode: 1,
        deepLinks: { metaDetailsVideos: '#' + list } };
    const target = { id: season === 0 ? 'special-prologue-v2' : 'opaque-second-season', season, episode: 0,
        deepLinks: { metaDetailsVideos: '#' + list } };
    const metaItem = { id, type, videos: [current, target] };
    const metaPath = { resource: 'meta', type, id }, streamPath = { resource: 'stream', type, id: current.id };
    const history = recoveryHistory(list + '?season=1');
    navigationAt(history).openEpisode('#' + list + '/' + encodeURIComponent(current.id), current);
    const recovery = { exports: {} };
    vm.runInNewContext(code, { module: recovery, id, type, videoId: current.id, metaItem, metaPath,
        location: history.location, navigate: history.navigate }, { filename });
    recovery.exports(season, 0);
    const routeVideoId = decodeURIComponent(history.location.pathname.split('/').at(-1));
    assert.equal(routeVideoId, target.id);
    const visibleVideo = displayedVideo({ id, type, videoId: routeVideoId, metaItem, metaPath, streamPath });
    const back = { exports: {} };
    vm.runInNewContext(managedBackCode, { module: back, video: visibleVideo, URLSearchParams,
        navigate: history.navigate, toPath: href => href.startsWith('#') ? href.slice(1) : href,
        goBack: () => assert.fail('A declared episode must use its own group') }, { filename: streamsFilename });
    back.exports();
    assert.equal(history.location.pathname + history.location.search, list + '?season=' + season);
    assert.equal(visibleVideo, target);
    assert.equal(streamPath.id, current.id, 'The core selection intentionally remains the previous episode');
    assert.equal(history.navigations.some(value => typeof value === 'string' && value.includes('/player/')), false);
});
test('an explicit episode route never borrows a stale metadata identity or preceding episode', () => {
    const current = { id: 'previous', season: 1 }, target = { id: 'opaque-special', season: 0 };
    const context = { id: 'show', type: 'series', videoId: target.id,
        metaItem: { id: 'show', type: 'series', videos: [current, target] },
        metaPath: { resource: 'meta', type: 'series', id: 'show' },
        streamPath: { resource: 'stream', type: 'series', id: current.id } };
    for (const change of [
        { metaItem: { ...context.metaItem, id: 'another-title' } },
        { metaItem: { ...context.metaItem, type: 'anime' } },
        { metaPath: { ...context.metaPath, id: 'another-title' } },
        { metaPath: { ...context.metaPath, resource: 'stream' } },
        { metaItem: { ...context.metaItem, videos: [current] } },
    ]) assert.equal(displayedVideo({ ...context, ...change }), null);
    assert.equal(displayedVideo({ ...context, streamPath: null }), target,
        'A known route episode is available before the core selects its stream');
});
test('an absent episode route retains the core guessed or default video', () => {
    const video = { id: 'declared-default' };
    const context = { id: 'movie', type: 'movie', metaItem: { id: 'movie', type: 'movie', videos: [video] },
        metaPath: { resource: 'meta', type: 'movie', id: 'movie' },
        streamPath: { resource: 'stream', type: 'movie', id: video.id } };
    for (const videoId of [undefined, '']) assert.equal(displayedVideo({ ...context, videoId }), video);
});
