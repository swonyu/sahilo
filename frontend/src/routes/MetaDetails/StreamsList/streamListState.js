const langs = require('langs');
const { getSourceFormat, getPlaybackQuality, comparePlaybackSources, QUALITY_CHOICES } = require('../../Player/playbackPolicy');
const { normalizeSubtitleLanguage: normalizePlayerSubtitleLanguage } = require('../../Player/subtitleLanguage');

const SOURCE_QUALITIES = QUALITY_CHOICES.map(([resolution]) => resolution);
const SOURCE_QUALITY_HINT_KEY = 'streamio-available-qualities';
const SESSION_QUALITY_KEY = 'streamio-quality-max';

const isDirectSource = (stream) => typeof stream.infoHash !== 'string'
    || Boolean(stream.url || stream.externalUrl || stream.ytId);
// Current core uses an adjacently tagged ResourceError; older builds used a string.
const isProviderError = (provider) => provider.content.type === 'Err'
    && provider.content.content !== 'EmptyContent' && provider.content.content?.type !== 'EmptyContent';

const getStreamListState = ({ providers, streams, playableStreams, visibleCount }) => {
    if (visibleCount) return { type: 'ready' };
    if (providers.some((provider) => provider.content.type === 'Loading')) return { type: 'loading' };
    if (!providers.length) return {
        type: 'no-provider', message: 'Your add-ons are configured, but none offers sources for this title. Retry or choose another title.',
    };
    if (providers.every(isProviderError)) return {
        type: 'error', message: 'Your configured providers could not load sources. Retry in a moment.',
    };
    if (playableStreams.length) return {
        type: 'quality', message: 'No sources fit the selected maximum quality. Choose a higher limit.',
    };
    if (streams.length) return {
        type: 'torrent', message: 'Only torrent sources were returned. This website needs a direct video source. Try another provider or title.',
    };
    return {
        type: 'empty', message: providers.some(isProviderError)
            ? 'No sources were returned, and some providers could not load sources. Retry or choose another title.'
            : 'Your configured providers returned no sources for this title. Retry or choose another title.',
    };
};

// Be conservative: identical playback identity AND metadata only. Different audio,
// HDR, headers or language variants must remain available under More sources.
const stableValue = (value) => {
    if (Array.isArray(value)) return value.map(stableValue);
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort()
        .filter((key) => typeof value[key] !== 'function').map((key) => [key, stableValue(value[key])]));
    return value;
};
const sourceIdentity = (stream) => {
    if (!stream.url && !stream.infoHash && !stream.ytId && !stream.externalUrl) return null;
    const { onClick: _onClick, addonName: _addonName, deepLinks: _deepLinks, ...source } = stream;
    return JSON.stringify(stableValue(source));
};
const getSourceChoices = (streams, maxQuality, compact = true, preferences = {}, preferBrowserFormats = compact) => {
    const filters = normalizeSourceFilters({ ...preferences, maxQuality });
    const seen = new Set();
    const all = streams.filter((stream) => {
        const resolution = getSourceFormat(stream).resolution;
        if (resolution && resolution > filters.maxQuality) return false;
        if (compact && !matchesSourceFilters(stream, filters)) return false;
        if (!compact) return true;
        const identity = sourceIdentity(stream);
        if (!identity) return true;
        if (seen.has(identity)) return false;
        seen.add(identity);
        return true;
    }).sort((a, b) => {
        if (!compact) return comparePlaybackSources(a, b, false);
        const left = getSourceFormat(a).resolution || 0;
        const right = getSourceFormat(b).resolution || 0;
        return right - left || subtitleRank(a, filters.subtitleLanguage) - subtitleRank(b, filters.subtitleLanguage)
            || audioRank(a, filters.audioPreference) - audioRank(b, filters.audioPreference)
            || comparePlaybackSources(a, b, preferBrowserFormats);
    });
    const qualities = new Set();
    const best = compact ? all.filter((stream) => {
        const resolution = getSourceFormat(stream).resolution || 0;
        if (qualities.has(resolution)) return false;
        qualities.add(resolution);
        return true;
    }) : all;
    return { all, best, hiddenCount: all.length - best.length };
};
const getSourceViewKey = (videoId, addon, quality) => JSON.stringify([videoId, addon, quality]);
const getVisibleSources = (choices, expandedKey, viewKey) => expandedKey === viewKey ? choices.all : choices.best;

