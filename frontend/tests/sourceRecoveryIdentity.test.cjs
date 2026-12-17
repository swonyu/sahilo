const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { getSourceRecoveryPath, getShowSourcesPath } = require('../src/routes/Player/playbackRecovery');

const movie = { type: 'movie', id: 'qa-player:movie', videoId: 'qa-player:movie' };
const localPath = (route) => '/metadetails/' + [route.type, route.id, route.videoId].map(encodeURIComponent).join('/');
const selectedPlayer = (route, metadata = { id: route.id, type: route.type }) => ({
    selected: {
        metaRequest: { base: 'https://metadata.example/manifest.json', path: { resource: 'meta', type: route.type, id: route.id } },
        streamRequest: { base: 'https://metadata.example/manifest.json', path: { resource: 'stream', type: route.type, id: route.videoId } },
    },
    metaItem: { type: 'Ready', content: metadata },
});
const recover = (player, route) => getSourceRecoveryPath(player, route.videoId, { type: route.type, id: route.id });

// Execute the actual Player initializers so a missing identity argument cannot
// hide Show sources even when the helper's isolated tests pass.
const playerSource = fs.readFileSync(path.join(__dirname, '../src/routes/Player/Player.js'), 'utf8');
const recoveryExpression = /const sourceRecoveryPath = ([\s\S]*?);/.exec(playerSource)?.[1];
const showExpression = /const showSourcesPath = ([\s\S]*?);/.exec(playerSource)?.[1];
assert.ok(recoveryExpression && showExpression);
function playerPaths(player, route, overrides = {}) {
    const environment = { player, ...route, getSourceRecoveryPath, getShowSourcesPath,
        livePlayback: false, qualityWarning: false, ...overrides };
    environment.sourceRecoveryPath = vm.runInNewContext(recoveryExpression, environment);
    return { recovery: environment.sourceRecoveryPath, show: vm.runInNewContext(showExpression, environment) };
}

test('actual Player exposes same-movie sources for minimal metadata without a videos array', () => {
    for (const extras of [{}, { behaviorHints: { defaultVideoId: movie.videoId } }, { videos: [] }]) {
        const player = selectedPlayer(movie, { id: movie.id, type: movie.type, ...extras });
        assert.deepEqual(playerPaths(player, movie), { recovery: localPath(movie), show: localPath(movie) });
        assert.equal(playerPaths(player, movie, { livePlayback: true }).show, null);
        assert.equal(playerPaths(player, movie, { qualityWarning: true }).show, null);
    }
});

test('recovery prefers verified core video and top-level links before a constructed chooser', () => {
    const corePath = '/detail/movie/qa-player%3Amovie/qa-player%3Amovie';
    const player = selectedPlayer(movie, { videos: [{ id: movie.videoId, deepLinks: { metaDetailsStreams: '#' + corePath } }],
        deepLinks: { metaDetailsStreams: '#' + localPath(movie) } });
    assert.equal(recover(player, movie), corePath);
    player.metaItem.content = { deepLinks: { metaDetailsStreams: '#' + corePath } };
    assert.equal(recover(player, movie), corePath);
});

test('fallback requires both selected request resources, types and IDs to match the expected route', () => {
    for (const request of ['metaRequest', 'streamRequest']) {
        for (const field of ['resource', 'type', 'id']) {
            const player = selectedPlayer(movie);
            player.selected[request].path[field] = 'foreign';
            assert.equal(recover(player, movie), null, request + '.' + field);
        }
        for (const missingPath of [true, false]) {
            const player = selectedPlayer(movie);
            if (missingPath) delete player.selected[request].path;
            else delete player.selected[request];
            assert.equal(recover(player, movie), null);
        }
    }
    const player = selectedPlayer(movie);
    player.selected = null;
    assert.equal(recover(player, movie), null);
    assert.equal(getSourceRecoveryPath(selectedPlayer(movie), movie.videoId), null, 'No expected identity means no invented fallback');
});

