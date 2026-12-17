// Build an explicit report: never include a media URL, add-on URL, cookie or raw error.
const { getPlaybackQuality, getStreamPathKind } = require('./playbackPolicy');
const finite = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const safeText = (value, length = 160) => typeof value === 'string' ? value
    .replace(/(?:https?:\/\/|stremio:\/\/|magnet:)[^\s]+/gi, '[redacted]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, '[redacted]')
    .replace(/[A-Za-z0-9_-]{40,}/g, '[redacted]').slice(0, length) : null;

function collectPlaybackReport({ tabId, player, video, media, navigatorInfo, screenInfo, visibility,
    qualityWarning, external, error, type, videoId, gatewayRttMs }) {
    const state = video.state;
    const stream = player.selected?.stream;
    const labels = [stream?.name, stream?.description, stream?.behaviorHints?.filename]
        .filter((value) => typeof value === 'string').join(' ');
    const quality = getPlaybackQuality(stream);
    const matches = (pattern) => new RegExp(`(?:^|[^a-z0-9])(?:${pattern})(?=$|[^a-z0-9])`, 'i').test(labels);
    const sourceQuality = quality.level === '4k' ? '4K' : matches('1080p') ? '1080p' : matches('720p') ? '720p' : labels ? 'Other' : 'Unknown';
    const pathKind = getStreamPathKind(stream);
    const tracks = Array.isArray(state.audioTracks) ? state.audioTracks : [];
    const track = tracks.find((item) => item.id === state.selectedAudioTrackId);
    const connection = navigatorInfo.connection || {};
    const ua = navigatorInfo.userAgent || '';
    let sourceHost = null, bufferSeconds = null, frames = null;
    try { sourceHost = new URL(media?.currentSrc).hostname; } catch { /* Not a visible HTTPS source. */ }
    if (sourceHost && !/^https?:/.test(media.currentSrc)) sourceHost = null;
    try {
        for (let i = 0; i < media.buffered.length; i++) {
            if (media.buffered.start(i) <= media.currentTime && media.buffered.end(i) >= media.currentTime) {
                bufferSeconds = media.buffered.end(i) - media.currentTime;
                break;
            }
        }
        if (bufferSeconds === null) bufferSeconds = 0;
        frames = media.getVideoPlaybackQuality?.();
    } catch { /* Unsupported native/cast engine: retain unavailable measurements. */ }
    const episodeParts = typeof videoId === 'string' ? videoId.match(/:(\d+):(\d+)$/) : null;
    const playbackState = qualityWarning ? 'awaiting-confirmation' : external === true ? 'external' : error || media?.error ? 'error'
        : media?.ended ? 'ended' : !state.stream ? 'loading'
            : state.buffering ? 'buffering' : state.paused ? 'paused' : state.paused === false ? 'playing' : 'loading';
    const code = media?.error?.code;
    return {
        tabId, state: playbackState, title: safeText(player.title || 'Loading title'),
        episode: episodeParts ? `Season ${episodeParts[1]} · Episode ${episodeParts[2]}` : null,
        mediaType: ['movie', 'series'].includes(type) ? type : 'other',
        provider: pathKind === 'torbox' ? 'TorBox' : pathKind === 'https' ? 'HTTPS source' : 'Other provider',
        sourceQuality, sourceHost,
        videoCodecLabel: quality.hevc ? 'HEVC' : matches('[xh][ ._-]?264|avc') ? 'AVC' : matches('av1') ? 'AV1' : matches('vp9') ? 'VP9' : null,
        audioCodecLabel: matches('ddp|eac3|e-ac-3') ? 'E-AC3' : matches('ac3|ac-3') ? 'AC3' : matches('aac(?:2)?') ? 'AAC'
            : matches('truehd') ? 'TrueHD' : matches('dts(?:hd)?') ? 'DTS' : matches('opus') ? 'Opus' : matches('flac') ? 'FLAC' : null,
        audioChannelsLabel: matches('atmos') ? 'Atmos' : matches('7[ .]1') ? '7.1' : matches('5[ .]1') ? '5.1' : matches('2[ .]0') ? '2.0' : null,
        hdrLabel: quality.dolbyVision ? 'Dolby Vision' : /hdr10\+/i.test(labels) ? 'HDR10+' : quality.hdr ? 'HDR' : 'SDR / unspecified',
        audioLanguage: safeText(track?.lang, 40), audioTrack: safeText(track?.label, 100),
        audioTrackCount: tracks.length || null, engine: safeText(state.manifest?.name, 60),
        timeSeconds: media ? finite(media.currentTime) : finite(state.time) === null ? null : state.time / 1000,
        durationSeconds: media ? finite(media.duration) : finite(state.duration) === null ? null : state.duration / 1000,
        bufferSeconds, width: media?.videoWidth || null, height: media?.videoHeight || null,
        totalFrames: finite(frames?.totalVideoFrames), droppedFrames: finite(frames?.droppedVideoFrames),
        playbackRate: finite(media?.playbackRate ?? state.playbackSpeed), volume: media ? finite(media.volume * 100) : finite(state.volume),
        muted: media?.muted ?? state.muted, readyState: finite(media?.readyState), networkState: finite(media?.networkState),
        errorCode: code ? `MEDIA_ERR_${code}` : error ? 'PLAYER_ERROR' : null,
        browser: /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Other',
        platform: /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Other',
        deviceCores: finite(navigatorInfo.hardwareConcurrency), deviceMemoryGB: finite(navigatorInfo.deviceMemory),
        screenWidth: finite(screenInfo?.width), screenHeight: finite(screenInfo?.height),
        networkDownlinkMbps: finite(connection.downlink), networkRttMs: finite(connection.rtt),
        effectiveType: connection.effectiveType || null, connectionType: connection.type || null,
        online: navigatorInfo.onLine, saveData: connection.saveData ?? null, visibility,
        gatewayRttMs: finite(gatewayRttMs),
    };
}
module.exports = { collectPlaybackReport };
