const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { loadActualModule } = require('./helpers/actualModuleHarness.cjs');
const { guides, sources } = require('../src/routes/StoryCompanion/catalog');
const { matchGuide, searchGuides, volumeForChapter, chapterBridge, demonNumber, absoluteFromSeason,
    demonPlan, queueCatalogue, queueKey, cleanQueue, readQueue, changeQueue, saveQueue, verifiedCreditTime } = require('../src/routes/StoryCompanion/model');
const Component = loadActualModule('routes/StoryCompanion/StoryCompanion.js');
const storage = () => { const values = new Map(); return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }; };

test('context matching uses exact known title aliases or IDs, never a loose franchise substring', () => {
    assert.equal(matchGuide({ title: 'ＤＥＭＯＮ　ＳＬＡＹＥＲ' }).id, 'demon');
    assert.equal(matchGuide({ title: 'provider label', id: 'tt13616990:1:12' }).id, 'chainsaw');
    assert.equal(matchGuide({ title: 'Star Wars: Episode IV - A New Hope' }).id, 'starwars');
    assert.equal(matchGuide({ title: 'Star Wars Rebels' }), null);
    assert.equal(matchGuide({ title: 'Iron Man 2' }), null);
    assert.equal(matchGuide({}), null);
    assert.equal(searchGuides('serenity')[0].id, 'firefly');
    assert.equal(searchGuides('chainsaw', 'film').length, 0);
});

test('manga bridge keeps the partially adapted chapter 38 and surfaces the skipped chapter 2', () => {
    assert.deepEqual(chapterBridge(1), { start: 1, end: 1, resume: 1, omitted: [] });
    assert.deepEqual(chapterBridge(12), { start: 35, end: 38, resume: 38, omitted: [2] });
    assert.equal(chapterBridge(5).end, 15);
    assert.equal(chapterBridge(6).start, 15);
    for (const value of [0, 13, 2.5, NaN, Infinity]) assert.equal(chapterBridge(value), null);
});

test('English single-volume boundaries are inclusive and never extrapolate across another edition', () => {
    assert.deepEqual(volumeForChapter(7), { volume: 1, start: 1, end: 7 });
    assert.equal(volumeForChapter(8).volume, 2);
    assert.equal(volumeForChapter(38).volume, 5);
    assert.equal(volumeForChapter(44).volume, 6);
    assert.equal(volumeForChapter(97).volume, 11);
    for (const chapter of [0, 98, 1.5, Infinity]) assert.equal(volumeForChapter(chapter), null);
    assert.equal(volumeForChapter(38, 'omnibus'), null);
});

test('Demon Slayer combined-season and separate-arc numbering round-trip without counting films', () => {
    assert.equal(demonNumber(34).season, 2);
    assert.equal(demonNumber(34).episode, 8);
    assert.equal(demonNumber(34, 'arcs').season, 3);
    assert.equal(demonNumber(34, 'arcs').episode, 1);
    assert.equal(absoluteFromSeason(4, 8), 63);
    assert.equal(absoluteFromSeason(5, 8, 'arcs'), 63);
    for (const scheme of ['combined', 'arcs']) for (let absolute = 1; absolute <= 63; absolute++) {
        const row = demonNumber(absolute, scheme);
        assert.equal(absoluteFromSeason(row.season, row.episode, scheme), absolute);
    }
    for (const value of [0, 64, 1.5, 'movie', null]) assert.equal(demonNumber(value), null);
    assert.equal(absoluteFromSeason(0, 1), null);
    assert.equal(absoluteFromSeason(2, 19), null);
});

test('manga-story mode omits only the verified TV-original episode and keeps boundary episodes', () => {
    assert.equal(demonNumber(27).flag, 'TV-original');
    assert.equal(demonPlan(27, 33, true).length, 6);
    assert.equal(demonPlan(27, 33, true)[0], 'demon:episode:28');
    assert.equal(demonPlan(27, 33, false).length, 7);
    assert.equal(demonPlan(1, 63, true).length, 62);
    assert.deepEqual(demonPlan(33, 27, true), []);
});

test('account-scoped queue saves, deduplicates, reorders and completes without changing other accounts', () => {
    const local = storage();
    const ids = ['alien:pair:alien', 'alien:pair:aliens'];
    saveQueue(local, 'account-a', { type: 'add', ids });
    saveQueue(local, 'account-a', { type: 'add', ids });
    assert.equal(readQueue(local, 'account-a').length, 2);
    assert.equal(readQueue(local, 'account-b').length, 0);
    const moved = saveQueue(local, 'account-a', { type: 'move', id: ids[1], direction: -1 });
    assert.deepEqual(moved.map((item) => item.id), ids.toReversed());
    const done = saveQueue(local, 'account-a', { type: 'done', id: ids[1] });
    assert.equal(done[0].done, true);
    assert.equal(saveQueue(local, 'account-a', { type: 'remove', id: ids[0] }).length, 1);
    assert.equal(queueKey(null), null);
    assert.equal(queueKey('\ud800'), null);
    assert.throws(() => saveQueue(local, null, { type: 'add', ids }), /Sign in/);
});

