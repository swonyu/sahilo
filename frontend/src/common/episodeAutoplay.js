// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Source selection uses provider declarations and browser capability hints, never
// claims that flags prove subtitles or that a cached link is guaranteed to play.
const { getSourceFormat, getPlaybackQuality, comparePlaybackSources, normalizeAudioLabels } = require('../routes/Player/playbackPolicy');
const { getSourceChoices, getDeclaredSubtitleLanguages } = require('../routes/MetaDetails/StreamsList/streamListState');

const AUTO_SOURCE_WAIT_MS = 8000;
const AUTO_SOURCE_SETTLE_MS = 350;
const episodePlaybackState = ({ id, season, episode, upcoming, isEpg }) =>
    !isEpg && !upcoming && typeof id === 'string' && Number.isInteger(season) && Number.isInteger(episode)
        ? { streamioEpisodeAutoplay: { id } } : undefined;

const sourceLabels = (stream) => [stream?.name, stream?.description, stream?.behaviorHints?.filename]
    .filter((value) => typeof value === 'string').join(' ').slice(0, 16384);
const languageSignal = (stream, language) => {
    if (getDeclaredSubtitleLanguages(stream).includes(language)) return 0;
    // Torrentio emits the Saudi flag for its general Arabic-language tag.
    // It is a weaker preference only; strict subtitle filters remain untouched.
    if (language === 'ar' && /🇸🇦|(?:^|[^a-z])arabic(?:$|[^a-z])|العربية|عربي/i.test(sourceLabels(stream))) return 1;
    return getDeclaredSubtitleLanguages(stream).length ? 3 : 2;
};

const getBrowserPlaybackCapabilities = (video) => {
    const supports = (type) => {
        try { return ['probably', 'maybe'].includes(video?.canPlayType(type)); } catch { return false; }
    };
    return {
        h264: supports('video/mp4; codecs="avc1.640028"'),
        hevc: supports('video/mp4; codecs="hvc1.1.6.L120.B0"'),
        av1: supports('video/mp4; codecs="av01.0.08M.08"'),
        aac: supports('audio/mp4; codecs="mp4a.40.2"'),
        ac3: supports('audio/mp4; codecs="ac-3"'),
        eac3: supports('audio/mp4; codecs="ec-3"'),
    };
};
const isAutomaticSourceCompatible = (stream, capabilities) => {
    const format = getSourceFormat(stream), quality = getPlaybackQuality(stream), labels = normalizeAudioLabels(sourceLabels(stream));
    if (quality.level === 'above4k' || quality.dolbyVision || quality.hdr) return false;
    if (format.video === 'HEVC / H.265' && !capabilities.hevc || format.video === 'AV1' && !capabilities.av1
        || format.video === 'H.264' && !capabilities.h264) return false;
    if (/\b(?:dts|true[ ._-]?hd|atmos)\b/i.test(labels)) return false;
    const eac3 = /\b(?:ddp|dd\+|e[ ._-]?ac[ ._-]?3)/i.test(labels);
    if (eac3 && !capabilities.eac3) return false;
    if (!eac3 && /\b(?:ac[ ._-]?3|dd[ ._-]?[25][ .]1)/i.test(labels) && !capabilities.ac3) return false;
    if (/\baac/i.test(labels) && !capabilities.aac) return false;
    return true;
};
const isReadyAutomaticSource = (stream, pageOrigin = typeof window === 'object' ? window.location?.origin : '') => {
    // Raw torrents, external-app links and download/queue placeholders stay manual.
    if (!stream || stream.externalUrl || stream.ytId || typeof stream.url !== 'string') return false;
    let url;
    try { url = new URL(stream.url); } catch { return false; }
    // Local development can play its own loopback fixtures. A public app cannot
    // use this exception to auto-request local-network devices or plain HTTP.
    let local = false;
    try {
        const page = new URL(pageOrigin);
        local = page.protocol === 'http:' && url.protocol === 'http:' && page.hostname === url.hostname
            && ['127.0.0.1', '[::1]'].includes(page.hostname);
    } catch { /* No page origin outside a browser. */ }
    if (url.protocol !== 'https:' && !local || url.username || url.password) return false;
    const label = typeof stream.name === 'string' ? stream.name : '';
    if (/\b(?:uncached|downloading|download|queued|error|failed)\b/i.test(label)) return false;
    const cached = /\[(?:TB|RD|AD|PM|DL)\+\]/i.test(label);
    if (/\[(?:TB|RD|AD|PM|DL)(?:\+|\s*[^\]]*)?\]/i.test(label) && !cached) return false;
    // Torrentio can return a direct URL on a different host. Require the same
    // cache marker before automatic selection, leaving manual selection intact.
    const torrentio = url.hostname === 'torrentio.strem.fun' || /\btorrentio\b/i.test(label)
        || (typeof stream.addonName === 'string' && /\btorrentio\b/i.test(stream.addonName));
    if (torrentio && !cached) return false;
    const path = stream.deepLinks?.player?.replace(/^#/, '');
    return typeof path === 'string' && path.startsWith('/player/') && !/[\\\r\n]/.test(path);
};
const selectAutomaticSource = (streams, filters, capabilities) => {
    const allowed = getSourceChoices(streams, filters.maxQuality, true, filters, true).all
        .filter((stream) => isReadyAutomaticSource(stream) && isAutomaticSourceCompatible(stream, capabilities));
    const language = filters.subtitleLanguage || 'ar';
    return allowed.sort((a, b) => languageSignal(a, language) - languageSignal(b, language)
        || (getSourceFormat(b).resolution || 0) - (getSourceFormat(a).resolution || 0)
        || comparePlaybackSources(a, b, true))[0] || null;
};

