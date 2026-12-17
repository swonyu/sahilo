// Streamio Local cinema profile additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const cinema = new Map(require('../common/cinema.json').map(({ transportUrl, manifest }) => [transportUrl, manifest]));

// The pinned 0.67.1 core supplies these six manifests. It can retain its own
// name, version and logo even when a preset uses the same transport.
const defaults = new Map([
    ['https://v3-cinemeta.strem.io/manifest.json', ['com.linvo.cinemeta', '3.0.14', 'Cinemeta']],
    ['https://v3-channels.strem.io/manifest.json', ['com.linvo.stremiochannels', '1.30.7', 'YouTube']],
    ['https://watchhub.strem.io/manifest.json', ['org.stremio.watchhub', '1.15.0', 'WatchHub',
        'https://www.strem.io/images/watchhub-logo.png']],
    ['https://caching.stremio.net/publicdomainmovies.now.sh/manifest.json', ['org.stremio.pubdomainmovies', '1.0.0',
        'Public Domain Movies', 'https://johnserv531.github.io/gh-images/1586344884.jpg']],
    ['https://opensubtitles-v3.strem.io/manifest.json', ['org.stremio.opensubtitlesv3', '1.0.0', 'OpenSubtitles v3',
        'http://www.strem.io/images/addons/opensubtitles-logo.png']],
    ['http://127.0.0.1:11470/local-addon/manifest.json', ['org.stremio.local', '1.10.0', 'Local Files (without catalog support)']],
].map(([url, [id, version, name, logo]]) => [url, { id, version, name, logo }]));

class CinemaSetupError extends Error {
    constructor(message = 'Cinema setup is unavailable. Retry to reload this gateway.') {
        super(message);
    }
}

class CinemaProfileError extends CinemaSetupError {
    constructor() {
        super('Cinema cannot use this saved profile. Open Cinema in a new browser profile or use a different gateway port.');
    }
}

const stringList = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');
// Validate the fields used by the core's chosen extra representation before any
// profile dispatch. Invalid modern entries can otherwise silently become legacy
// empty capabilities in the core and cause repeated reinstalls.
const validCatalogExtra = (catalog) => {
    if (catalog.extra !== undefined && catalog.extra !== null) {
        return Array.isArray(catalog.extra) && catalog.extra.every((extra) =>
            extra && typeof extra === 'object' && !Array.isArray(extra) && typeof extra.name === 'string'
            && (extra.isRequired === undefined || typeof extra.isRequired === 'boolean')
            && (extra.options === undefined || extra.options === null || stringList(extra.options))
            && (extra.optionsLimit === undefined || (Number.isInteger(extra.optionsLimit)
                && extra.optionsLimit >= 0 && extra.optionsLimit <= 0xffffffff)));
    }
    return (catalog.extraRequired === undefined || stringList(catalog.extraRequired))
        && (catalog.extraSupported === undefined || stringList(catalog.extraSupported));
};
const validManifest = (manifest) => Boolean(manifest && typeof manifest.id === 'string' && manifest.id
    && typeof manifest.version === 'string' && manifest.version && stringList(manifest.types)
    && (manifest.catalogs === undefined || (Array.isArray(manifest.catalogs) && manifest.catalogs.every((catalog) =>
        catalog && typeof catalog.id === 'string' && typeof catalog.type === 'string' && validCatalogExtra(catalog))))
    && (manifest.idPrefixes === undefined || manifest.idPrefixes === null || stringList(manifest.idPrefixes))
    && (manifest.resources === undefined || (Array.isArray(manifest.resources) && manifest.resources.every((resource) =>
        typeof resource === 'string' || (resource && typeof resource.name === 'string'
            && (resource.types === undefined || resource.types === null || stringList(resource.types))
            && (resource.idPrefixes === undefined || resource.idPrefixes === null || stringList(resource.idPrefixes)))))));

const reviewedAddon = (addon) => {
    if (!validManifest(addon?.manifest)) return false;
    const { transportUrl, manifest: { logo, background, ...manifest }, ...extras } = addon;
    if ((background !== null && background !== undefined) ||
        /\/\/|\b(?:data|file|javascript|https?|wss?):/i.test(JSON.stringify([manifest, extras]))) return false;
    return [cinema.get(transportUrl), defaults.get(transportUrl)].some((known) => known
        && known.id === manifest.id && known.version === manifest.version && known.name === manifest.name
        && (known.logo ?? null) === (logo ?? null));
};

const checkCinemaProfile = (profile, origin, live = false) => {
    const server = profile?.settings?.streamingServerUrl;
    const catalogs = profile?.settings?.boardSpotlight?.catalogs ?? [];
    if (profile?.auth !== null || !Array.isArray(profile.addons) || !profile.addons.every(reviewedAddon)
        || !Array.isArray(catalogs) || catalogs.some((item) => !cinema.has(item?.base) && !defaults.has(item?.base))
        || (server !== origin + '/server/' && !(live && server === 'http://127.0.0.1:11470/'))) {
        throw new CinemaProfileError();
    }
};

// Fail without putting a stored value or a JSON parser excerpt in the UI or logs.
const readCinemaProfile = (storage, origin) => {
    try {
        const raw = storage.getItem('profile');
        if (raw !== null) checkCinemaProfile(JSON.parse(raw), origin);
        const history = storage.getItem('streaming_server_urls');
        if (history !== null) {
            const { items, uid } = JSON.parse(history);
            if (uid !== null || !items || typeof items !== 'object' || Array.isArray(items)
                || Object.keys(items).some((url) => url !== origin + '/server/' && url !== 'http://127.0.0.1:11470/')) {
                throw new CinemaProfileError();
            }
        }
        return raw;
    } catch { throw new CinemaProfileError(); }
};

module.exports = { CinemaSetupError, CinemaProfileError, checkCinemaProfile, readCinemaProfile, validManifest,
    isCoreDefault: (url) => defaults.has(url) };