test('stored data cannot inject arbitrary titles or URLs, and capacity failures preserve the saved plan', () => {
    assert.deepEqual(cleanQueue([{ id: 'constructor' }, { id: { toString: {} } }, null,
        { id: 'chainsaw:chapter:38', done: 'true', href: 'javascript:evil()' }]), [{ id: 'chainsaw:chapter:38', done: false }]);
    const local = storage();
    local.setItem(queueKey('account-a'), '{invalid');
    assert.deepEqual(readQueue(local, 'account-a'), []);
    const ids = Object.keys(queueCatalogue).slice(0, 100);
    saveQueue(local, 'account-a', { type: 'add', ids });
    const before = local.getItem(queueKey('account-a'));
    assert.throws(() => saveQueue(local, 'account-a', { type: 'add', ids: Object.keys(queueCatalogue) }), /100 items/);
    assert.equal(local.getItem(queueKey('account-a')), before);
    assert.throws(() => saveQueue({ getItem: () => null, setItem: () => { throw Error('quota'); } }, 'a', { type: 'add', ids: [ids[0]] }), /quota/);
    assert.equal(changeQueue([], { type: 'add', ids: ['constructor'] }).length, 0);
});

test('credit timings require exact cut, integral seconds and a registered evidence source', () => {
    const credits = guides.find((guide) => guide.id === 'ironman').credits;
    assert.equal(verifiedCreditTime(credits, credits.cut), null);
    const fixture = { cut: 'owned-test-release', timestamp: { verified: true, seconds: 123, source: 'credits' } };
    assert.equal(verifiedCreditTime(fixture, 'owned-test-release'), 123);
    assert.equal(verifiedCreditTime(fixture, 'other-release'), null);
    assert.equal(verifiedCreditTime({ ...fixture, timestamp: { ...fixture.timestamp, source: 'constructor' } }, fixture.cut), null);
    assert.equal(verifiedCreditTime({ ...fixture, timestamp: { ...fixture.timestamp, verified: false } }, fixture.cut), null);
});

test('real component renders every seeded guide, preserves manual unknowns, and embeds collapsed in Details', () => {
    for (const guide of guides) {
        const html = renderToStaticMarkup(React.createElement(Component, { identity: 'owned-test-account', context: { title: guide.title } }));
        assert.match(html, /^<details class="embed"><summary>/);
        assert.doesNotMatch(html, /^<details[^>]* open/);
        assert.match(html, /Sources &amp; coverage/);
        assert.match(html, /Your next-up plan/);
    }
    const html = renderToStaticMarkup(React.createElement(Component, { context: { title: 'Unmapped <title>' } }));
    assert.match(html, /No curated match/);
    assert.match(html, /Unmapped &lt;title&gt;/);
    assert.match(html, /No reviewed guide yet/);
    assert.match(html, /Sign in to save/);
    assert.doesNotMatch(html, /Pick up the manga/);
    for (const source of Object.values(sources)) assert.equal(new URL(source.url).protocol, 'https:');
});

test('real component refuses unsupported context episodes instead of reporting the default bridge', () => {
    const html = renderToStaticMarkup(React.createElement(Component, { context: { title: 'Chainsaw Man', season: 2, episode: 1 } }));
    assert.match(html, /This episode is not mapped/);
    assert.doesNotMatch(html, /Read from 38/);
    const special = renderToStaticMarkup(React.createElement(Component, { context: { title: 'Demon Slayer', season: 0, episode: 1 } }));
    assert.match(special, /No reviewed match for these numbers/);
    assert.doesNotMatch(special, /<h4>Absolute 27/);
});

test('film and series details point back to the exact catalogued novel', () => {
    const adaptations = require('../src/routes/StoryCompanion/adaptations.json');
    const library = require('../../gateway/integrations/data/classic-books.json').books;
    for (const [id, book] of Object.entries(adaptations)) {
        assert.equal(library.find((entry) => entry.id === id)?.title.toLowerCase(), book.title.toLowerCase());
        for (const screen of book.screen) {
            const html = renderToStaticMarkup(React.createElement(Component, { context: screen }));
            assert.ok(html.includes('#/books?q=' + encodeURIComponent(book.title)));
            assert.ok(html.includes(screen.credit));
        }
    }
    const unrelated = renderToStaticMarkup(React.createElement(Component, { context: { type: 'series', id: 'tt0054387' } }));
    assert.doesNotMatch(unrelated, /Read the original novel/);
});
