// Streamio Local setup additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// The authenticated loopback gateway decides whether provider requests are enabled.
// Cinema opts the browser into a fixed catalog, independently of gateway transports.
const cinemaDescriptors = JSON.stringify(require('./cinema.json'));
const cinemaFields = new Set(['localStandalone', 'sharedAddons', 'directPlayback', 'streamingServerUrl',
    'remoteSourcesEnabled', 'catalogPreset', 'addonDescriptors', 'addonDefaultsRevision', 'addonProfileKey']);
let mode = 'offline';

const isStandaloneConfig = (config, origin) => {
    if (config?.localStandalone !== true || config.sharedAddons !== false || config.directPlayback !== true ||
        config.streamingServerUrl !== null || config.privateAddonTransport !== undefined ||
        !Array.isArray(config.addonDescriptors) || typeof origin !== 'string' ||
        !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(origin)) return false;
    try {
        if (Number(new URL(origin).port) < 1024) return false;
        if (config.catalogPreset === undefined) return config.addonDescriptors.length === 0;
        // Both sides read the same JSON. Reject changed endpoints, extra fields,
        // reordered sources and mismatched builds before installing anything.
        return config.catalogPreset === 'cinema' && config.remoteSourcesEnabled === true
            && (typeof window === 'undefined' || window.location.origin === origin)
            && Object.keys(config).every((key) => cinemaFields.has(key))
            && config.addonDescriptors.length > 0 && JSON.stringify(config.addonDescriptors) === cinemaDescriptors;
    } catch { return false; }
};

const cinemaActive = () => mode === 'cinema';
const remoteSourcesAllowed = (section = 'video') => mode === 'all' || (cinemaActive() && section === 'video');
const configureRemoteSources = (config, origin) => {
    const allowRemote = isStandaloneConfig(config, origin) && config.remoteSourcesEnabled === true
        && (typeof window === 'undefined' || window.location.origin === origin);
    mode = !allowRemote ? 'offline' : config.catalogPreset === 'cinema' ? 'cinema' : 'all';
    if (mode !== 'all' || typeof document === 'undefined') return;
    for (const [id, src] of [
        ['cast-sender-sdk', 'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1'],
        ['apple-sign-in-sdk', 'https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js'],
    ]) {
        if (document.getElementById(id)) continue;
        const script = document.createElement('script');
        script.id = id;
        script.src = src;
        script.async = true;
        script.referrerPolicy = 'no-referrer';
        document.head.appendChild(script);
    }
};

module.exports = { isStandaloneConfig, remoteSourcesAllowed, configureRemoteSources, cinemaActive };
