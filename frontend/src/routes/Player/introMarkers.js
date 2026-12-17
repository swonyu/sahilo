// Streamio playback additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const getIntroEpisode = ({ type, id, videoId, video }) => {
    if (type !== 'series' || typeof id !== 'string' || !/^tt[0-9]{7,8}$/.test(id) || !video || typeof videoId !== 'string' || video.id !== videoId) return null;
    const { season, episode } = video;
    if (!Number.isSafeInteger(season) || season < 1 || season > 999
        || !Number.isSafeInteger(episode) || episode < 1 || episode > 9999
        || videoId !== `${id}:${season}:${episode}`) return null;
    return { imdbId: id, season, episode };
};

const getEpisodeRuntime = (value) => {
    const minutes = typeof value === 'string' ? /^(\d{1,3})\s*(?:min(?:ute)?s?\.?)$/i.exec(value.trim()) : null;
    return minutes && Number(minutes[1]) > 0 ? Number(minutes[1]) * 60_000 : null;
};

const validateIntroMarker = (marker, identity) => {
    if (!identity || marker?.imdbId !== identity.imdbId || marker.season !== identity.season
        || marker.episode !== identity.episode) return null;
    const { startMs, endMs, confidence, submissions } = marker;
    return Number.isSafeInteger(startMs) && Number.isSafeInteger(endMs) && startMs >= 0
        && endMs > startMs && endMs - startMs <= 300_000 && endMs <= 6 * 60 * 60_000 && Number.isFinite(confidence)
        && confidence >= 0 && confidence <= 1 && Number.isSafeInteger(submissions) && submissions > 0 ? marker : null;
};

const canOfferIntro = ({ marker, time, duration, seekable, allowEnd = false }) =>
    !!marker && Number.isSafeInteger(marker.startMs) && Number.isSafeInteger(marker.endMs)
    && marker.startMs >= 0 && marker.endMs > marker.startMs && Number.isFinite(duration)
    && (allowEnd ? marker.endMs <= duration : marker.endMs < duration)
    && Number.isFinite(time) && time >= marker.startMs && time < marker.endMs && seekable(marker.endMs);

const canAutoSkipIntro = ({ marker, duration, runtime, previousTime, time, freshStart }) =>
    (runtime === null || Number.isFinite(runtime) && Math.abs(duration - runtime) <= Math.min(60_000, runtime * 0.02))
    && marker.endMs <= duration / 2 && marker.confidence >= 0.9 && marker.submissions >= 2
    && Number.isFinite(time)
    && (marker.startMs === 0 ? freshStart && time >= 0 && time <= 1500
        : Number.isFinite(previousTime) && previousTime < marker.startMs && time >= marker.startMs && time - previousTime <= 2500);

const fetchIntroMarker = async (identity, signal, fetchImpl = fetch) => {
    try {
        const response = await fetchImpl('/playback/intro', {
            method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify(identity),
        });
        if (!response.ok || signal.aborted) return null;
        const data = await response.json();
        return signal.aborted ? null : validateIntroMarker(data?.marker, identity);
    } catch { return null; }
};

module.exports = { getIntroEpisode, getEpisodeRuntime, validateIntroMarker, canOfferIntro, canAutoSkipIntro, fetchIntroMarker };
