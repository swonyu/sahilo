const test = require('node:test');
const assert = require('node:assert/strict');
const { readLibrary, runtimeMinutes, timeBudgetChoices, actorMatches, loadLibraryMetadata } = require('../src/routes/Discover/DiscoveryTools/libraryTools');
const { normalizeRelease, readLanguageReleases, saveLanguageReleases } = require('../src/routes/Calendar/versionReleasePolicy');
const { loadActualModule, mountActualComponent, nodes } = require('./helpers/actualModuleHarness.cjs');
const storage = values => ({ getItem: key => values[key] ?? null, setItem: (key, value) => { values[key] = value; } });
const movie = { _id: 'tt123', type: 'movie', name: 'Saved movie', state: { video_id: 'tt123', duration: 90 * 60000, timeOffset: 58 * 60000, timeWatched: 10 * 60000 } };

test('time budget uses remaining milliseconds, excludes unknown durations and completed movies', () => {
    const other = { _id: 'tt124', type: 'movie', name: 'Unstarted movie', state: {} };
    const matches = timeBudgetChoices([movie, other, { ...movie, _id: 'tt125', state: { ...movie.state, timeOffset: 90 * 60000 } }], { 'movie:tt124': { runtime: '1h 10min' } }, 35);
    assert.deepEqual(matches.map(item => [item.id, item.minutes, item.resumed]), [['tt123', 32, true]]);
    assert.equal(matches[0].href, '#/detail/movie/tt123/tt123');
    assert.equal(timeBudgetChoices([other], {}, 500).length, 0);
    assert.equal(timeBudgetChoices([movie], {}, -1).length, 0);
    assert.equal(runtimeMinutes('unknown'), null);
    assert.equal(runtimeMinutes('1h 35min'), 95);
});
test('episode duration belongs to its resume episode; a finished series episode does not become a next-episode estimate', () => {
    const series = { _id: 'tt123', type: 'series', name: 'Series', state: { ...movie.state, video_id: 'tt123:2:3' } };
    assert.equal(timeBudgetChoices([series], {}, 35)[0].href, '#/detail/series/tt123/tt123%3A2%3A3');
    assert.equal(timeBudgetChoices([{ ...series, state: { ...series.state, timeOffset: series.state.duration } }], { 'series:tt123': { runtime: '20 min' } }, 35).length, 0);
});
test('library merge respects tombstones and account boundaries; cast never invents history', () => {
    const saved = { ...movie, _mtime: '2026-11-20T00:00:00Z' };
    const s = storage({ 'streamio-account': 'a', library: JSON.stringify({ items: { a: saved } }), library_recent: JSON.stringify({ items: { a: { ...saved, removed: true, _mtime: '2026-11-21T00:00:00Z' } } }) });
    assert.equal(readLibrary(s, 'b').length, 0);
    assert.equal(readLibrary(s, 'a').length, 0);
    const result = actorMatches([movie, { _id: 'tt124', type: 'movie', name: 'Saved only', state: {} }], { 'movie:tt123': { cast: ['Real Actor'] }, 'movie:tt124': { links: [{ category: 'Cast', name: 'Real Actor' }] } }, 'real');
    assert.deepEqual(result.map(item => item.watched), [true, false]);
    assert.equal(actorMatches([movie], {}, 'real').length, 0);
});
test('metadata requests use only vetted public IMDb IDs and reject mismatched responses', async () => {
    const urls = [];
    const result = await loadLibraryMetadata([movie, { ...movie, _id: 'private:secret' }], { fetchImpl: async (url, options) => {
        urls.push(url); assert.equal(options.credentials, 'omit');
        return { ok: true, json: async () => ({ meta: { id: 'tt999', type: 'movie', cast: ['Wrong Person'] } }) };
    } });
    assert.deepEqual(urls, ['https://v3-cinemeta.strem.io/meta/movie/tt123.json']);
    assert.equal(result.failures, 1); assert.deepEqual(result.metadata, {});
});
test('spoiler-safe video removes unseen title, summary and image but preserves watched episodes and playback identity', () => {
    const { spoilerSafeVideo } = loadActualModule('routes/Details/format.ts');
    const episode = { id: 'tt1:1:2', title: 'The murderer is named', overview: 'A major reveal', thumbnail: 'https://example.org/spoiler.jpg', season: 1, episode: 2, watched: false, deepLinks: { metaDetailsStreams: '#/detail/series/tt1/tt1%3A1%3A2' } };
    const safe = spoilerSafeVideo(episode, true);
    assert.equal(safe.title, 'S1 E2'); assert.equal(safe.thumbnail, null); assert.doesNotMatch(safe.overview, /major reveal/);
    assert.equal(safe.deepLinks, episode.deepLinks);
    assert.equal(spoilerSafeVideo({ ...episode, watched: true }, true).title, episode.title);
});
test('actual calendar episode excludes unseen title and thumbnail from rendered attributes', () => {
    const render = mountActualComponent('routes/Calendar/Episode/Episode.tsx', {
        'stremio/common/workspaceUiCopy': { workspaceUiCopy: () => ({ direction: 'ltr', episodeLabel: () => 'S1 E2' }) },
        '@stremio/stremio-icons/react': { __esModule: true, default: 'Icon' }, 'stremio/components': { Button: 'Button', Image: 'Image' },
    });
    const tree = render({ name: 'Series', title: 'SPOILER_NAME', thumbnail: 'SPOILER_THUMBNAIL', poster: 'series-poster', season: 1, episode: 2, hideSpoilers: true, deepLinks: { metaDetailsStreams: '#/detail/series/tt1/episode' } });
    assert.doesNotMatch(JSON.stringify(tree), /SPOILER_/);
    assert.equal(nodes(tree).find(node => node.type === 'Image').attrs.src, 'series-poster');
    render.unmount();
});
test('language records require exact-version evidence, remain announced after date, and stay account-scoped', () => {
    const now = Date.parse('2026-11-28T12:00:00Z');
    const draft = { title: 'Series S1 E2', language: 'Arabic', region: 'Saudi Arabia', provider: 'Official provider', date: '2026-11-29', version: 'dub', status: 'announced', source: 'https://publisher.example/releases/2', confirmed: true };
    const record = normalizeRelease(draft, now);
    assert.equal(record.status, 'announced');
    assert.throws(() => normalizeRelease({ ...draft, confirmed: false }, now));
    assert.throws(() => normalizeRelease({ ...draft, status: 'available' }, now));
    assert.throws(() => normalizeRelease({ ...draft, source: 'https://127.0.0.1/token' }, now));
    assert.throws(() => normalizeRelease({ ...draft, source: 'https://publisher.example/release?token=private' }, now));
    const s = storage({ 'streamio-account': 'a' }); saveLanguageReleases(s, 'a', [record]);
    assert.equal(readLanguageReleases(s, 'a')[0].status, 'announced');
    assert.deepEqual(readLanguageReleases(s, 'b'), []);
    assert.throws(() => saveLanguageReleases(s, 'b', [record]));
});

