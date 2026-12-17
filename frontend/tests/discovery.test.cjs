require('./fixtures/remoteSources.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { ratingOf, keyOf, classicsOf, pickRandom, eligible, homeCatalogs, featuredOf, detailsHref } = require('../src/routes/Board/discoveryPolicy');
const { loadDiscovery, SEEDS, normalizeMeta } = require('../src/routes/Board/discoveryClient');
const item = (id, type = 'movie', rating = '8.1', year = '1999') => ({ id, type, imdbRating: rating, releaseInfo: year, name: id, background: 'https://example.com/image.jpg' });
const catalog = (items, other = {}) => ({ name: 'Popular', type: 'movie', id: 'top', content: { type: 'Ready', content: items }, ...other });

test('only valid IMDb ratings strictly greater than 7.5 qualify', () => {
    const values = ['7.5', '7.6', '', null, 'N/A', '8.5junk', NaN, 11, -1];
    assert.deepEqual(values.map((rating, i) => item('tt' + i, 'movie', rating)).filter((value) => eligible([value]).length).map((value) => value.imdbRating), ['7.6']);
    assert.equal(ratingOf({ links: [{ category: 'imdb', name: '8.8', url: 'https://imdb.com/title/tt12345' }] }), 8.8);
    assert.equal(ratingOf({ links: [{ category: 'imdb', name: '8.8', url: 'https://imdb.com.evil.test/title/tt12345' }] }), null);
});
test('Old but Gold uses a 20-year cutoff, rejects missing years, and mixes movie and TV', () => {
    const old = classicsOf([item('tt1', 'movie', '9.2', '2006'), item('tt2', 'series', '8.5', '2000–2007'),
        item('tt3', 'movie', '9.1', '2007'), item('tt4', 'series', '9.0', ''), item('tt5', 'movie', '9.0', '1850')], new Date('2026-11-09'));
    assert.deepEqual(old.map((value) => value.id), ['tt1', 'tt2']);
});
test('random picks only eligible movies and TV and avoids immediate repeat', () => {
    const movie = item('tt1'), tv = item('tt2', 'series'), low = item('tt3', 'movie', '7.5');
    assert.equal(pickRandom([movie, tv, low], keyOf(movie), () => 0), tv);
    assert.equal(pickRandom([movie], keyOf(movie), () => 1), movie);
    assert.equal(pickRandom([low, item('tt4', 'other')]), null);
    assert.equal(pickRandom([movie, tv], null, () => 1), tv);
    assert.equal(detailsHref(tv), '#/detail/series/tt2');
});
test('featured rotation includes movie, TV, anime rather than first catalog only', () => {
    const values = [item('tt1'), item('tt2'), item('tt3', 'series'), { ...item('tt4', 'series'), streamioAnime: true }];
    assert.deepEqual(featuredOf(values).slice(0, 3).map((value) => value.id), ['tt1', 'tt3', 'tt4']);
    assert.deepEqual(featuredOf(values, 'anime').map((value) => value.id), ['tt4']);
});
test('featured titles use illustrations only when no title declares usable artwork', () => {
    const movie = { ...item('tt1'), background: null };
    const show = { ...item('tt2', 'series'), poster: 42, background: '   ' };
    const posterOnly = { ...item('tt3'), background: null, poster: '/poster.jpg' };
    const backdropOnly = item('tt4', 'series');
    const ranked = [show, movie, show];
    assert.deepEqual(featuredOf(ranked, 'all', { preserveOrder: true }), [show, movie]);
    assert.deepEqual(featuredOf(ranked, 'series'), [show]);
    assert.deepEqual(featuredOf([...ranked, posterOnly, backdropOnly]), [posterOnly, backdropOnly]);
    assert.deepEqual(featuredOf([], 'all'), []);
});
test('a movie poster cannot disable series and anime with missing artwork', () => {
    const film = item('tt1');
    const show = { ...item('tt2', 'series'), background: '' };
    const anime = { ...item('tt3', 'series'), background: null, streamioAnime: true };
    assert.deepEqual(featuredOf([film, show, anime]), [film]);
    assert.deepEqual(featuredOf([film, show, anime], 'series'), [show]);
    assert.deepEqual(featuredOf([film, show, anime], 'anime'), [anime]);
    const illustrated = item('tt4', 'series');
    assert.deepEqual(featuredOf([show, illustrated], 'series'), [illustrated]);
    assert.deepEqual(featuredOf([film, show, anime], 'unknown'), []);
});
test('home preview dedupe keeps original catalog indices and See All links', () => {
    const a = item('tt1'), b = item('tt2'), c = item('tt3');
    const input = [catalog([a, a, b]), catalog([a, c], { id: 'year', deepLinks: { discover: '#/discover/year' } }), catalog([a])];
    const output = homeCatalogs(input);
    assert.equal(output.length, input.length);
    assert.deepEqual(output[0].content.content.map((value) => value.id), ['tt1', 'tt2']);
    assert.deepEqual(output[1].content.content.map((value) => value.id), ['tt3']);
    assert.equal(output[1].deepLinks.discover, '#/discover/year');
    assert.equal(output[2].content.content, 'EmptyContent');
    assert.equal(input[0].content.content.length, 3);
});
test('dedupe reserves only rendered preview titles, not unseen catalog items', () => {
    const titles = Array.from({ length: 12 }, (_, i) => item('tt' + i));
    const output = homeCatalogs([catalog(titles), catalog([titles[11]])]);
    assert.equal(output[0].content.content.length, 10);
    assert.equal(output[1].content.content[0].id, 'tt11');
});
test('dedupe uses canonical identity but keeps a movie and TV with same id separate', () => {
    const known = item('tt1');
    const alias = { ...item('tmdb:2'), links: [{ url: 'https://www.imdb.com/title/tt1/' }] };
    assert.deepEqual(homeCatalogs([catalog([known, alias, item('tt1', 'series')])])[0].content.content.map((value) => value.type), ['movie', 'series']);
});
test('only the exact raw cloud-source Other row is hidden; data is never removed', () => {
    const source = catalog([item('source:1', 'other')], { type: 'other', name: 'TorBox Torrents' });
    const output = homeCatalogs([source, catalog([item('tt1')], { name: 'TorBox Torrents' }), catalog([], { type: 'other', name: 'Other recommendations' })]);
    assert.equal(output[0].content.content, 'EmptyContent');
    assert.equal(source.content.content.length, 1);
    assert.equal(output[1].content.type, 'Ready');
    assert.equal(homeCatalogs([catalog([item('tt2')], { name: 'Cloud library Sources', type: 'other' })])[0].content.type, 'Err');
});
test('reserved editorial picks are removed from ordinary catalog previews', () => {
    assert.deepEqual(homeCatalogs([catalog([item('tt1'), item('tt2')])], [item('tt1')])[0].content.content.map((value) => value.id), ['tt2']);
});
test('loading and errors are preserved for catalog loading range', () => {
    const loading = { name: 'Loading', content: { type: 'Loading' } };
    const error = { name: 'Error', content: { type: 'Err', content: 'NetworkError' } };
    assert.deepEqual(homeCatalogs([loading, error]), [loading, error]);
});
test('metadata validation rejects wrong type/id and never carries stream payloads', () => {
    assert.equal(normalizeMeta({ ...item('tt2'), url: 'https://media.test' }, ['movie', 'tt1']), null);
    const meta = normalizeMeta({ ...item('tt1'), streams: [{ url: 'https://media.test' }] }, ['movie', 'tt1']);
    assert.equal(meta.streams, undefined);
    assert.equal(meta.deepLinks.player, undefined);
    assert.equal(ratingOf({ links: 'invalid' }), null);
    assert.deepEqual(normalizeMeta({ ...item('tt1'), links: 'invalid' }, ['movie', 'tt1']).links, []);
    assert.match(meta.deepLinks.metaDetailsVideos, /^#\/detail\//);
});
test('metadata discards invalid artwork without losing a valid alternative or numeric rating', () => {
    const movie = normalizeMeta({ ...item('tt1', 'movie', 8.1), poster: 42, logo: '   ' }, ['movie', 'tt1']);
    assert.equal(movie.poster, null);
    assert.equal(movie.logo, null);
    assert.equal(movie.background, item('tt1').background);
    assert.equal(movie.imdbRating, 8.1);
    const show = normalizeMeta({ ...item('tt2', 'series'), poster: ' /poster.jpg ', background: 42, logo: 7 }, ['series', 'tt2']);
    assert.equal(show.poster, '/poster.jpg');
    assert.equal(show.background, null);
    assert.equal(show.logo, null);
});
test('loader is bounded to 3 concurrent public metadata calls, tolerates partial failure', async () => {
    let active = 0, peak = 0, calls = 0;
    const result = await loadDiscovery({ fetchImpl: async (url, options) => {
        calls++; active++; peak = Math.max(peak, active);
        assert.equal(options.credentials, 'omit');
        assert.equal(options.referrerPolicy, 'no-referrer');
        assert.match(url, /^https:\/\/v3-cinemeta\.strem\.io\/meta\/(movie|series)\/tt\d+\.json$/);
        await new Promise((resolve) => setTimeout(resolve, 1));
        active--;
        if (url.includes('tt0111161')) return { ok: false };
        const match = url.match(/\/meta\/(movie|series)\/(tt\d+)/);
        return { ok: true, json: async () => ({ meta: item(match[2], match[1]) }) };
    } });
    assert.equal(calls, SEEDS.length);
    assert.equal(peak, 3);
    assert.equal(result.failures, 1);
    assert.equal(result.items.length, SEEDS.length - 1);
    assert.equal(result.loading, false);
});
test('cancelled loader does not start requests or emit updates', async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await loadDiscovery({ signal: controller.signal, fetchImpl: () => assert.fail('Request after abort'),
        onProgress: () => assert.fail('Progress after abort') });
    assert.equal(result.items.length, 0);
});
test('randomizer routes to details and uses native accessible controls, not autoplay', () => {
    const source = fs.readFileSync(require.resolve('../src/routes/Board/SurpriseMe.js'), 'utf8');
    assert.match(source, /navigateWithOrigin\(detailsHref\(selected\)\)/);
    assert.match(source, /aria-describedby/);
    assert.match(source, /type=\{'button'\}/);
    assert.doesNotMatch(source, /autoplay|\.play\(|player\//);
});

test('retry preserves successful titles and fetches only missing metadata', async () => {
    const existingItems = SEEDS.slice(0, -1).map((seed) => item(seed[1], seed[0]));
    const calls = [];
    const result = await loadDiscovery({ existingItems, fetchImpl: async (url) => {
        calls.push(url);
        const last = SEEDS.at(-1);
        return { ok: true, json: async () => ({ meta: item(last[1], last[0]) }) };
    } });
    assert.equal(calls.length, 1);
    assert.equal(result.items.length, SEEDS.length);
    assert.equal(result.failures, 0);
});