test('verified series and anime identities preserve custom IDs through route encoding', () => {
    for (const type of ['series', 'anime']) {
        const route = { type, id: 'custom:title + 日本語', videoId: 'custom:title + 日本語:0:2' };
        const recovery = recover(selectedPlayer(route), route);
        assert.equal(recovery, localPath(route));
        assert.equal(getShowSourcesPath(recovery, route), recovery);
    }
});

test('missing, unsafe and malformed identity segments cannot produce a fallback or crash rendering', () => {
    for (const field of ['id', 'videoId']) {
        for (const invalid of [undefined, null, '', '.', '..', 'other/title', 'other\\title', 'line\nbreak', 'x\u0000y', 'x\u007fy', '\ud800']) {
            const route = { ...movie, [field]: invalid };
            assert.equal(recover(selectedPlayer(route), route), null, field + '=' + JSON.stringify(invalid));
        }
    }
    for (const type of [undefined, null, '', 'channel', 'book', 'Movie', 'movie/other']) {
        const route = { ...movie, type };
        assert.equal(recover(selectedPlayer(route), route), null);
    }
});

test('foreign and malformed core links never become destinations through recovery', () => {
    for (const link of [
        'https://provider.example/private', '//provider.example/route', '#/player/encoded',
        '#/detail/movie/foreign/qa-player%3Amovie', '#/detail/series/qa-player%3Amovie/qa-player%3Amovie',
        '#/detail/movie/qa-player%3Amovie/foreign', '#/detail/movie/qa-player%3Amovie/qa-player%3Amovie?autoplay=1',
        '#/detail/movie/qa-player%3Amovie/qa-player%3Amovie%2fextra',
        '#/detail/movie/qa-player%3Amovie/qa-player%3Amovie%5c', '#/detail/movie/%00/qa-player%3Amovie',
        '#/detail/movie/../qa-player%3Amovie', '#/detail/movie/%/qa-player%3Amovie',
    ]) {
        const player = selectedPlayer(movie, { videos: [{ id: movie.videoId, deepLinks: { metaDetailsStreams: link } }] });
        assert.equal(recover(player, movie), localPath(movie), 'Only the independently verified own-title fallback may be used');
        player.selected.metaRequest.path.id = 'stale-title';
        assert.equal(recover(player, movie), null, link);
    }
});

test('generic recovery keeps existing local core links for live and other types', () => {
    for (const type of ['channel', 'other']) {
        const route = { type, id: 'title', videoId: 'video' };
        const corePath = '/metadetails/' + type + '/title/video';
        const player = selectedPlayer(route, { videos: [{ id: 'video', deepLinks: { metaDetailsStreams: '#' + corePath } }] });
        assert.equal(getSourceRecoveryPath(player, 'video'), corePath);
        assert.equal(recover(player, route), corePath);
        assert.equal(getShowSourcesPath(corePath, route), null);
    }
});


test('accepted source recovery paths preserve exact identity through the installed router', () => {
    const { matchRoutes } = require('react-router');
    const routes = [{ path: '/metadetails/:type?/:id?/:videoId?' }, { path: '/detail/:type/:id/:videoId?' }];
    for (const alias of ['metadetails', 'detail']) {
        const route = { type: 'anime', id: 'collection%2Fitem', videoId: 'collection%2Fitem:1' };
        const path = '/' + alias + '/' + [route.type, route.id, route.videoId].map(encodeURIComponent).join('/');
        assert.notEqual(matchRoutes(routes, path)[0].params.id, route.id, 'This fixture must exercise the actual router double-decoding boundary');
        assert.equal(getShowSourcesPath(path, route), null, 'Never link to a different title/video after router decoding');
        const player = selectedPlayer(route, { deepLinks: { metaDetailsStreams: '#' + path } });
        assert.equal(recover(player, route), null, 'A constructed chooser must obey the same router identity check');
    }
    for (const route of [movie, { type: 'anime', id: 'kitsu:42', videoId: 'kitsu:42:0:0' },
        { type: 'series', id: '100% complete', videoId: '100% complete:1' }]) {
        const path = localPath(route);
        assert.equal(getShowSourcesPath(path, route), path);
        assert.deepEqual(matchRoutes(routes, path)[0].params, route);
    }
});
