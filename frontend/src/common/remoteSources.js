// Streamio Local setup additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// The authenticated loopback gateway decides whether provider requests are enabled.
// The gateway also enforces the same boundary on its transports and with CSP.
let allowRemote = false;

const isStandaloneConfig = (config, origin) => {
    if (config?.localStandalone !== true || config.sharedAddons !== false || config.directPlayback !== true ||
        config.streamingServerUrl !== null || config.privateAddonTransport !== undefined ||
        !Array.isArray(config.addonDescriptors) || config.addonDescriptors.length !== 0 ||
        !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(origin)) return false;
    try { return Number(new URL(origin).port) >= 1024; }
    catch { return false; }
};

const remoteSourcesAllowed = () => allowRemote;
const configureRemoteSources = (config, origin) => {
    allowRemote = isStandaloneConfig(config, origin) && config.remoteSourcesEnabled === true
        && (typeof window === 'undefined' || window.location.origin === origin);
    if (!allowRemote || typeof document === 'undefined') return;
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

module.exports = { isStandaloneConfig, remoteSourcesAllowed, configureRemoteSources };
