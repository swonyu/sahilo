// Presentation only: never use this output as a provider ID, URL or playback value.
const sourceLabel = (value, fallback = '') => {
    if (typeof value !== 'string') return fallback;
    const label = value
        .replace(/\bTorrentio(?:[ \t]+TB)?\b/gi, 'Playback')
        .replace(/\bTorBox\b/gi, 'Cloud library')
        .replace(/\bTorrents\b/gi, 'Sources')
        .replace(/\bTorrent\b/gi, 'Source')
        .replace(/\[TB\+?\]/gi, '')
        .trim();
    return label || fallback;
};
module.exports = { sourceLabel };
