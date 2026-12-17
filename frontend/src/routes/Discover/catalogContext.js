// Streamio catalogue context additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Use only native selectable links for supported filters; never invent provider extras.
const { catalogPath } = require('../StreamingServices/servicesPolicy');

const hasControl = (value) => Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
const normalize = (value) => typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase() : '';

const discoverRoute = (value) => {
    if (typeof value !== 'string' || value.length > 16000 || hasControl(value) || /\s/u.test(value)) return null;
    let route = value.startsWith('#') ? value.slice(1) : value;
    if (route.startsWith('stremio:///')) route = route.slice('stremio://'.length);
    if (!route.startsWith('/discover/') || route.includes('#')) return null;
    try {
        const parsed = new URL(route, 'https://streamio.invalid');
        const segments = parsed.pathname.split('/');
        if (segments.length !== 5 || segments[1] !== 'discover') return null;
        const identity = segments.slice(2).map((segment) => decodeURIComponent(segment));
        return { identity, pathname: parsed.pathname, search: parsed.search, query: parsed.searchParams };
    } catch (_) {
        return null;
    }
};

const sameCatalog = (route, request) => route && request?.path
    && route.identity[0] === request.base
    && route.identity[1] === request.path.type
    && route.identity[2] === request.path.id;

const contextualizeGenreLinks = (links, request, extra) => {
    const genre = (Array.isArray(extra) ? extra : []).find((item) => item?.name === 'genre');
    const options = Array.isArray(genre?.options) ? genre.options : [];
    return (Array.isArray(links) ? links : []).map((link) => {
        if (link?.category !== 'Genres' || !normalize(link.name)) return link;
        const option = options.find((item) => normalize(item?.value) === normalize(link.name));
        const native = discoverRoute(option?.deepLinks?.discover);
        if (sameCatalog(native, request) && catalogPath(...native.identity) !== null
            && native.query.getAll('genre').length === 1
            && native.query.get('genre') === option.value) {
            return { ...link, url: 'stremio://' + native.pathname + native.search };
        }
        const original = discoverRoute(link.url);
        return original && !sameCatalog(original, request)
            ? { ...link, name: link.name + ' · Other catalogue' }
            : link;
    });
};

// A real deep link can carry a filter even when an installed manifest omitted
// its selectable metadata. Describe only the active route, never invent options.
const unrepresentedCatalogFilters = (query, extra) => ['genre', 'search'].flatMap((name) => {
    const values = query.getAll(name).filter((value) => value.trim().length > 0);
    if (!values.length) return [];
    const control = (Array.isArray(extra) ? extra : []).find((item) => item?.name === name);
    const options = Array.isArray(control?.options) ? control.options : [];
    const selected = values.length === 1 && options.some((option) =>
        option.selected === true && option.value === values[0]);
    const canClear = control?.isRequired !== true;
    const clearOption = options.some((option) => option.value === null
        && typeof option.deepLinks?.discover === 'string');
    if (selected && (!canClear || clearOption)) return [];
    return [{ name, values, canClear }];
});

const clearCatalogFilter = (query, name) => {
    const next = new URLSearchParams(query);
    if (!['genre', 'search'].includes(name)) return next;
    next.delete(name);
    // A different result set must start on its first page.
    next.delete('skip');
    return next;
};

module.exports = { contextualizeGenreLinks, unrepresentedCatalogFilters, clearCatalogFilter };
