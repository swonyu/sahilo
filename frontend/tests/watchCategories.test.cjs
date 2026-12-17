const test = require('node:test');
const assert = require('node:assert/strict');
const { matchRoutes } = require('react-router-dom');
const { getWatchCategoryLinks, watchCategoryForRequest, isAnimeCatalog } = require('../src/common/watchCategories');
const policy = require('../src/routes/Board/discoveryPolicy');

const base = 'https://catalog.test/manifest.json';
const alternate = 'https://other.test/manifest.json';
const catalog = (type, id, name, extra = {}) => ({ type, id, name, ...extra });
const addon = (catalogs, transportUrl = base, extra = {}) => ({
    transportUrl, installed: true, manifest: { id: 'example', name: 'Example', catalogs }, ...extra,
});
const href = (transportUrl, type, id) => '#/discover/' + [transportUrl, type, id].map(encodeURIComponent).join('/');
const native = (transportUrl, item, query = '') => ({ ...item, deepLinks: { discover: href(transportUrl, item.type, item.id) + query } });
const standard = [catalog('movie', 'top', 'Popular'), catalog('series', 'top', 'Popular'), catalog('series', 'anime', 'Anime')];

test('category links use complete installed provider/type/catalog identities', () => {
    const addons = [addon(standard), addon([catalog('movie', 'top', 'Other movies')], alternate)];
    const catalogs = [native(alternate, catalog('movie', 'top', 'Other movies')), native(base, standard[1]), native(base, standard[2])];
    const links = getWatchCategoryLinks({ addons, catalogs });
    assert.deepEqual(links.map(({ id }) => id), ['movie', 'series', 'anime']);
    assert.deepEqual(getWatchCategoryLinks({ addons, catalogs, reading: true }).slice(-2).map((item) => item.href), ['#/books', '#/manga']);
    assert.equal(links[0].href, href(alternate, 'movie', 'top'));
    assert.equal(links[1].href, href(base, 'series', 'top'));
    assert.equal(links[2].href, href(base, 'series', 'anime'));
});

test('native type defaults take priority over catalog rows and preserve their declared link', () => {
    const items = [catalog('movie', 'top', 'Popular'), catalog('movie', 'recent', 'Recent')];
    const addons = [addon(items)];
    const types = [{ type: 'movie', deepLinks: { discover: href(base, 'movie', 'recent') + '?genre=Drama' } }];
    const links = getWatchCategoryLinks({ addons, types, catalogs: [native(base, items[0])] });
    assert.equal(links[0].href, href(base, 'movie', 'recent') + '?genre=Drama');
});

test('required search, legacy required and malformed extras never become invented defaults', () => {
    const items = [
        catalog('movie', 'search', 'Search', { extra: [{ name: 'search', isRequired: true }] }),
        catalog('movie', 'legacy', 'Legacy', { extraRequired: ['genre'] }),
        catalog('movie', 'broken', 'Broken', { extra: 'genre' }),
        catalog('movie', 'null-extra', 'Invalid', { extra: [null] }),
        catalog('movie', 'optional', 'Popular', { extra: [{ name: 'genre', isRequired: false }] }),
    ];
    assert.equal(getWatchCategoryLinks({ addons: [addon(items)] })[0].href, href(base, 'movie', 'optional'));
});

test('missing, removed and malformed declarations produce no unsupported destination', () => {
    assert.deepEqual(getWatchCategoryLinks(), []);
    assert.deepEqual(getWatchCategoryLinks({ addons: null, catalogs: {} }), []);
    assert.deepEqual(getWatchCategoryLinks({ addons: [addon(standard, base, { installed: false })] }), []);
    for (const transport of ['javascript:alert(1)', 'https://user:pass@catalog.test/manifest.json',
        'https://catalog.test/manifest.json#secret', 'https://catalog.test/a b']) {
        assert.deepEqual(getWatchCategoryLinks({ addons: [addon(standard, transport)] }), []);
    }
    assert.deepEqual(getWatchCategoryLinks({ addons: [addon([])], catalogs: [native(base, standard[0])] }), []);
});

