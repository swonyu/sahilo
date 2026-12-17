const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./helpers/detailsFlowHarness.cjs');
const meta = (type = 'series', id = 'show') => ({ type, id, videos: [], trailerStreams: [], behaviorHints: {}, links: [] });
const selection = (type = 'series', id = 'show', videoId) => ({ type, id, videoId,
    selected: { metaPath: { resource: 'meta', type, id }, streamPath: videoId ? { resource: 'stream', type, id: videoId } : null } });
const playerHref = (type, id, videoId) => '#/player/encoded-stream/https%3A%2F%2Fa.example%2Fmanifest.json/https%3A%2F%2Fa.example%2Fmanifest.json/' + [type, id, videoId].map(encodeURIComponent).join('/') + '?position=4';

function detail(type, content) {
    const request = selection(type, 'title');
    const h = harness('routes/Details/Details.tsx', { params: request, details: { selected: request.selected,
        metaItem: content === null ? null : { addon: { transportUrl: 'https://metadata.example/manifest.json' }, content }, libraryItem: null, streams: [], ratingInfo: null } });
    h.render(); return h;
}
for (const type of ['series', 'anime', 'movie']) test(type + ' metadata with no eligible addon is terminal, not an infinite episode skeleton', () => {
    const h = detail(type, null);
    assert.equal(h.nodes('Placeholder', x => x.props.variant === 'videos').length, 0);
    assert.ok(h.nodes('Message', x => x.props.label === 'ERR_NO_ADDONS_FOR_META').length);
    assert.equal(h.nodes('EpisodePicker').length, type === 'movie' ? 0 : 1);
});
test('real metadata loading keeps the episode skeleton until a terminal response', () => {
    const h = detail('series', { type: 'Loading' });
    assert.equal(h.nodes('Placeholder', x => x.props.variant === 'videos').length, 1);
    h.env.details.metaItem.content = { type: 'Err', content: { message: 'upstream unavailable' } }; h.render();
    assert.equal(h.nodes('Placeholder', x => x.props.variant === 'videos').length, 0);
    assert.equal(h.nodes('EpisodePicker').length, 1);
});
for (const type of ['series', 'anime', 'movie', 'tv']) test('upstream empty-source recovery respects episodic type ' + type, () => {
    const calls = [], h = harness('routes/Details/Streams/Streams.tsx');
    h.render({ streams: [], video: null, type, canMarkWatched: false, onEpisodeSearch: (...args) => calls.push(args) });
    const pickers = h.nodes('EpisodePicker'); assert.equal(pickers.length, ['series', 'anime'].includes(type) ? 1 : 0);
    if (pickers.length) { pickers[0].props.onSubmit(0, 0); assert.deepEqual(calls, [[0, 0]]); }
});

function resume({ type = 'series', id = 'show', videoId = 'show:1:1', row = true, requestVideoId = videoId, libraryId = id, libraryType = type, playerType = null, href, streamPlayback } = {}) {
    const savedHref = href ?? playerHref(type, id, videoId);
    const video = row ? { id: videoId, season: 1, episode: 1, deepLinks: { metaDetailsStreams: '#/detail/' + type + '/' + id + '/' + videoId } } : null;
    const item = { ...meta(type, id), videos: video ? [video] : [] };
    const library = { _id: libraryId, type: libraryType, state: { video_id: videoId, timeOffset: 4000, duration: 30000 } };
    const route = selection(type, id, requestVideoId);
    const h = harness('routes/Details/usePrimaryAction.ts', { profile: { settings: { playerType } }, preview: { items: [{ _id: id, type, state: { videoId }, deepLinks: { player: savedHref } }] }, ...(streamPlayback ? { streamPlayback } : {}) }, true);
    const args = [item, video, library, [], false, route];
    return { h, args, route, savedHref, render: () => h.render({ args }) };
}
test('minimal single-video movie resumes from its exact cached player link without a metadata video row', () => {
    const x = resume({ type: 'movie', id: 'movie', videoId: 'movie', row: false });
    const action = x.render(); assert.ok(action); assert.equal(action.href, x.savedHref); assert.equal(action.label, 'LIBRARY_RESUME');
});
test('episode source outage retains exact cached Resume without invoking a nonexistent fresh stream', () => {
    const x = resume(); const action = x.render(); assert.ok(action); assert.equal(action.href, x.savedHref); assert.equal(action.onClick, undefined);
});
test('episode-list Resume still uses saved progress and its validated cached link', () => {
    const x = resume({ requestVideoId: null }); x.args[1] = null;
    assert.equal(x.render().href, x.savedHref);
});
test('cached Resume never crosses the currently requested episode or stale metadata identity', () => {
    const x = resume({ requestVideoId: 'show:1:2' }); x.args[1] = null; assert.equal(x.render(), null);
    x.route.videoId = 'show:1:1'; x.route.selected.streamPath.id = 'show:1:1'; x.route.selected.metaPath.id = 'other'; assert.equal(x.render(), null);
});
for (const field of ['resource', 'type', 'id']) test('cached Resume requires matching selected stream request ' + field, () => {
    const x = resume({ requestVideoId: null }); x.args[1] = null; x.route.selected.streamPath = { resource: 'stream', type: 'series', id: 'show:1:1', [field]: 'foreign' }; assert.equal(x.render(), null);
});
for (const options of [{ libraryId: 'foreign' }, { libraryType: 'movie' }]) test('cached Resume rejects a different library title/type ' + JSON.stringify(options), () => {
    const x = resume(options); x.args[1] = null; assert.equal(x.render(), null);
});
for (const href of ['https://example.test/player', '#/player/broken', playerHref('series', 'foreign', 'show:1:1'), playerHref('series', 'show', 'show:1:2'), playerHref('movie', 'show', 'show:1:1'), playerHref('series', 'show', 'show:1:1').replace('show%3A1%3A1', '%broken')]) test('cached Resume rejects unsafe or mismatched route ' + href, () => {
    const x = resume({ href, requestVideoId: null }); x.args[1] = null;
    const action = x.render(); assert.notEqual(action?.href, href);
});
test('external-player configuration does not silently fall back to the browser cached stream', () => {
    const x = resume({ type: 'movie', id: 'movie', videoId: 'movie', row: false, playerType: 'vlc' }); assert.equal(x.render(), null);
});
test('fresh last-used external stream retains its target, download and click behavior', () => {
    const play = () => undefined, fresh = { href: 'vlc://stream', target: '_blank', download: 'saved.m3u', play };
    const x = resume({ playerType: 'vlc', streamPlayback: fresh }); const action = x.render();
    assert.equal(action.href, fresh.href); assert.equal(action.target, fresh.target); assert.equal(action.download, fresh.download); assert.equal(action.onClick, play);
});

test('cached Resume rejects literal percent-encoded identities that the installed router would decode to a different title', () => {
    const { matchRoutes } = require('react-router');
    const x = resume({ type: 'movie', id: 'collection%2Fitem', videoId: 'collection%2Fitem', row: false });
    const matched = matchRoutes([{ path: '/player/:stream/:streamTransportUrl?/:metaTransportUrl?/:type?/:id?/:videoId?' }], x.savedHref.slice(1))[0];
    assert.notEqual(matched.params.id, x.args[0].id, 'the installed router reproduces the second decoding step');
    assert.equal(x.render(), null);
});
