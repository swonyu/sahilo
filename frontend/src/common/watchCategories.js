// Streamio viewing category additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const { validTransport, requiresExtra, catalogPath, safeLabel } = require('../routes/StreamingServices/servicesPolicy');

const hasControl = (value) => Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
const CATEGORIES = [
    { id: 'movie', label: 'Movies' },
    { id: 'series', label: 'Series' },
    { id: 'anime', label: 'Anime' },
];
const ANIME_QUALIFIERS = new Set(['anime', 'all', 'popular', 'trending', 'top', 'rated', 'seasonal',
    'movie', 'movies', 'series', 'tv', 'show', 'shows', 'latest', 'new', 'release', 'releases',
    'recent', 'recently', 'added', 'airing', 'upcoming', 'featured', 'catalog', 'catalogue']);
const isAnimeCatalog = (catalog) => {
    if (catalog?.type === 'anime') return true;
    const label = safeLabel(catalog?.name);
    if (!label) return false;
    const words = label.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/);
    return words.includes('anime') && words.every((word) => ANIME_QUALIFIERS.has(word) || /^\d{4}$/.test(word));
};
const declaredCatalogs = (addons) => {
    const entries = [];
    const seen = new Set();
    for (const addon of Array.isArray(addons) ? addons : []) {
        if (!addon || addon.installed === false || !validTransport(addon.transportUrl)) continue;
        for (const catalog of Array.isArray(addon.manifest?.catalogs) ? addon.manifest.catalogs : []) {
            if (!catalog || !CATEGORIES.some(({ id }) => id === catalog.type) || requiresExtra(catalog)) continue;
            if (typeof catalog.id !== 'string' || !catalog.id.trim() || catalog.id.length > 500
                || hasControl(catalog.id)) continue;
            const path = catalogPath(addon.transportUrl, catalog.type, catalog.id);
            if (!path || seen.has(path)) continue;
            seen.add(path);
            entries.push({ href: '#' + path, transportUrl: addon.transportUrl, type: catalog.type, id: catalog.id,
                name: safeLabel(catalog.name) || 'Browse titles', source: safeLabel(addon.manifest.name),
                anime: isAnimeCatalog(catalog) });
        }
    }
    return entries;
};
const animeQuery = (href) => {
    const query = href.indexOf('?');
    return query >= 0 && new URLSearchParams(href.slice(query + 1)).getAll('genre')
        .some((value) => value.trim().toLowerCase() === 'anime');
};
const nativeEntry = (option, entries) => {
    const link = option?.deepLinks?.discover;
    if (typeof link !== 'string' || hasControl(link) || /\s/u.test(link)) return null;
    const href = link.startsWith('#') ? link : '#' + link;
    if (!href.startsWith('#/discover/') || href.indexOf('#', 1) !== -1) return null;
    const path = href.split('?')[0];
    const entry = entries.find((item) => item.href === path && item.type === option.type
        && (option.id === undefined || option.id === item.id));
    return entry ? { ...entry, href, animeGenre: animeQuery(href) } : null;
};
const getWatchCategoryLinks = ({ addons, catalogs, types, reading = false } = {}) => {
    const entries = declaredCatalogs(addons);
    const nativeCatalogs = (Array.isArray(catalogs) ? catalogs : []).map((item) => nativeEntry(item, entries)).filter(Boolean);
    const nativeTypes = (Array.isArray(types) ? types : []).map((item) => nativeEntry(item, entries)).filter(Boolean);
    const candidates = [...nativeTypes, ...nativeCatalogs, ...entries];
    return CATEGORIES.flatMap((category) => {
        const matches = (item) => category.id === 'anime' ? item.anime
            : item.type === category.id && !item.anime && !item.animeGenre;
        const matching = candidates.filter(matches);
        const selected = category.id === 'anime'
            ? matching.find((item) => item.type === 'anime') || matching.find((item) => item.type === 'series') || matching[0]
            : matching[0];
        return selected ? [{ ...category, href: selected.href, collection: selected.name, source: selected.source }] : [];
    }).concat(reading ? [{ id: 'books', label: 'Books', href: '#/books' }, { id: 'manga', label: 'Manga', href: '#/manga' }] : []);
};
const watchCategoryForRequest = (request, addons) => {
    const path = request?.path;
    if (!path) return null;
    const entry = declaredCatalogs(addons).find((item) => item.transportUrl === request.base
        && item.type === path.type && item.id === path.id);
    const animeGenre = (Array.isArray(path.extra) ? path.extra : []).some((extra) => Array.isArray(extra)
        && extra[0] === 'genre' && typeof extra[1] === 'string' && extra[1].trim().toLowerCase() === 'anime');
    if (path.type === 'anime' || entry?.anime || animeGenre) return 'anime';
    return path.type === 'movie' || path.type === 'series' ? path.type : null;
};

module.exports = { getWatchCategoryLinks, watchCategoryForRequest, isAnimeCatalog };
