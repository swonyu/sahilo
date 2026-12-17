// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// A configured URL can contain credentials in ANY segment, including opaque
// paths and hostnames. Heuristics or manifest-provided `official` flags cannot
// establish that it is public. Add exact reviewed, unconfigured URLs here only.
// These unconfigured public endpoints were checked on 3 December 2026.
// Sharing a manifest does not establish playback or install it for another user.
const publicUrls = new Set([
    'https://v3-cinemeta.strem.io/manifest.json',
    'https://opensubtitles-v3.strem.io/manifest.json',
    'https://watchhub.strem.io/manifest.json',
    'https://anime-kitsu.strem.fun/manifest.json',
    'https://v3-channels.strem.io/manifest.json',
]);

function getPublicAddonShareUrl(transportUrl) {
    // Return only the reviewed constant; never construct a partly redacted,
    // potentially broken install link from a user's configured transport URL.
    return typeof transportUrl === 'string' && publicUrls.has(transportUrl) ? transportUrl : null;
}

module.exports = { getPublicAddonShareUrl };