test('official language lookup links one verified anime example and sends only the user-selected title in opt-in search', () => {
    const { officialLanguageLookup, OFFICIAL_EXAMPLE } = require('../src/routes/Calendar/versionReleasePolicy');
    const example = officialLanguageLookup(OFFICIAL_EXAMPLE);
    assert.equal(example.href, 'https://www.crunchyroll.com/series/GR751KNZY/attack-on-titan');
    assert.equal(example.evidenceURL, example.href);
    assert.equal(Object.hasOwn(example, 'date'), false);
    assert.equal(Object.hasOwn(example, 'language'), false);
    const selected = officialLanguageLookup({ _id: 'private-library-id', type: 'anime', name: 'My anime & movie', state: { timeWatched: 60000 }, secret: 'private-token' });
    assert.equal(selected.href, 'https://www.crunchyroll.com/search?q=My%20anime%20%26%20movie');
    assert.equal(selected.evidenceURL, '', 'search results never become release evidence');
    assert.doesNotMatch(JSON.stringify(selected), /private-token|private-library-id|timeWatched/);
    assert.equal(officialLanguageLookup({ type: 'anime', name: '' }), null);
});

test('actual release calendar renders its real language tracker with account records and opt-in official links', () => {
    const React = require('react');
    const { renderToStaticMarkup } = require('react-dom/server');
    const month = new Date().toISOString().slice(0, 7);
    const saved = storage({ 'streamio-account': 'a', library: JSON.stringify({ items: {
        series: { _id: 'tt789', type: 'anime', name: 'Account-selected anime', state: {} },
    } }) });
    const record = normalizeRelease({ title: 'Verified episode S1 E2', language: 'Arabic', region: 'Saudi Arabia', provider: 'Official publisher', date: `${month}-01`, version: 'dub', status: 'announced', source: 'https://publisher.example/episode-2', confirmed: true });
    saveLanguageReleases(saved, 'a', [record]);
    const LanguageReleases = loadActualModule('routes/Calendar/LanguageReleases.js', {
        react: React, 'stremio/core/accountStorage': { getActiveAccountId: () => 'a' },
    }, { window: { localStorage: saved } });
    const Calendar = loadActualModule('routes/Calendar/ReleasesCalendar.js', {
        react: React, './LanguageReleases': LanguageReleases,
        'stremio-router': { useNavigateWithOrigin: () => ({ navigateWithOrigin() {} }) },
    });
    const html = renderToStaticMarkup(React.createElement(Calendar, { initialMonth: month }));
    assert.match(html, /Dub &amp; subtitle release tracker/);
    assert.match(html, /Account-selected anime — your library/);
    assert.match(html, /Verified episode S1 E2/);
    assert.match(html, /Announced date — availability unconfirmed/);
    assert.match(html, /https:\/\/publisher\.example\/episode-2/);
    assert.match(html, /href="https:\/\/www\.crunchyroll\.com\/series\/GR751KNZY\/attack-on-titan"/);
    assert.doesNotMatch(html, /Availability personally verified/);
});
