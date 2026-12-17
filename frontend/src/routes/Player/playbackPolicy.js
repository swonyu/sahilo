// Release names often join audio codecs and channel counts, for example DDP5.1.
const normalizeAudioLabels = (labels) => labels.replace(/\b(aac(?:lc)?|ddp|dd\+|e[ ._-]?ac[ ._-]?3|ac[ ._-]?3|dts(?:[ ._-]?hd)?|true[ ._-]?hd)(?=[257][ .][01](?=$|[^a-z0-9]))/gi, '$1 ');
const getSourceLabels = (streams) => streams.flatMap((stream) => [stream?.name, stream?.description, stream?.behaviorHints?.filename])
    .filter((value) => typeof value === 'string').join(' ');
const labelMatches = (labels, pattern) => new RegExp(`(?:^|[^a-z0-9])(?:${pattern})(?=$|[^a-z0-9])`, 'i').test(labels);

// Stream labels describe the offered source, not the device's decoded output.
const getPlaybackQuality = (...streams) => {
    const sourceLabels = getSourceLabels(streams);
    const labels = [sourceLabels, ...streams.map((stream) => stream?.behaviorHints?.bingeGroup)]
        .filter((value) => typeof value === 'string').join(' ');
    const boundary = (pattern) => labelMatches(labels, pattern);
    const explicitResolution = [8640, 4320, 2880, 2160, 1440, 1080, 720, 576, 480, 360]
        .find((value) => labelMatches(sourceLabels, `${value}[pi]`));
    const above4K = boundary('(?:[5-9]|[1-9][0-9]+)k|(?:2880|4320|8640)[pi]|(?:7680|8192)\\s*[x×]\\s*4320');
    const resolution = explicitResolution > 2160 ? explicitResolution : above4K ? 4320 : explicitResolution ||
        (boundary('4k|2160[pi]|uhd|ultra[ ._-]?hd|(?:3840|4096)\\s*[x×]\\s*2160') ? 2160 :
            labelMatches(sourceLabels, 'full[ ._-]?hd|fhd') ? 1080 : labelMatches(sourceLabels, 'sd') ? 480 : null);
    const size = labels.match(/(?:^|[^a-z0-9])(\d+(?:\.\d+)?\s*(?:GB|GiB|TB|TiB|MB|MiB))(?=$|[^a-z0-9])/i);
    return {
        level: resolution > 2160 ? 'above4k' : resolution === 2160 ? '4k' : 'standard',
        resolution,
        hevc: boundary('hevc|[xh][ ._-]?265'),
        dolbyVision: boundary('dv|dovi|dolby[ ._-]?vision'),
        hdr: boundary('hdr(?:10)?[+]?|hdr10plus'),
        size: size ? size[1] : null,
    };
};

const canLoadStream = (quality, selection, approvedSelection) => {
    return quality.level !== 'above4k'
        && (quality.level !== '4k' || selection === approvedSelection);
};

const getStreamPathKind = (stream, addonUrl) => {
    try {
        const url = new URL(stream?.url);
        if (url.protocol === 'https:' && url.hostname === 'torrentio.strem.fun'
            && url.pathname.startsWith('/resolve/torbox/')) return 'torbox';
        const addon = addonUrl ? new URL(addonUrl) : null;
        if (addon?.protocol === 'https:' && addon.hostname === 'torrentio.strem.fun'
            && decodeURIComponent(addon.pathname).split('|').some((part) => /^\/?torbox=/.test(part))) return 'torbox';
        return url.protocol === 'https:' ? 'https' : 'other';
    } catch {
        return 'other';
    }
};

const getSourceFormat = (...streams) => {
    const quality = getPlaybackQuality(...streams);
    const { resolution } = quality;
    const labels = getSourceLabels(streams);
    const matches = (pattern) => labelMatches(labels, pattern);
    const audioLabels = normalizeAudioLabels(labels);
    const matchesAudio = (pattern) => labelMatches(audioLabels, pattern);
    // Preserve explicit scan metadata; conflicting or absent declarations stay unknown.
    const progressive = Boolean(resolution && matches(`${resolution}p`));
    const interlaced = Boolean(resolution && matches(`${resolution}i`));
    const scanType = progressive === interlaced ? null : interlaced ? 'i' : 'p';
    return { resolution, scanType,
        video: quality.hevc ? 'HEVC / H.265' : matches('avc|[xh][ ._-]?264') ? 'H.264' : matches('av1') ? 'AV1' : null,
        audio: matchesAudio('atmos') ? 'Dolby Atmos' : matchesAudio('7[ .]1') ? '7.1 surround' : matchesAudio('5[ .]1') ? '5.1 surround'
            : matchesAudio('aac2|2[ .]0|stereo') ? 'Stereo' : matchesAudio('aac|aaclc') ? 'AAC' : null };
};
// Numeric resolution still owns filtering/ranking. Presentation must not invent scan type.
const getSourceResolutionLabel = (format, compact4K = true) => {
    if (!Number.isFinite(format?.resolution) || format.resolution <= 0) return null;
    const scanType = ['i', 'p'].includes(format.scanType) ? format.scanType : '';
    if (compact4K && format.resolution === 2160 && scanType !== 'i') return '4K';
    return `${format.resolution}${scanType}`;
};
const QUALITY_CHOICES = [[480, 'SD'], [720, 'HD'], [1080, 'Full HD'], [2160, '4K']];

// Rank label hints, not measured device support. Keep every allowed source available.
const comparePlaybackSources = (a, b, preferBrowserFormats = false) => {
    const left = getSourceFormat(a);
    const right = getSourceFormat(b);
    const unknown = preferBrowserFormats ? Infinity : 0;
    const leftResolution = left.resolution || unknown;
    const rightResolution = right.resolution || unknown;
    if (leftResolution !== rightResolution) return leftResolution < rightResolution ? -1 : 1;
    if (!preferBrowserFormats) return 0;
    const preference = (stream, format) => {
        const quality = getPlaybackQuality(stream);
        const labels = [stream?.name, stream?.description, stream?.behaviorHints?.filename]
            .filter((value) => typeof value === 'string').join(' ');
        const video = quality.dolbyVision ? 3 : quality.hevc ? 2 : format.video === 'H.264' ? 0 : 1;
        const audioLabels = normalizeAudioLabels(labels);
        const audio = /(?:^|[^a-z0-9])(?:dts(?:[ ._-]?hd)?|true[ ._-]?hd|e[ ._-]?ac[ ._-]?3|ac[ ._-]?3|ddp|dd\+|atmos)(?=$|[^a-z0-9])/i.test(audioLabels) ? 2
            : /(?:^|[^a-z0-9])aac(?:2|lc)?(?=$|[^a-z0-9])/i.test(audioLabels) ? 0 : 1;
        return video * 3 + audio;
    };
    return preference(a, left) - preference(b, right);
};
module.exports = { normalizeAudioLabels, getPlaybackQuality, canLoadStream, getStreamPathKind, getSourceFormat, getSourceResolutionLabel, comparePlaybackSources, QUALITY_CHOICES };
