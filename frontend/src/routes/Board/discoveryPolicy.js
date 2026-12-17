// Home discovery policy. Ratings are provider metadata, never playback availability.
const { isAnimeCatalog } = require('../../common/watchCategories');
const MIN_RATING = 7.5;
const CLASSIC_AGE = 20;
const PREVIEW_SIZE = 10;
const keyOf = (item) => {
    if (!item || !['movie', 'series', 'anime'].includes(item.type) || typeof item.id !== 'string') return null;
    const imdb = /^tt\d+$/.test(item.id) ? item.id : (Array.isArray(item.links) ? item.links : []).map((link) => {
        try {
            const url = new URL(link.url);
            return /^(www\.)?imdb\.com$/.test(url.hostname) ? url.pathname.match(/^\/title\/(tt\d+)\/?$/)?.[1] : null;
        } catch (_) { return null; }
    }).find(Boolean);
    return `${item.type}:${imdb || item.id}`;
};
const ratingOf = (item) => {
    const value = item?.imdbRating ?? (Array.isArray(item?.links) ? item.links : []).find((link) => {
        try {
            return link.category === 'imdb' && /^(www\.)?imdb\.com$/.test(new URL(link.url).hostname);
        } catch (_) { return false; }
    })?.name;
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    if (typeof value === 'string' && !/^\d+(\.\d+)?$/.test(value.trim())) return null;
    const score = Number(value);
    return Number.isFinite(score) && score > 0 && score <= 10 ? score : null;
};
const yearOf = (item) => {
    const match = String(item?.releaseInfo || item?.year || '').match(/^(\d{4})(?:$|\D)/);
    return match && Number(match[1]) >= 1888 ? Number(match[1]) : null;
};
const isAnime = (item) => item?.streamioAnime === true || item?.type === 'anime'
    || (Array.isArray(item?.genres) && item.genres.some((genre) => typeof genre === 'string' && genre.trim().toLowerCase() === 'anime'))
    || (Array.isArray(item?.links) && item.links.some((link) => String(link?.category).toLowerCase() === 'genres'
        && typeof link.name === 'string' && link.name.trim().toLowerCase() === 'anime'));
const detailsHref = (item) => {
    if (!keyOf(item)) return null;
    return `#/detail/${encodeURIComponent(item.type)}/${encodeURIComponent(item.id)}`;
};
const distinct = (items) => {
    const seen = new Map();
    const result = [];
    for (const item of items) {
        const key = keyOf(item);
        if (!key || !item.name) continue;
        if (seen.has(key)) {
            const index = seen.get(key);
            // Keep the first provider's metadata and order while retaining
            // positive Anime classification from another declared catalog.
            if (isAnime(item) && !isAnime(result[index])) result[index] = { ...result[index], streamioAnime: true };
        } else {
            seen.set(key, result.length);
            result.push(item);
        }
    }
    return result;
};
const eligible = (items) => distinct(items).filter((item) => ratingOf(item) > MIN_RATING);
const mixTypes = (items, limit = PREVIEW_SIZE) => {
    const movies = items.filter((item) => item.type === 'movie');
    const series = items.filter((item) => item.type === 'series');
    const result = [];
    while (result.length < limit && (movies.length || series.length)) {
        if (movies.length) result.push(movies.shift());
        if (series.length && result.length < limit) result.push(series.shift());
    }
    return result;
};
const classicsOf = (items, now = new Date()) => mixTypes(eligible(items)
    .filter((item) => yearOf(item) !== null && yearOf(item) <= now.getFullYear() - CLASSIC_AGE)
    .sort((a, b) => ratingOf(b) - ratingOf(a)));
const pickRandom = (items, previousKey, random = Math.random) => {
    const candidates = eligible(items);
    const pool = candidates.length > 1 ? candidates.filter((item) => keyOf(item) !== previousKey) : candidates;
    if (!pool.length) return null;
    const value = Math.max(0, Math.min(0.9999999999, Number(random()) || 0));
    return pool[Math.floor(value * pool.length)];
};
const readyItems = (catalogs) => (Array.isArray(catalogs) ? catalogs : []).flatMap((catalog) =>
    catalog?.content?.type === 'Ready' && Array.isArray(catalog.content.content)
        ? catalog.content.content.map((item) => isAnimeCatalog(catalog) && keyOf(item) ? { ...item, streamioAnime: true } : item) : []);
const hiddenSourceCatalog = (catalog) => catalog?.type === 'other' &&
    /^(?:torbox torrents|cloud library sources)$/i.test(String(catalog.name || '').trim());
const homeCatalogs = (catalogs, reserved = []) => {
    const seen = new Set(reserved.map(keyOf).filter(Boolean));
    return (Array.isArray(catalogs) ? catalogs : []).map((catalog) => {
        if (hiddenSourceCatalog(catalog)) return { ...catalog, content: { type: 'Err', content: 'EmptyContent' } };
        if (catalog?.content?.type !== 'Ready' || !Array.isArray(catalog.content.content)) return catalog;
        const local = new Set();
        const content = catalog.content.content.filter((item) => {
            const key = keyOf(item) || `${item?.type}:${item?.id}`;
            if (seen.has(key) || local.has(key)) return false;
            local.add(key);
            return true;
        }).slice(0, PREVIEW_SIZE);
        content.forEach((item) => seen.add(keyOf(item) || `${item?.type}:${item?.id}`));
        return { ...catalog, content: content.length ? { type: 'Ready', content } : { type: 'Err', content: 'EmptyContent' } };
    });
};
const featuredOf = (items, category = 'all', options = {}) => {
    // A movie with art must never hide an unillustrated series in the Series tab.
    const categoryOf = (item) => isAnime(item) ? 'anime' : item.type;
    const candidates = distinct(items).filter((item) => detailsHref(item)
        && (category === 'all' || categoryOf(item) === category));
    const withArtwork = candidates.filter(({ background, poster }) =>
        [background, poster].some((src) => typeof src === 'string' && src.trim()));
    const unique = withArtwork.length ? withArtwork : candidates;
    if (category !== 'all' || options.preserveOrder) return unique.slice(0, 5);
    const groups = ['movie', 'series', 'anime'].map((kind) =>
        unique.filter((item) => categoryOf(item) === kind));
    const result = [];
    while (result.length < 5 && groups.some((group) => group.length)) {
        for (const group of groups) if (group.length && result.length < 5) result.push(group.shift());
    }
    return result;
};
module.exports = { MIN_RATING, CLASSIC_AGE, keyOf, ratingOf, yearOf, isAnime, detailsHref, distinct,
    eligible, classicsOf, pickRandom, readyItems, hiddenSourceCatalog, homeCatalogs, featuredOf };