test('native links cannot substitute another resource, type or external destination', () => {
    const addons = [addon([standard[0]])];
    for (const link of ['javascript:alert(1)', 'https://evil.test/', '//evil.test/', '#/discover/evil',
        href(alternate, 'movie', 'top'), href(base, 'series', 'top'), href(base, 'movie', 'top') + '#evil']) {
        const links = getWatchCategoryLinks({ addons, types: [{ type: 'movie', deepLinks: { discover: link } }] });
        assert.equal(links[0].href, href(base, 'movie', 'top'));
    }
});

test('destinations do not reorder when metadata is loading, ready or failed', () => {
    const addons = [addon(standard)];
    const catalogs = standard.map((item) => native(base, item));
    const before = getWatchCategoryLinks({ addons, catalogs });
    for (const content of [null, { type: 'Loading' }, { type: 'Err', content: 'NetworkError' },
        { type: 'Ready', content: [] }]) {
        assert.deepEqual(getWatchCategoryLinks({ addons, catalogs: catalogs.map((item) => ({ ...item, content })) }), before);
    }
});

test('declared anime names and types are recognized without inferring all animation is anime', () => {
    for (const name of ['Anime', '🎬 Anime Movies', '📆 Seasonal Anime', 'Top Rated Anime', 'Anime 2026']) {
        assert.equal(isAnimeCatalog({ type: 'series', name }), true, name);
    }
    for (const name of ['Animation', 'Not Anime', 'Anime-inspired live action', 'Anime and documentaries', 'Animesque']) {
        assert.equal(isAnimeCatalog({ type: 'series', name }), false, name);
    }
    assert.equal(isAnimeCatalog({ type: 'anime', name: 'Popular' }), true);
    const wrongName = addon([catalog('series', 'animation', 'Animation')]);
    wrongName.manifest.name = 'Anime Addon';
    assert.equal(getWatchCategoryLinks({ addons: [wrongName] }).some((item) => item.id === 'anime'), false);
});

test('native anime catalogs retain their declared type and usable route', () => {
    const links = getWatchCategoryLinks({ addons: [addon([catalog('anime', 'top', 'Popular')])] });
    assert.equal(links.length, 1);
    assert.equal(links[0].id, 'anime');
    assert.equal(links[0].href, href(base, 'anime', 'top'));
    const params = matchRoutes([{ path: '/discover/:transportUrl/:type/:catalogId' }], links[0].href.slice(1))[0].params;
    assert.deepEqual(params, { transportUrl: base, type: 'anime', catalogId: 'top' });
});

test('encoded route identifiers must round-trip through the installed router unchanged', () => {
    const unsafe = addon([catalog('movie', 'collection%2Fsecret', 'Popular')]);
    assert.deepEqual(getWatchCategoryLinks({ addons: [unsafe] }), []);
    const links = getWatchCategoryLinks({ addons: [addon([catalog('movie', 'collection:one', 'Popular')])] });
    assert.equal(links[0].href, href(base, 'movie', 'collection:one'));
});

test('active category follows the selected resource and explicit Anime genre', () => {
    const addons = [addon(standard)];
    const request = (type, id, extra = []) => ({ base, path: { type, id, extra } });
    assert.equal(watchCategoryForRequest(request('movie', 'top'), addons), 'movie');
    assert.equal(watchCategoryForRequest(request('series', 'top'), addons), 'series');
    assert.equal(watchCategoryForRequest(request('series', 'anime'), addons), 'anime');
    assert.equal(watchCategoryForRequest(request('series', 'top', [['genre', 'Anime']]), addons), 'anime');
    assert.equal(watchCategoryForRequest(request('series', 'top', [['genre', 'Animation']]), addons), 'series');
    assert.equal(watchCategoryForRequest(null, addons), null);
    assert.equal(watchCategoryForRequest(request('channel', 'live'), addons), null);
});

