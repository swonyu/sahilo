// Streamio catalogue capabilities additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// The local launcher seeded Cinemeta 3.0.0 without any catalogue extras.
// These existing top-catalogue capabilities were verified against the official
// https://v3-cinemeta.strem.io/manifest.json (3.0.14) on 2026-11-17.
// Enrich only that known stub in a derived descriptor; never rewrite saved
// add-on objects, configured transports or an explicit capability declaration.
const OFFICIAL_CINEMETA = 'https://v3-cinemeta.strem.io/manifest.json';
const MOVIE_GENRES = Object.freeze([
    'Action', 'Adventure', 'Animation', 'Biography', 'Comedy', 'Crime', 'Documentary',
    'Drama', 'Family', 'Fantasy', 'History', 'Horror', 'Mystery', 'Romance', 'Sci-Fi',
    'Sport', 'Thriller', 'War', 'Western',
]);
const SERIES_GENRES = Object.freeze([...MOVIE_GENRES, 'Reality-TV', 'Talk-Show', 'Game-Show']);
const CAPABILITY_FIELDS = ['extra', 'extraSupported', 'extraRequired', 'genres'];

const withOfficialCatalogCapabilities = (addon) => {
    const manifest = addon?.manifest;
    if (addon?.transportUrl !== OFFICIAL_CINEMETA || manifest?.id !== 'com.linvo.cinemeta'
        || manifest.version !== '3.0.0' || !Array.isArray(manifest.catalogs)) return addon;
    let changed = false;
    const catalogs = manifest.catalogs.map((catalog) => {
        if (catalog?.id !== 'top' || !['movie', 'series'].includes(catalog.type)
            || CAPABILITY_FIELDS.some((field) => Object.prototype.hasOwnProperty.call(catalog, field))) return catalog;
        changed = true;
        return {
            ...catalog,
            extra: [
                { name: 'genre', options: [...(catalog.type === 'movie' ? MOVIE_GENRES : SERIES_GENRES)] },
                { name: 'search' },
                { name: 'skip' },
            ],
        };
    });
    return changed ? { ...addon, manifest: { ...manifest, catalogs } } : addon;
};

module.exports = { withOfficialCatalogCapabilities };
