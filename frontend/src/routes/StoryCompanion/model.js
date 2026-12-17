// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const { guides, chainsawRanges, chainsawVolumes, demonArcs, sources } = require('./catalog');
const MAX_QUEUE = 100;
const normalizeTitle = (value) => typeof value === 'string' ? value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() : '';
const matchGuide = (context) => {
    if (!context) return null;
    const id = typeof context.id === 'string' ? context.id.split(':')[0] : '';
    return guides.find((guide) => id && guide.ids.includes(id)) || guides.find((guide) =>
        [guide.title, ...guide.aliases].some((title) => normalizeTitle(title) === normalizeTitle(context.title))) || null;
};
const searchGuides = (query, category = 'all') => {
    const text = normalizeTitle(query);
    return guides.filter((guide) => (category === 'all' || guide.category === category) &&
        (!text || [guide.title, ...guide.aliases, ...guide.tags].some((value) => normalizeTitle(value).includes(text))));
};
const volumeForChapter = (chapter, edition = 'viz-single') => {
    if (edition !== 'viz-single' || !Number.isInteger(chapter)) return null;
    const index = chainsawVolumes.findIndex(([start, end]) => chapter >= start && chapter <= end);
    return index < 0 ? null : { volume: index + 1, start: chainsawVolumes[index][0], end: chainsawVolumes[index][1] };
};
const chapterBridge = (episode) => {
    const range = Number.isInteger(episode) ? chainsawRanges[episode - 1] : null;
    return range ? { start: range[0], end: range[1], resume: range[1], omitted: episode >= 2 ? [2] : [] } : null;
};
const demonNumber = (absolute, scheme = 'combined') => {
    if (!Number.isInteger(absolute) || !['combined', 'arcs'].includes(scheme)) return null;
    const arc = demonArcs.find((item) => absolute >= item.start && absolute < item.start + item.count);
    if (!arc) return null;
    const arcEpisode = absolute - arc.start + 1;
    return { absolute, arc, arcEpisode, season: scheme === 'arcs' ? arc.arcSeason : arc.season,
        episode: arcEpisode + (scheme === 'arcs' ? 0 : arc.offset), flag: absolute === 27 ? 'TV-original' : 'Manga-based' };
};
const absoluteFromSeason = (season, episode, scheme = 'combined') => {
    if (!Number.isInteger(season) || !Number.isInteger(episode)) return null;
    for (let absolute = 1; absolute <= 63; absolute++) {
        const item = demonNumber(absolute, scheme);
        if (item && item.season === season && item.episode === episode) return absolute;
    }
    return null;
};
const demonPlan = (from, to, mangaOnly) => {
    if (!demonNumber(from) || !demonNumber(to) || from > to) return [];
    return Array.from({ length: to - from + 1 }, (_, i) => from + i)
        .filter((absolute) => !mangaOnly || absolute !== 27).map((absolute) => `demon:episode:${absolute}`);
};
const catalogueSearch = (title) => `#/search?search=${encodeURIComponent(title)}`;
const queueCatalogue = {};
for (const guide of guides) {
    for (const route of guide.routes || []) for (const film of route.steps) {
        const id = `${guide.id}:route:${film.id}`;
        queueCatalogue[id] = { id, title: `${film.title} (${film.year})`, kind: 'Watch', href: catalogueSearch(film.title) };
    }
    for (const film of guide.pair?.films || []) {
        const id = `${guide.id}:pair:${film.id}`;
        queueCatalogue[id] = { id, title: `${film.title} (${film.year})`, kind: 'Watch', href: catalogueSearch(film.title) };
    }
}
for (let chapter = 1; chapter <= 97; chapter++) {
    const id = `chainsaw:chapter:${chapter}`;
    queueCatalogue[id] = { id, title: `Chainsaw Man · chapter ${chapter}`, kind: 'Read', href: sources.viz.url };
}
for (let absolute = 1; absolute <= 63; absolute++) {
    const item = demonNumber(absolute);
    const id = `demon:episode:${absolute}`;
    queueCatalogue[id] = { id, title: `Demon Slayer · ${item.arc.title} ${item.arcEpisode}`, kind: `Watch · absolute ${absolute}`, href: catalogueSearch('Demon Slayer') };
}
const queueKey = (identity) => {
    if (typeof identity !== 'string' || !identity.trim() || identity.length > 256) return null;
    try { return `streamio-story-plan:v1:${encodeURIComponent(identity)}`; } catch { return null; }
};
const cleanQueue = (value) => {
    if (!Array.isArray(value)) return [];
    const seen = new Set();
    return value.filter((item) => {
        if (!item || typeof item.id !== 'string' || !Object.hasOwn(queueCatalogue, item.id) || seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
    }).slice(0, MAX_QUEUE).map((item) => ({ id: item.id, done: item.done === true }));
};
const readQueue = (storage, identity) => {
    const key = queueKey(identity);
    if (!key) return [];
    const raw = storage.getItem(key);
    if (!raw) return [];
    try { return cleanQueue(JSON.parse(raw)); } catch { return []; }
};
const changeQueue = (current, action) => {
    const items = cleanQueue(current);
    if (action.type === 'add') {
        const existing = new Set(items.map((item) => item.id));
        for (const id of action.ids || []) if (typeof id === 'string' && Object.hasOwn(queueCatalogue, id) && !existing.has(id)) {
            items.push({ id, done: false });
            existing.add(id);
        }
        if (items.length > MAX_QUEUE) throw Error('Your plan holds 100 items. Remove a few before adding this route.');
    } else {
        const index = items.findIndex((item) => item.id === action.id);
        if (index < 0) return items;
        if (action.type === 'remove') items.splice(index, 1);
        if (action.type === 'done') items[index].done = !items[index].done;
        if (action.type === 'move' && [-1, 1].includes(action.direction)) {
            const to = index + action.direction;
            if (to >= 0 && to < items.length) [items[index], items[to]] = [items[to], items[index]];
        }
    }
    return items;
};
const saveQueue = (storage, identity, action) => {
    const key = queueKey(identity);
    if (!key) throw Error('Sign in to save a plan on this device.');
    const items = changeQueue(readQueue(storage, identity), action);
    storage.setItem(key, JSON.stringify(items));
    return items;
};
// A title match is insufficient: timed credit data must name the exact release and evidence.
const verifiedCreditTime = (record, cut) => record?.cut === cut && record?.timestamp?.verified === true &&
    Number.isInteger(record.timestamp.seconds) && record.timestamp.seconds >= 0 && typeof record.timestamp.source === 'string' && Object.hasOwn(sources, record.timestamp.source)
    ? record.timestamp.seconds : null;

module.exports = { MAX_QUEUE, normalizeTitle, matchGuide, searchGuides, volumeForChapter, chapterBridge,
    demonNumber, absoluteFromSeason, demonPlan, catalogueSearch, queueCatalogue, queueKey, cleanQueue,
    readQueue, changeQueue, saveQueue, verifiedCreditTime };
