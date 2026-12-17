const { matchRoutes } = require('react-router');
const { saveSourceQuality } = require('../MetaDetails/StreamsList/streamListState');

const RECOVERY_MESSAGE = 'This source could not play in this browser. The link may be unavailable, or the video or audio format may not be supported.';

const isManagedBrowserPlayback = ({ managed, shellActive, casting, external, playerType }) =>
    Boolean(managed) && !shellActive && !casting && !external && playerType === null;

const getPlaybackRecovery = (resolution) => ({
    message: RECOVERY_MESSAGE,
    lowerQuality: Number.isFinite(resolution) && resolution > 0
        ? [1080, 720, 480].find((value) => value < resolution) ?? null
        : 720,
});

const getSourceRecoveryPath = (player, videoId, route) => {
    const metadata = player.metaItem?.type === 'Ready' ? player.metaItem.content : null;
    const video = Array.isArray(metadata?.videos) ? metadata.videos.find((item) => item.id === videoId) : null;
    const supported = ['movie', 'series', 'anime'].includes(route?.type);
    const identity = { type: route?.type, id: route?.id, videoId };
    for (const link of [video?.deepLinks?.metaDetailsStreams, metadata?.deepLinks?.metaDetailsStreams]) {
        if (typeof link !== 'string') continue;
        const path = link.startsWith('#') ? link.slice(1) : link;
        // Keep generic core recovery local; source switching also binds the title and video.
        if (!/^\/(?:metadetails|detail)\//.test(path) || /[\\\r\n]/.test(path)) continue;
        if (!supported || getShowSourcesPath(path, identity)) return path;
    }

    // Single-video movie metadata may omit videos and their generated deep links.
    // Derive a chooser only from two requests belonging to this exact route.
    if (!supported || typeof route.id !== 'string' || !route.id || typeof videoId !== 'string' || !videoId) return null;
    const matches = (request, resource, id) => request?.path?.resource === resource
        && request.path.type === route.type && request.path.id === id;
    if (!matches(player.selected?.metaRequest, 'meta', route.id)
        || !matches(player.selected?.streamRequest, 'stream', videoId)) return null;
    try {
        const path = '/metadetails/' + [route.type, route.id, videoId].map(encodeURIComponent).join('/');
        return getShowSourcesPath(path, identity);
    } catch { return null; }
};

const getShowSourcesPath = (path, { type, id, videoId }) => {
    if (typeof path !== 'string' || !['series', 'movie', 'anime'].includes(type)
        || typeof id !== 'string' || !id || typeof videoId !== 'string' || !videoId) return null;
    const match = /^\/(?:metadetails|detail)\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)$/.exec(path);
    if (!match) return null;
    try {
        const [routeType, title, video] = match.slice(1).map(decodeURIComponent);
        const safe = (value) => value !== '.' && value !== '..' && !/[\\/]/.test(value)
            && Array.from(value).every((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127);
        // The router decodes segments again; a literal encoded slash must not change title identity.
        const params = matchRoutes([{ path: '/metadetails/:type/:id/:videoId' }, { path: '/detail/:type/:id/:videoId' }], path)?.[0]?.params;
        return [routeType, title, video].every(safe) && routeType === type && title === id && video === videoId
            && params?.type === type && params.id === id && params.videoId === videoId ? path : null;
    } catch { return null; }
};

const recoverToSources = (options, resolution) => {
    const { sourcePath, navigate, goBack, onLeave, navigationState } = options;
    saveSourceQuality(options, resolution);
    onLeave();
    if (sourcePath) navigate(sourcePath, { replace: true, ...(navigationState ? { state: navigationState } : {}) });
    else goBack();
};

// Settings may settle after a ready source. Start that request once, but do not
// restart an already loaded source when only server settings change afterward.
const createPlaybackLoadGate = () => {
    let previous = null;
    let started = false;
    return (identity, canStart) => {
        const reset = previous === null || identity.length !== previous.length
            || identity.some((value, index) => value !== previous[index]);
        if (reset) {
            previous = identity;
            started = false;
        }
        const load = !started && canStart;
        if (load) started = true;
        return { reset, load };
    };
};

module.exports = { isManagedBrowserPlayback, getPlaybackRecovery, getSourceRecoveryPath, getShowSourcesPath, recoverToSources, createPlaybackLoadGate };
