// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Reads the existing account library; never creates a second history database.
const keyFor = (item) => `${item.type}:${item._id || item.id}`;
const cleanText = (value, max = 200) => typeof value === 'string' ? value.slice(0, max) : '';
function readLibrary(storage, accountId) {
    try {
        if ((accountId || storage.getItem('streamio-account')) && storage.getItem('streamio-account') !== accountId) return [];
        const items = new Map();
        for (const key of ['library', 'library_recent']) {
            const raw = storage.getItem(key);
            if (!raw || raw.length > 4 * 1024 * 1024) continue;
            let records;
            try { records = JSON.parse(raw)?.items; } catch (_) { continue; }
            if (!records || typeof records !== 'object' || Array.isArray(records)) continue;
            for (const item of Object.values(records).slice(0, 5000)) {
                if (!item || !/^[\w:.-]{1,256}$/.test(item._id) || !['movie', 'series', 'anime'].includes(item.type)) continue;
                const previous = items.get(keyFor(item));
                if (!previous || Date.parse(item._mtime) >= Date.parse(previous._mtime)) items.set(keyFor(item), item);
            }
        }
        return [...items.values()].filter((item) => !item.removed || (item.temp === true && item.state?.timeWatched > 0))
            .sort((a, b) => (Date.parse(b.state?.lastWatched || b._mtime) || 0) - (Date.parse(a.state?.lastWatched || a._mtime) || 0));
    } catch (_) { return []; }
}
function runtimeMinutes(value) {
    if (typeof value === 'number') return value > 0 && value <= 1440 ? value : null;
    if (typeof value !== 'string') return null;
    const minutes = value.trim().match(/^(\d+(?:\.\d+)?)\s*(?:min(?:ute)?s?)?$/i);
    if (minutes) return runtimeMinutes(Number(minutes[1]));
    const hours = value.trim().match(/^(\d+)\s*h(?:ours?)?(?:\s*(\d+)\s*m(?:in(?:ute)?s?)?)?$/i);
    return hours ? runtimeMinutes(Number(hours[1]) * 60 + Number(hours[2] || 0)) : null;
}
function timeBudgetChoices(items, metadata, budget) {
    if (!Number.isFinite(budget) || budget < 1 || budget > 1440) return [];
    return items.flatMap((item) => {
        const state = item.state || {};
        const meta = metadata[keyFor(item)];
        const offset = Number.isFinite(state.timeOffset) ? Math.max(0, state.timeOffset) : 0;
        const duration = Number.isFinite(state.duration) ? state.duration : 0;
        const resumed = typeof state.video_id === 'string' && state.video_id.length > 0 && offset > 0 && duration > offset;
        // An episode's stored duration belongs only to that video. Never apply it to the next episode.
        let minutes = resumed ? Math.ceil((duration - offset) / 60000) : null;
        let videoId = resumed ? state.video_id : null;
        let episode = null;
        if (!resumed) {
            if (item.type === 'movie') {
                if (state.flaggedWatched > 0 || (duration > 0 && offset >= duration)) return [];
                minutes = runtimeMinutes(meta?.runtime);
                videoId = item._id;
            } else {
                // Without watched-bitfield decoding, only suggest a first episode for a never-started series.
                if (state.video_id || state.timeWatched > 0 || state.flaggedWatched > 0 || state.watched) return [];
                episode = meta?.videos?.filter((video) => video.season > 0 && video.episode > 0 &&
                    typeof video.id === 'string' && Date.parse(video.released) <= Date.now())
                    .sort((a, b) => a.season - b.season || a.episode - b.episode)[0];
                if (!episode) return [];
                minutes = runtimeMinutes(episode.runtime) || runtimeMinutes(meta.runtime);
                videoId = episode.id;
            }
        }
        if (!minutes || minutes > budget) return [];
        const safeType = item.type === 'anime' ? 'anime' : item.type;
        const href = `#/detail/${safeType}/${encodeURIComponent(item._id)}/${encodeURIComponent(videoId)}`;
        return [{ key: keyFor(item), id: item._id, name: cleanText(item.name) || cleanText(meta?.name) || item._id,
            minutes, resumed, href, episode: episode ? `S${episode.season} E${episode.episode}` : null,
            poster: meta?.poster || null, basis: resumed ? 'Saved remaining time' : 'Reported runtime' }];
    }).sort((a, b) => Number(b.resumed) - Number(a.resumed) || b.minutes - a.minutes);
}
function actorMatches(items, metadata, query) {
    const needle = cleanText(query).trim().toLocaleLowerCase();
    if (needle.length < 2) return [];
    return items.flatMap((item) => {
        const meta = metadata[keyFor(item)];
        const cast = [...(Array.isArray(meta?.cast) ? meta.cast : []), ...(Array.isArray(meta?.links) ? meta.links : []).filter((link) => link.category === 'Cast').map((link) => link.name)];
        const names = [...new Set(cast.filter((name) => typeof name === 'string' && name.toLocaleLowerCase().includes(needle)))];
        if (!names.length) return [];
        return [{ id: item._id, key: keyFor(item), name: cleanText(item.name) || cleanText(meta.name), actors: names,
            watched: item.state?.timeWatched >= 60000 || item.state?.flaggedWatched > 0,
            href: `#/detail/${item.type}/${encodeURIComponent(item._id)}` }];
    });
}
async function loadLibraryMetadata(items, { signal, fetchImpl = fetch } = {}) {
    const chosen = items.filter((item) => /^tt\d{1,12}$/.test(item._id)).slice(0, 30);
    const metadata = {};
    let next = 0;
    let failures = 0;
    const worker = async () => {
        while (next < chosen.length && !signal?.aborted) {
            const item = chosen[next++];
            const controller = new AbortController();
            const abort = () => controller.abort();
            signal?.addEventListener('abort', abort, { once: true });
            if (signal?.aborted) abort();
            const timer = setTimeout(abort, 10000);
            try {
                const response = await fetchImpl(`https://v3-cinemeta.strem.io/meta/${item.type === 'movie' ? 'movie' : 'series'}/${item._id}.json`,
                    { credentials: 'omit', referrerPolicy: 'no-referrer', signal: controller.signal });
                if (!response.ok) throw Error('Metadata unavailable');
                const meta = (await response.json()).meta;
                if (meta?.id !== item._id || meta.type !== (item.type === 'movie' ? 'movie' : 'series')) throw Error('Metadata mismatch');
                metadata[keyFor(item)] = { id: meta.id, type: meta.type, name: cleanText(meta.name), runtime: meta.runtime,
                    cast: (Array.isArray(meta.cast) ? meta.cast : []).filter((name) => typeof name === 'string').slice(0, 200),
                    links: (Array.isArray(meta.links) ? meta.links : []).filter((link) => link && link.category === 'Cast' && typeof link.name === 'string').slice(0, 200),
                    videos: (Array.isArray(meta.videos) ? meta.videos : []).filter((video) => video && typeof video.id === 'string' && video.id.length <= 256).slice(0, 5000),
                };
            } catch (_) { if (!signal?.aborted) failures++; }
            finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
        }
    };
    await Promise.all([worker(), worker(), worker()]);
    return { metadata, failures };
}
module.exports = { keyFor, readLibrary, runtimeMinutes, timeBudgetChoices, actorMatches, loadLibraryMetadata };