test('declared anime and poster-only titles can enter Home discovery without source mutation', () => {
    const nativeAnime = { type: 'anime', id: 'kitsu:1', name: 'A journey', poster: 'https://image.test/poster.jpg', imdbRating: '8.4' };
    assert.equal(policy.keyOf(nativeAnime), 'anime:kitsu:1');
    assert.equal(policy.isAnime(nativeAnime), true);
    assert.deepEqual(policy.featuredOf([nativeAnime], 'anime'), [nativeAnime]);
    assert.equal(policy.detailsHref(nativeAnime), '#/detail/anime/kitsu%3A1');
    const series = { ...nativeAnime, type: 'series' };
    const rows = [{ type: 'series', name: 'Seasonal Anime', content: { type: 'Ready', content: [series] } }];
    const items = policy.readyItems(rows);
    assert.equal(policy.isAnime(items[0]), true);
    assert.equal(series.streamioAnime, undefined);
    assert.equal(policy.isAnime({ ...series, genres: ['Animation'] }), false);
    assert.equal(policy.isAnime({ ...series, genres: ['Anime'] }), true);
    assert.equal(policy.isAnime({ ...series, links: [{ category: 'Genres', name: 'Anime' }] }), true);
});


test('Anime prefers a dedicated native type, then series before movie-only collections', () => {
    const items = [catalog('movie', 'anime-films', 'Anime Movies'), catalog('series', 'anime', 'Anime'), catalog('anime', 'all', 'Popular')];
    const addons = [addon(items)];
    const types = [native(base, items[1]), native(base, items[2])];
    assert.equal(getWatchCategoryLinks({ addons, types }).find((item) => item.id === 'anime').href, href(base, 'anime', 'all'));
    assert.equal(getWatchCategoryLinks({ addons: [addon(items.slice(0, 2))] }).find((item) => item.id === 'anime').href, href(base, 'series', 'anime'));
});

test('a carried Anime genre does not create an unsupported category or trap Movies in Anime', () => {
    const addons = [addon([catalog('movie', 'top', 'Popular')])];
    const types = [{ type: 'movie', deepLinks: { discover: href(base, 'movie', 'top') + '?genre=Anime' } }];
    const links = getWatchCategoryLinks({ addons, types });
    assert.deepEqual(links.map(({ id }) => id), ['movie']);
    assert.equal(links[0].href, href(base, 'movie', 'top'));
});

for (const order of ['general-first', 'anime-first']) {
    test(`Home duplicate ${order} preserves declared Anime classification without mutating source metadata`, () => {
        const general = { type: 'series', id: 'tt12345', name: 'First metadata', genres: ['Animation'],
            poster: 'https://image.test/poster.jpg', imdbRating: '8.4' };
        const declared = { ...general, name: 'Anime provider metadata' };
        const anime = policy.readyItems([{ type: 'series', name: 'Seasonal Anime',
            content: { type: 'Ready', content: [declared] } }])[0];
        const input = order === 'general-first' ? [general, anime] : [anime, general];
        const before = structuredClone(input);
        const items = policy.distinct(input);
        assert.equal(items.length, 1);
        assert.equal(items[0].name, input[0].name, 'The first metadata and catalog order remain authoritative');
        assert.equal(policy.isAnime(items[0]), true, 'Positive declared Anime evidence survives deduplication');
        assert.equal(policy.featuredOf(items, 'anime').length, 1);
        assert.equal(policy.featuredOf(items, 'series').length, 0);
        assert.deepEqual(input, before);
        assert.equal(general.streamioAnime, undefined);
        assert.equal(declared.streamioAnime, undefined);
        assert.equal(policy.isAnime(policy.distinct([general, { ...general }])[0]), false);
    });
}