const DEFAULT_SOURCE_FILTERS = Object.freeze({ version: 1, maxQuality: 2160, minQuality: 0,
    exactQuality: false, includeUnknownQuality: true, subtitleLanguage: '',
    requireSubtitles: false, includeUnknownSubtitles: true, audioPreference: '', autoPlayEpisodes: true });
const normalizeSubtitleLanguage = (value) => {
    if (typeof value !== 'string' || value.length > 64) return null;
    if (normalizePlayerSubtitleLanguage(value) === 'ara') return 'ar';
    const code = value.trim().toLowerCase().replace('_', '-');
    const base = code.split('-')[0];
    const language = langs.where('1', base) || langs.where('2', base) || langs.where('2B', base)
        || langs.where('3', base) || langs.all().find((item) => item.name.toLowerCase() === code);
    return language ? language['1'] || language['3'] : null;
};
// These are provider declarations, not proof of fetched or embedded tracks.
const getDeclaredSubtitleLanguages = (stream) => [...new Set((Array.isArray(stream?.subtitles) ? stream.subtitles : [])
    .map((subtitle) => normalizeSubtitleLanguage(subtitle?.lang)).filter(Boolean))];
const normalizeSourceFilters = (value) => {
    const input = value && typeof value === 'object' ? value : {};
    const maxQuality = SOURCE_QUALITIES.includes(input.maxQuality) ? input.maxQuality : DEFAULT_SOURCE_FILTERS.maxQuality;
    const subtitleLanguage = normalizeSubtitleLanguage(input.subtitleLanguage) || '';
    return { ...DEFAULT_SOURCE_FILTERS, maxQuality, autoPlayEpisodes: input.autoPlayEpisodes !== false,
        minQuality: SOURCE_QUALITIES.includes(input.minQuality) ? Math.min(input.minQuality, maxQuality) : 0,
        exactQuality: input.exactQuality === true,
        includeUnknownQuality: input.includeUnknownQuality !== false,
        subtitleLanguage,
        requireSubtitles: input.requireSubtitles === true && Boolean(subtitleLanguage),
        includeUnknownSubtitles: input.includeUnknownSubtitles !== false,
        audioPreference: ['stereo', 'surround'].includes(input.audioPreference) ? input.audioPreference : '' };
};
const matchesSourceFilters = (stream, filters) => {
    const resolution = getSourceFormat(stream).resolution;
    if (!resolution && !filters.includeUnknownQuality) return false;
    if (resolution && (resolution < filters.minQuality || filters.exactQuality && resolution !== filters.maxQuality)) return false;
    return matchesSubtitleFilters(stream, filters);
};
const matchesSubtitleFilters = (stream, filters) => {
    if (!filters.requireSubtitles) return true;
    const languages = getDeclaredSubtitleLanguages(stream);
    return languages.includes(filters.subtitleLanguage) || (languages.length === 0 && filters.includeUnknownSubtitles);
};
// A guide button opens a new cap. Its own quality will fit the cap even if the current cap is lower.
const getAvailableSourceQualities = (streams, filters) => {
    const resolutions = new Set(streams.filter((stream) => matchesSubtitleFilters(stream, filters))
        .map((stream) => getSourceFormat(stream).resolution));
    return SOURCE_QUALITIES.filter((resolution) => resolutions.has(resolution));
};
// Counts describe returned provider labels, not decoded media or verified availability.
const getListed4KSources = (streams, preferences = {}) => getSourceChoices(streams, 2160, true,
    { ...preferences, minQuality: 0, exactQuality: true, includeUnknownQuality: false }, false).all;
const get4KOnlyFilters = (preferences) => normalizeSourceFilters({ ...preferences,
    maxQuality: 2160, minQuality: 0, exactQuality: true, includeUnknownQuality: false });
