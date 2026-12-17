// Streamio Collections additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const { COLLECTIONS, getServicesHref } = require('./movieCollections');
const additions = require('./collectionCatalogue');
const DAY = 86400000;
const ADDED_AT = '2026-11-13';
const newIds = new Set(additions.map(([id]) => id));
const POPULAR_IDS = Object.freeze(['the-lord-of-the-rings', 'harry-potter', 'the-dark-knight', 'marvel-infinity-saga', 'dune', 'john-wick', 'spider-verse', 'back-to-the-future']);
const SECTIONS = Object.freeze([
    { id: 'all', label: 'All' },
    { id: 'popular', label: 'Popular' },
    { id: 'new', label: 'New' },
    { id: 'upcoming', label: 'Coming soon' },
]);
// Editorial records, not playback availability. Refresh the evidence before extending expiresAt.
const UPCOMING = Object.freeze([
    { collectionId: 'dune', title: 'Dune: Part Three', date: '2026-12-18', region: 'Studio date · region unconfirmed',
        source: 'https://www.legendary.com/film/dune-part-three/' },
    { collectionId: 'marvel-infinity-saga', title: 'Avengers: Doomsday', date: '2026-12-18', region: 'US theatrical',
        source: 'https://movies.disney.com/avengers-doomsday', note: 'Start with the Infinity Saga foundations. This is not a complete Doomsday preparation list.' },
    { collectionId: 'jumanji', title: 'Jumanji: Open World', date: '2026-12-25', region: 'US theatrical',
        source: 'https://www.sony.com/en/SonyInfo/blog/2026/05/19/' },
    { collectionId: 'spider-verse', title: 'Spider-Man: Beyond the Spider-Verse', date: '2027-06-18', region: 'US theatrical',
        source: 'https://www.sony.com/en/SonyInfo/blog/2026/05/19/' },
].map((entry) => Object.freeze({ ...entry, checkedAt: '2026-11-13', expiresAt: '2026-12-28' })));

const dateValue = (value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
    const time = Date.parse(`${value}T00:00:00Z`);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : NaN;
};
const currentUpcoming = (entry, now = Date.now()) => {
    const release = dateValue(entry?.date), checked = dateValue(entry?.checkedAt), expires = dateValue(entry?.expiresAt);
    return Number.isFinite(now) && checked <= now && now < expires && expires <= checked + 45 * DAY
        && release + DAY > now && release <= now + 366 * DAY;
};
const getUpcoming = (id, now = Date.now()) => UPCOMING.find((item) => item.collectionId === id && currentUpcoming(item, now)) || null;
const formatReleaseDate = (date) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(dateValue(date));
const normalizeSearch = (value) => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const readDiscoveryQuery = (query) => ({
    section: SECTIONS.some(({ id }) => id === query.get('collectionSection')) ? query.get('collectionSection') : 'all',
    search: (query.get('collectionSearch') || '').slice(0, 100),
});
const getDiscoveryHref = (query, { section, search }) => {
    const next = new URLSearchParams(query);
    if (SECTIONS.some(({ id }) => id === section) && section !== 'all') next.set('collectionSection', section);
    else next.delete('collectionSection');
    if (search?.trim()) next.set('collectionSearch', search.slice(0, 100));
    else next.delete('collectionSearch');
    return getServicesHref(next, true);
};
const getDiscovery = ({ search = '', section = 'all', now = Date.now() } = {}) => {
    const terms = normalizeSearch(search).split(' ').filter(Boolean);
    const matches = COLLECTIONS.filter((item) => {
        const haystack = normalizeSearch([item.title, item.scope, ...item.films.map(({ title }) => title)].join(' '));
        return terms.every((term) => haystack.includes(term));
    });
    const popular = matches.filter(({ id }) => POPULAR_IDS.includes(id)).sort((a, b) => POPULAR_IDS.indexOf(a.id) - POPULAR_IDS.indexOf(b.id));
    const added = dateValue(ADDED_AT);
    const fresh = matches.filter(({ id }) => newIds.has(id) && now >= added && now < added + 30 * DAY);
    const upcoming = matches.filter(({ id }) => getUpcoming(id, now)).sort((a, b) => getUpcoming(a.id, now).date.localeCompare(getUpcoming(b.id, now).date));
    const counts = { all: matches.length, popular: popular.length, new: fresh.length, upcoming: upcoming.length };
    const groups = [
        { id: 'upcoming', title: 'Coming soon', description: 'Catch up before the next film. Dates are regional and may change.', items: upcoming },
        { id: 'popular', title: 'Popular collections', description: 'Selected collections in a fixed order.', items: popular },
        { id: 'new', title: 'New to Collections', description: 'Film series added in the last 30 days.', items: fresh },
        { id: 'all', title: 'More collections', description: 'Browse film series.', items: matches },
    ];
    const seen = new Set();
    const selected = section === 'all' || !SECTIONS.some(({ id }) => id === section) ? groups : groups.filter(({ id }) => id === section);
    return { counts, groups: selected.map((group) => ({ ...group, items: group.items.filter(({ id }) => {
        if (seen.has(id)) return false;
        seen.add(id); return true;
    }) })).filter(({ items }) => items.length) };
};
module.exports = { ADDED_AT, SECTIONS, UPCOMING, POPULAR_IDS, currentUpcoming, getUpcoming, formatReleaseDate, normalizeSearch, readDiscoveryQuery, getDiscoveryHref, getDiscovery };
