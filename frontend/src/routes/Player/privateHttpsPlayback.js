// Streamio private HTTPS playback additions, 2026. GPL-2.0; see frontend/LICENSE.md.

// Scope browser-only adaptation to the selected authenticated HTTPS site.
// This is a per-load policy; it never changes saved server or provider settings.
const getPrivateHttpsPlaybackSettings = ({ pageOrigin, streamingServerURL, stream, casting }) => {
    if (casting || typeof pageOrigin !== 'string' || typeof streamingServerURL !== 'string') return undefined;
    try {
        const page = new URL(pageOrigin);
        if (page.protocol !== 'https:' || page.origin !== pageOrigin || page.username || page.password
            || streamingServerURL !== pageOrigin + '/server/') return undefined;
    } catch {
        return undefined;
    }

    const settings = { proxyInsecureSubtitles: true };
    try {
        if (typeof stream?.url === 'string' && new URL(stream.url).protocol === 'http:') {
            settings.proxyStreamsEnabled = true;
        }
    } catch { /* Existing stream validation owns unsupported URL formats. */ }
    return settings;
};

module.exports = { getPrivateHttpsPlaybackSettings };