const getSourceDelivery = (stream) => {
    const name = typeof stream?.name === 'string' ? stream.name : '';
    if (/\b(?:uncached|downloading|download|queued)\b/i.test(name)) return 'deliveryQueued';
    if (stream?.externalUrl || stream?.ytId) return 'deliveryExternal';
    if (typeof stream?.infoHash === 'string' && !stream.url) return 'deliveryTorrent';
    if (/\[(?:TB|RD|AD|PM|DL)\+\]/i.test(name)) return 'deliveryCacheReported';
    return typeof stream?.url === 'string' ? 'deliveryDirect' : 'deliveryUnknown';
};
const subtitleRank = (stream, language) => {
    if (!language) return 0;
    const languages = getDeclaredSubtitleLanguages(stream);
    return languages.includes(language) ? 0 : languages.length ? 2 : 1;
};
// Audio format is a source-label hint, never a claim about selectable tracks.
const audioRank = (stream, preference) => {
    if (!preference) return 0;
    const audio = getSourceFormat(stream).audio;
    if (preference === 'stereo' && audio === 'Stereo') return 0;
    if (preference === 'surround' && ['5.1 surround', '7.1 surround', 'Dolby Atmos'].includes(audio)) return 0;
    return ['Stereo', '5.1 surround', '7.1 surround', 'Dolby Atmos'].includes(audio) ? 2 : 1;
};
const getSourceMetadata = (stream) => {
    const format = getSourceFormat(stream);
    const quality = getPlaybackQuality(stream);
    return { ...format, subtitles: getDeclaredSubtitleLanguages(stream),
        range: quality.dolbyVision ? 'Dolby Vision' : quality.hdr ? 'HDR' : null };
};
const getSourcePreferenceKey = (accountId) => typeof accountId === 'string' && accountId.length && accountId.length <= 256
    ? `streamio-source-filters:v1:${encodeURIComponent(accountId)}` : null;
const readSourceFilters = (storage, key) => {
    if (!key) return { ...DEFAULT_SOURCE_FILTERS };
    try {
        const raw = storage.getItem(key);
        if (!raw || raw.length > 4096) return { ...DEFAULT_SOURCE_FILTERS };
        const value = JSON.parse(raw);
        return value?.version === 1 ? normalizeSourceFilters(value) : { ...DEFAULT_SOURCE_FILTERS };
    } catch { return { ...DEFAULT_SOURCE_FILTERS }; }
};
const saveSourceFilters = (storage, key, value) => {
    if (!key) return;
    try { storage.setItem(key, JSON.stringify(normalizeSourceFilters(value))); } catch { /* In-memory preferences still work. */ }
};

const saveSourceQuality = ({ localStorage, storage, managed, preferenceKey, notifyQuality }, resolution) => {
    if (!SOURCE_QUALITIES.includes(resolution)) return;
    if (managed) {
        saveSourceFilters(localStorage, preferenceKey, { ...readSourceFilters(localStorage, preferenceKey), maxQuality: resolution });
        notifyQuality({ resolution, preferenceKey });
    } else {
        try { storage.setItem(SESSION_QUALITY_KEY, String(resolution)); } catch { /* The active list also receives the choice. */ }
        notifyQuality(resolution);
    }
};

const saveSourceQualityHint = (storage, preferenceKey, id, qualities) => {
    if (typeof id !== 'string' || !id) return;
    try { storage.setItem(SOURCE_QUALITY_HINT_KEY, JSON.stringify({ id, preferenceKey, qualities })); } catch { /* Optional hint only. */ }
};

const readSourceQualityHint = (storage, preferenceKey, id) => {
    if (typeof id !== 'string' || !id) return [];
    try {
        const raw = storage.getItem(SOURCE_QUALITY_HINT_KEY);
        if (!raw || raw.length > 4096) return [];
        const saved = JSON.parse(raw);
        if (saved?.id !== id || saved.preferenceKey !== preferenceKey || !Array.isArray(saved.qualities)) return [];
        return SOURCE_QUALITIES.filter((resolution) => saved.qualities.includes(resolution));
    } catch { return []; }
};

module.exports = { getSourceMetadata, DEFAULT_SOURCE_FILTERS, normalizeSubtitleLanguage, getDeclaredSubtitleLanguages, normalizeSourceFilters,
    getSourcePreferenceKey, readSourceFilters, saveSourceFilters, isDirectSource, getStreamListState, getSourceChoices, getSourceViewKey, getVisibleSources,
    getAvailableSourceQualities, getListed4KSources, get4KOnlyFilters, getSourceDelivery, saveSourceQuality, saveSourceQualityHint, readSourceQualityHint, SESSION_QUALITY_KEY };
