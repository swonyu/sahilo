const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./helpers/detailsFlowHarness.cjs');

const type = 'series', titleId = 'qa-ent:next';
const videos = [1, 2].map(episode => ({ id: titleId + ':1:' + episode, season: 1, episode,
    title: episode === 1 ? 'Opening' : 'Following',
    deepLinks: { metaDetailsVideos: '#/detail/series/qa-ent%3Anext' } }));
const addon = { transportUrl: 'https://fixture.invalid/manifest.json' };
const source = episode => ({ name: 'Local source A',
    url: 'https://fixture.invalid/clock.mp4?episode=' + episode,
    deepLinks: { player: '#/player/encoded-stream/stream-manifest/meta-manifest/series/qa-ent%3Anext/qa-ent%3Anext%3A1%3A' + episode } });
const resource = (episode, state = 'Ready') => [{ addon, content: state === 'Ready'
    ? { type: state, content: [source(episode)] } : state === 'Loading' ? { type: state }
        : { type: state, content: { message: 'Owned temporary source failure' } } }];
const details = (episode, streams) => ({
    selected: { metaPath: { resource: 'meta', type, id: titleId }, streamPath: episode === null ? null :
        { resource: 'stream', type, id: videos[episode - 1].id } },
    metaItem: { addon, content: { type: 'Ready', content: { type, id: titleId, name: 'Next Chapter', videos,
        trailerStreams: [], behaviorHints: {}, links: [] } } },
    libraryItem: null, ratingInfo: null, streams,
});
const params = episode => ({ type, id: titleId, videoId: episode === null ? undefined : videos[episode - 1].id });
const location = key => ({ key, pathname: '/detail/series/qa-ent%3Anext', search: '', state: null });
function create(episode, streams = []) {
    const h = harness('routes/Details/Details.tsx', { params: params(episode), location: location('entry-1'), details: details(episode, streams) });
    h.insertions = [];
    h.env.navigation.insertVideos = video => h.insertions.push(video.id);
    h.render();
    return h;
}
const rendered = h => h.nodes('Streams')[0]?.props;
const links = h => rendered(h)?.streams.flatMap(group => group.content.type === 'Ready'
    ? group.content.content.map(stream => stream.deepLinks.player) : []) ?? [];

test('a direct episode receives loading and ready resources while history insertion is pending', () => {
    const h = create(1);
    const loading = resource(1, 'Loading'); h.env.details = details(1, loading); h.render();
    assert.equal(rendered(h).streams, loading, 'Do not freeze the original empty source array');
    const ready = resource(1); h.env.details = details(1, ready); h.render();
    assert.equal(rendered(h).streams, ready);
    assert.deepEqual(links(h), [source(1).deepLinks.player]);
    assert.equal(rendered(h).sourceVideoId, videos[0].id);
    assert.deepEqual(h.insertions, [videos[0].id], 'Refreshing sources must not add repeated history entries');
});

test('same-mounted direct E1 to E2 navigation never keeps E1 source links after E2 arrives', () => {
    const h = create(1, resource(1));
    const ready = resource(2); h.env.params = params(2); h.env.location = location('entry-2'); h.env.details = details(2, ready); h.render();
    assert.equal(rendered(h).video.id, videos[1].id);
    assert.equal(rendered(h).sourceVideoId, videos[1].id);
    assert.equal(rendered(h).streams, ready);
    assert.deepEqual(links(h), [source(2).deepLinks.player]);
    assert.deepEqual(h.insertions, videos.map(video => video.id));
});

test('automatic source permission remains gated until direct history insertion settles', () => {
    const h = create(1); h.env.details = details(1, resource(1)); h.render();
    assert.equal(rendered(h).sourceRequestReady, false);
    h.env.navigation.fromVideos = true; h.render();
    assert.equal(rendered(h).sourceRequestReady, true);
    assert.deepEqual(h.insertions, [videos[0].id]);
    h.env.params = params(2); h.render();
    assert.equal(rendered(h).sourceRequestReady, false, 'A stale selected request never gains permission for the new route');
});

test('returning through the episode list follows loading, error and recovery instead of retained sources', () => {
    const h = create(2, resource(2));
    h.env.params = params(null); h.env.location = location('episode-list'); h.env.details = details(null, []); h.render();
    assert.equal(rendered(h), undefined);
    h.env.params = params(1); h.env.location = location('return-to-first');
    h.env.details = details(1, resource(1, 'Loading')); h.render();
    assert.deepEqual(links(h), []);
    const failed = resource(1, 'Err'); h.env.details = details(1, failed); h.render();
    assert.equal(rendered(h).streams, failed);
    const ready = resource(1); h.env.details = details(1, ready); h.render();
    assert.deepEqual(links(h), [source(1).deepLinks.player]);
    assert.equal(rendered(h).streams, ready);
});

test('a normal episode-list selection keeps current sources ready without inserting extra history', () => {
    const h = create(null); h.env.navigation.fromVideos = true;
    const ready = resource(2); h.env.params = params(2); h.env.location = location('list-selection'); h.env.details = details(2, ready); h.render();
    assert.equal(rendered(h).streams, ready);
    assert.equal(rendered(h).sourceRequestReady, true);
    assert.deepEqual(h.insertions, []);
});
