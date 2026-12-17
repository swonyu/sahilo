const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
const { COLLECTIONS, FILM_IDS, getCollection, getServicesHref } = require('../src/routes/StreamingServices/movieCollections');
const discovery = require('../src/routes/StreamingServices/collectionDiscovery');
const { getDiscovery, getUpcoming, UPCOMING, currentUpcoming, readDiscoveryQuery, getDiscoveryHref, formatReleaseDate } = discovery;
const now = Date.parse('2026-11-13T12:00:00Z');
const ids = (result) => result.groups.flatMap(({ items }) => items.map(({ id }) => id));

test('twenty collections preserve exact metadata identities and exclude unverified candidates', () => {
    assert.equal(COLLECTIONS.length, 20);
    assert.equal(FILM_IDS.length, 102);
    assert.equal(new Set(FILM_IDS).size, 102);
    assert.equal(getCollection('toy-story').films.at(-1).id, 'tt29355505');
    assert.ok(!FILM_IDS.includes('tt26443597'), 'Zootopia must not appear as Toy Story');
    assert.deepEqual(getCollection('mad-max').films.slice(0, 2).map(({ year }) => year), [1979, 1981]);
    assert.equal(getCollection('jurassic-world').films.length, 4);
    const evidence = require('./fixtures/collection-metadata.json');
    for (const row of evidence.films) {
        const film = getCollection(row.collection).films.find(({ id }) => id === row.id);
        assert.equal(film.title, row.title); assert.equal(film.year, row.year);
        assert.equal(row.source, `https://v3-cinemeta.strem.io/meta/movie/${row.id}.json`);
    }
});
test('All shows each collection once while individual filters preserve their membership', () => {
    const all = getDiscovery({ now });
    assert.deepEqual(all.counts, { all: 20, popular: 8, new: 14, upcoming: 4 });
    assert.equal(ids(all).length, 20); assert.equal(new Set(ids(all)).size, 20);
    assert.deepEqual(all.groups.map(({ id }) => id), ['upcoming', 'popular', 'new', 'all']);
    assert.equal(ids(getDiscovery({ now, section: 'new' })).length, 14);
    assert.equal(ids(getDiscovery({ now, section: 'popular' })).length, 8);
    assert.equal(ids(getDiscovery({ now, section: 'upcoming' })).length, 4);
});
test('search finds films inside a collection, supports punctuation/diacritics and updates every filter count', () => {
    assert.deepEqual(ids(getDiscovery({ now, search: 'fellowship ring' })), ['the-lord-of-the-rings']);
    assert.deepEqual(ids(getDiscovery({ now, search: 'Déád Réckoning' })), ['mission-impossible']);
    assert.deepEqual(ids(getDiscovery({ now, search: 'spider-man across' })), ['spider-verse']);
    assert.equal(discovery.normalizeSearch('كِتَاب'), 'كتاب');
    assert.deepEqual(getDiscovery({ now, search: 'does not exist' }).counts, { all: 0, popular: 0, new: 0, upcoming: 0 });
});
test('New describes a thirty-day addition window, not a film premiere and not a future addition', () => {
    assert.equal(getDiscovery({ now: Date.parse('2026-11-12'), section: 'new' }).counts.new, 0);
    assert.equal(getDiscovery({ now: Date.parse('2026-12-12T23:59:59Z'), section: 'new' }).counts.new, 14);
    assert.equal(getDiscovery({ now: Date.parse('2026-12-13'), section: 'new' }).counts.new, 0);
});
test('upcoming dates expire after their release day or the evidence window, while collections remain browsable', () => {
    assert.ok(getUpcoming('dune', Date.parse('2026-12-18T23:59:59Z')));
    assert.equal(getUpcoming('dune', Date.parse('2026-12-19')), null);
    assert.ok(getUpcoming('spider-verse', Date.parse('2026-12-27T23:59:59Z')));
    assert.equal(getUpcoming('spider-verse', Date.parse('2026-12-28')), null);
    assert.equal(getUpcoming('dune', Date.parse('2026-11-12')), null);
    const later = getDiscovery({ now: Date.parse('2027-01-01') });
    assert.equal(later.counts.upcoming, 0); assert.equal(new Set(ids(later)).size, 20);
});
test('invalid calendar days and stale, future or overlong checks never create an upcoming claim', () => {
    const base = UPCOMING[0];
    for (const patch of [{ date: '2026-02-30' }, { date: '2028-01-01' }, { checkedAt: '2026-11-14' }, { expiresAt: '2027-01-01' }, { expiresAt: '2026-11-13' }, { date: null }]) {
        assert.equal(currentUpcoming({ ...base, ...patch }, now), false);
    }
    assert.equal(currentUpcoming(base, NaN), false);
    assert.equal(formatReleaseDate('2026-12-18'), '18 Dec 2026');
});
test('upcoming links are official HTTPS announcements, region qualified, and never in playback lists', () => {
    for (const item of UPCOMING) {
        const url = new URL(item.source);
        assert.equal(url.protocol, 'https:');
        assert.ok(['movies.disney.com', 'www.legendary.com', 'www.sony.com'].includes(url.hostname));
        assert.match(item.region, /US|region unconfirmed/);
        assert.ok(!getCollection(item.collectionId).films.some(({ title }) => title === item.title));
    }
    assert.match(getUpcoming('marvel-infinity-saga', now).note, /not a complete/);
});
test('discovery URL state preserves service filters, survives details and rejects unrecognized sections', () => {
    const query = new URLSearchParams('type=series&order=az&view=collections&collection=the-hobbit');
    const href = getDiscoveryHref(query, { section: 'upcoming', search: 'Dune & Part' });
    const next = new URL(href, 'https://fixture.invalid').searchParams;
    assert.equal(next.get('type'), 'series'); assert.equal(next.get('order'), 'az'); assert.equal(next.has('collection'), false);
    assert.deepEqual(readDiscoveryQuery(next), { section: 'upcoming', search: 'Dune & Part' });
    const detail = getServicesHref(next, true, 'dune');
    assert.deepEqual(readDiscoveryQuery(new URL(detail, 'https://fixture.invalid').searchParams), readDiscoveryQuery(next));
    assert.deepEqual(readDiscoveryQuery(new URLSearchParams('collectionSection=__proto__&collectionSearch=' + 'a'.repeat(200))), { section: 'all', search: 'a'.repeat(100) });
    assert.ok(!getDiscoveryHref(next, { section: '//evil.test', search: '' }).includes('collectionSection'));
});

