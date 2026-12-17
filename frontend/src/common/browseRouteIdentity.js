// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Route identity follows the selected model, never a response object's identity.
const extraKey = (entries) => (Array.isArray(entries) ? entries : [])
    .filter(([name]) => name !== 'skip' && name !== 'epg_date')
    .map(([name, value]) => [String(name), String(value)])
    .sort(([a, av], [b, bv]) => a.localeCompare(b) || av.localeCompare(bv));
const catalogRequestKey = (request) => request?.path ? JSON.stringify([
    request.base, request.path.type, request.path.id, extraKey(request.path.extra),
]) : '';
const discoverMatchesRoute = (request, params, query) => {
    if (!request?.path) return false;
    if (!params.transportUrl && !params.type && !params.catalogId) return true;
    return catalogRequestKey(request) === catalogRequestKey({
        base: params.transportUrl,
        path: { type: params.type, id: params.catalogId, extra: Array.from(query.entries()) },
    });
};
// These are the LibraryWithFilters values accepted by the pinned core. Invalid
// links resolve to the core's default instead of rejecting an asynchronous Load.
const librarySorts = new Set(['lastwatched', 'name', 'namereverse', 'timeswatched', 'watched', 'notwatched']);
const normalizeLibrarySort = (value) => librarySorts.has(value) ? value : 'lastwatched';
const libraryMatchesRoute = (request, type, query) => Boolean(request)
    && (request.type ?? null) === (type ?? null)
    && request.sort === normalizeLibrarySort(query.get('sort'));
const withLibraryTitle = (path, title) => {
    const [pathname, raw = ''] = path.split('?');
    const params = new URLSearchParams(raw);
    if (title) params.set('title', title.slice(0, 100)); else params.delete('title');
    return pathname + (params.size ? '?' + params.toString() : '');
};
module.exports = { catalogRequestKey, discoverMatchesRoute, libraryMatchesRoute, normalizeLibrarySort, withLibraryTitle };