// Timer ownership survives provider updates. Cancellation is terminal for one
// click, and a late callback cannot start an older episode/account after leaving.
const createEpisodeAutoplay = ({ now = Date.now, schedule = setTimeout, clear = clearTimeout, onSelect, onStatus }) => {
    const started = now();
    let timer = null, ended = false, latest = null;
    const stop = () => { ended = true; clear(timer); };
    const decide = () => {
        if (ended || !latest) return;
        const { streams, filters, capabilities, loading, initialized } = latest;
        if ((!initialized || loading) && now() - started < AUTO_SOURCE_WAIT_MS) return;
        const candidate = selectAutomaticSource(streams, filters, capabilities);
        stop();
        if (candidate) { onStatus('starting'); onSelect(candidate); }
        else onStatus('manual');
    };
    return {
        update(value) {
            if (ended) return;
            latest = value;
            clear(timer);
            onStatus('searching');
            const remaining = Math.max(0, AUTO_SOURCE_WAIT_MS - (now() - started));
            timer = schedule(decide, value.loading || !value.initialized ? remaining : Math.min(AUTO_SOURCE_SETTLE_MS, remaining));
        },
        cancel() { if (!ended) { stop(); onStatus('manual'); } },
        dispose: stop,
    };
};
const automaticPlaybackApproval = (state, pathname, videoId, preferenceKey, quality) =>
    Boolean(preferenceKey && state?.streamioAutomaticSource && state.streamioAutomaticSource.path === pathname
        && state.streamioAutomaticSource.id === videoId && state.streamioAutomaticSource.account === preferenceKey
        && [480, 720, 1080, 2160].includes(state.streamioAutomaticSource.maxQuality)
        && quality?.resolution <= state.streamioAutomaticSource.maxQuality);

module.exports = { AUTO_SOURCE_WAIT_MS, AUTO_SOURCE_SETTLE_MS, episodePlaybackState, languageSignal,
    getBrowserPlaybackCapabilities, isReadyAutomaticSource, isAutomaticSourceCompatible, selectAutomaticSource,
    createEpisodeAutoplay, automaticPlaybackApproval };