const source = babel.transformSync(fs.readFileSync(require.resolve('../src/routes/StreamingServices/CollectionView'), 'utf8'), { configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')] }).code;
const nodes = (node) => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...node.children.flatMap(nodes)];
const text = (node) => node == null || typeof node === 'boolean' ? '' : Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'object' ? node.children.map(text).join(' ') : String(node);
function harness(queryText = '') {
    let query = new URLSearchParams(queryText), timer, listener, time = now, effectIndex = 0;
    const mounted = new Set();
    const cleanups = [], navigations = [], module = { exports: {} }, state = [now];
    const clock = { now: () => time };
    const props = require('prop-types');
    vm.runInNewContext(source, { module, Date: clock, setInterval(fn) { timer = fn; return 7; }, clearInterval(id) { assert.equal(id, 7); timer = null; }, document: {
        hidden: false, addEventListener(event, fn) { assert.equal(event, 'visibilitychange'); listener = fn; }, removeEventListener(event, fn) { assert.equal(fn, listener); listener = null; },
    }, require(name) {
        if (name === 'react') return { createElement: (type, attrs, ...children) => ({ type, attrs: attrs || {}, children }), useRef: () => ({ current: null }), useEffect: (fn) => { const index = effectIndex++; if (!mounted.has(index)) { mounted.add(index); const cleanup = fn(); if (cleanup) cleanups.push(cleanup); } }, useState: () => [state[0], (value) => { state[0] = value; }] };
        if (name === 'prop-types') return props;
        if (name === 'react-router-dom') return { Link: 'Link', useLocation: () => ({}), useNavigate: () => (href, options) => { navigations.push({ href, options }); query = new URL(href, 'https://fixture.invalid').searchParams; } };
        if (name === './styles.less') return new Proxy({}, { get: (_, key) => key });
        if (name === './useCollectionLibrary') return () => ({ saved: new Set(), progress: null, save() {}, cancel() {} });
        return require('../src/routes/StreamingServices/' + name.slice(2));
    } });
    return { render: () => { effectIndex = 0; return module.exports.CollectionIndex({ query }); }, details: (id) => module.exports.CollectionDetails({ collection: getCollection(id), query }), navigations,
        advance(value) { time = value; timer(); }, close() { cleanups.forEach((fn) => fn()); }, get timer() { return timer; }, get listener() { return listener; } };
}
test('rendered filters have counts/pressed semantics and search uses replace without losing service filters', () => {
    const h = harness('view=collections&type=series');
    const tree = h.render();
    assert.equal(nodes(tree).filter(({ attrs }) => attrs['data-collection']).length, 20);
    const filters = nodes(tree).filter(({ type }) => type === 'button');
    assert.equal(filters.length, 4); assert.equal(filters[0].attrs['aria-pressed'], true);
    nodes(tree).find(({ type }) => type === 'input').attrs.onChange({ target: { value: 'Dune' } });
    assert.equal(h.navigations[0].options.replace, true);
    assert.ok(h.navigations[0].href.includes('type=series'));
    assert.match(text(h.render()), /1\s+collection/);
    h.close(); assert.equal(h.timer, null); assert.equal(h.listener, null);
});
test('empty state clears filters and source announcement is separate from collection navigation', () => {
    const h = harness('view=collections&collectionSection=upcoming&collectionSearch=nope');
    const tree = h.render(); assert.match(text(tree), /No matching collections/);
    nodes(tree).find((n) => n.type === 'button' && text(n) === 'Show all collections').attrs.onClick();
    assert.equal(h.navigations.at(-1).href, '/services?view=collections');
    const detail = h.details('dune');
    assert.match(text(detail), /Saudi release date not verified/);
    const link = nodes(detail).find(({ type, attrs }) => type === 'a' && attrs.href);
    assert.equal(link.attrs.rel, 'noopener noreferrer');
    assert.equal(link.attrs.href, 'https://www.legendary.com/film/dune-part-three/');
});
test('mounted discovery refresh removes expired upcoming cards without losing the full catalogue', () => {
    const h = harness('view=collections&collectionSection=upcoming');
    assert.equal(nodes(h.render()).filter(({ attrs }) => attrs['data-collection']).length, 4);
    h.advance(Date.parse('2026-12-28T00:00:00Z'));
    const expired = h.render();
    assert.equal(nodes(expired).filter(({ attrs }) => attrs['data-collection']).length, 0);
    assert.match(text(expired), /No recently verified upcoming dates/);
    nodes(expired).find((n) => n.type === 'button' && text(n) === 'Show all collections').attrs.onClick();
    assert.equal(nodes(h.render()).filter(({ attrs }) => attrs['data-collection']).length, 20);
    h.close(); assert.equal(h.timer, null); assert.equal(h.listener, null);
});
