// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Existing source adapters retain all access decisions.
const { startBrowseRequest, readBrowseJson } = require('../Books/booksBrowse');
const { startBooksSearchRequest } = require('../Books/booksSearch');
const { canonicalizeReaderRoute } = require('../Manga/frameBridge');

// eslint-disable-next-line no-control-regex -- Strip URL control characters before catalogue queries.
const readingQuery = (value) => String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
const mangaRoute = (route) => `#/manga?reader=${encodeURIComponent(canonicalizeReaderRoute(route) || '/discover')}`;
const booksRoute = (query) => `#/books?${new URLSearchParams({ q: readingQuery(query) })}`;
const mangaSearchRoute = (query) => mangaRoute(`/search?${new URLSearchParams({ source: 'mangaupdates', q: readingQuery(query) })}`);
const validMangaResults = (data) => data && data.source === 'mangaupdates' && data.page === 1 &&
    typeof data.hasNextPage === 'boolean' && (data.stale === undefined || typeof data.stale === 'boolean') &&
    Array.isArray(data.items) && data.items.length <= 25 && new Set(data.items.map((item) => item?.id)).size === data.items.length &&
    data.items.every((item) => /^mu-[1-9]\d{0,18}$/.test(item?.id || '') && typeof item.title === 'string' &&
        item.title.trim().length > 0 && item.title.length <= 200 && typeof item.kind === 'string' && item.kind.length <= 40);

const startReadingSearch = (type, query, options) => {
    if (type === 'books') return startBrowseRequest({ query: readingQuery(query) }, options);
    const request = startBooksSearchRequest(`/manga/api/search?${new URLSearchParams({ source: 'mangaupdates', q: readingQuery(query), page: '1' })}`,
        { ...options, readJson: readBrowseJson });
    return { ...request, promise: request.promise.then((data) => {
        if (data === null) return null;
        if (!validMangaResults(data)) throw new Error('catalog_invalid');
        return data;
    }) };
};

module.exports = { readingQuery, booksRoute, mangaRoute, mangaSearchRoute, validMangaResults, startReadingSearch };
