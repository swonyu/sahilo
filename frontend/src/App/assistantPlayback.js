// Exact title/episode playback for the assistant. Works only from the core's loaded catalogue and
// episode metadata plus the visible source list. Never returns provider URLs, account data or history.
// Every step is cancellable; "playing" is reported only after playback time advances on the requested item.
const DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
    '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9' };
const ID = /^(?:tt\d{5,12}|kitsu:\d{1,12})$/;

class Cancelled extends Error {}
class DeadlineExceeded extends Error {}

// Inject the same monotonic clock and timer scheduler in tests. Never combine a
// fake sleep with a real wall clock: that spins until real time has elapsed.
const defaultClock = {
    now: () => performance.now(),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (timer) => clearTimeout(timer),
};

// Bound our wait, not the underlying operation. DOM play()/bridge calls cannot
// be revoked here. Their late settlements are consumed without resuming this
// action; do not pause a video that a newer action may now own.
function withinDeadline(operation, { clock, signal, deadline = Infinity }) {
    return new Promise((resolve, reject) => {
        let settled = false;
        let timer;
        const boundaryError = () => signal?.aborted ? new Cancelled()
            : clock.now() >= deadline ? new DeadlineExceeded() : null;
        const finish = (settle, value) => {
            if (settled) return;
            settled = true;
            if (timer !== undefined) clock.clearTimeout(timer);
            signal?.removeEventListener('abort', aborted);
            settle(value);
        };
        const aborted = () => finish(reject, new Cancelled());
        const complete = (settle, value) => {
            const error = boundaryError();
            finish(error ? reject : settle, error || value);
        };
        const initialError = boundaryError();
        if (initialError) { finish(reject, initialError); return; }
        signal?.addEventListener('abort', aborted, { once: true });
        if (Number.isFinite(deadline)) {
            timer = clock.setTimeout(() => finish(reject, boundaryError() || new DeadlineExceeded()), Math.max(0, deadline - clock.now()));
        }
        // Also covers an abort observed while the listener was registered.
        if (signal?.aborted) { aborted(); return; }
        try {
            Promise.resolve(operation()).then((value) => complete(resolve, value), (error) => complete(reject, error));
        } catch (error) { complete(reject, error); }
    });
}

async function pauseFor(ms, { clock, signal, deadline = Infinity, sleep }) {
    let timer;
    try {
        await withinDeadline(() => sleep ? sleep(ms) : new Promise((resolve) => {
            timer = clock.setTimeout(resolve, ms);
        }), { clock, signal, deadline });
        if (signal?.aborted) throw new Cancelled();
        if (clock.now() >= deadline) throw new DeadlineExceeded();
    } finally {
        // The local sleep timer is ours to cancel, including after abort/timeout.
        if (timer !== undefined) clock.clearTimeout(timer);
    }
}

const SAY = {
    playing: 'Playing now.',
    interaction_required: 'Ready, but the browser needs one tap on Play to start.',
    buffering: 'Source selected; it is still buffering.',
    loading: 'Source selected; it is still loading.',
    failed: 'That source would not play. Choose another source from the list.',
    cancelled: 'Cancelled.',
};

function toInt(value) {
    if (Number.isInteger(value)) return value;
    if (typeof value !== 'string') return null;
    const text = value.trim().replace(/[٠-٩۰-۹]/g, (digit) => DIGITS[digit]);
    return /^\d{1,4}$/.test(text) ? Number(text) : null;
}

function normalizeTitle(value) {
    return String(value || '').normalize('NFKD')
        .replace(/[\u0300-\u036f\u064b-\u065f\u0670]/g, '')
        .replace(/[إأآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
        .toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
        .replace(/^(?:the|a|an) /, '');
}

function parseRequest(input = {}) {
    const query = typeof input.query === 'string' ? input.query.replace(/\s+/g, ' ').trim() : '';
    const id = typeof input.id === 'string' && ID.test(input.id) ? input.id : null;
    const type = ['movie', 'series'].includes(input.type) ? input.type : null;
    const year = toInt(input.year);
    const season = input.season === undefined || input.season === null || input.season === '' ? null : toInt(input.season);
    const episode = input.episode === undefined || input.episode === null || input.episode === '' ? null : toInt(input.episode);
    const absolute = input.absolute === undefined || input.absolute === null || input.absolute === '' ? null : toInt(input.absolute);
    if (input.id !== undefined && input.id !== null && input.id !== '' && !id) return { error: 'That title ID is not valid.' };
    if (!id && (!query || query.length > 100)) return { error: 'Name the title to play.' };
    if (id && !type) return { error: 'A title ID needs its type, movie or series.' };
    for (const [name, value] of [['season', season], ['episode', episode], ['absolute', absolute]]) {
        if (input[name] !== undefined && input[name] !== null && input[name] !== '' && value === null) return { error: `The ${name} number is not valid.` };
    }
    const wantsEpisode = season !== null || episode !== null || absolute !== null;
    if (type === 'movie' && wantsEpisode) return { error: 'Movies have no episodes.' };
    return { query, id, type: type || (wantsEpisode ? 'series' : null), year, season, episode, absolute, wantsEpisode };
}

const yearOf = (item) => {
    const match = /\b(\d{4})\b/.exec(item.subtitle || item.releaseInfo || '');
    return match ? Number(match[1]) : null;
};
const option = (item) => ({ id: item.id, type: item.type, title: item.title, year: yearOf(item) });

function chooseTitle(results, request) {
    const wanted = normalizeTitle(request.query);
    const typed = (Array.isArray(results) ? results : []).filter((item) => !request.type || item.type === request.type);
    let pool = typed.filter((item) => normalizeTitle(item.title) === wanted);
    if (!pool.length && wanted.length >= 4) {
        pool = typed.filter((item) => {
            const name = normalizeTitle(item.title);
            return name.startsWith(`${wanted} `) || wanted.startsWith(`${name} `);
        });
    }
    if (request.year) {
        const sameYear = pool.filter((item) => yearOf(item) === request.year);
        if (sameYear.length) pool = sameYear;
        else if (pool.length) return { status: 'clarify', options: pool.slice(0, 3).map(option) };
    }
    if (pool.length === 1) return { status: 'match', item: pool[0] };
    if (pool.length > 1) return { status: 'clarify', options: pool.slice(0, 3).map(option) };
    return typed.length ? { status: 'clarify', options: typed.slice(0, 3).map(option) } : { status: 'none' };
}

function describeVideo(video) {
    return { id: video.id, season: video.season, episode: video.episode, title: video.title || null,
        released: typeof video.released === 'string' ? video.released.slice(0, 10) : null };
}

function resolveEpisode(videos, request) {
    const list = Array.isArray(videos) ? videos : [];
    const regular = list.filter((video) => Number.isInteger(video?.season) && Number.isInteger(video?.episode) && video.season > 0)
        .sort((a, b) => a.season - b.season || a.episode - b.episode);
    const seasons = [...new Set(regular.map((video) => video.season))];
    const found = (video) => (video.upcoming
        ? { status: 'unavailable', reason: 'unreleased', video: describeVideo(video),
            message: `Season ${video.season}, episode ${video.episode} is not released yet${video.released ? ` (listed for ${String(video.released).slice(0, 10)})` : ''}.` }
        : { status: 'match', video: describeVideo(video), raw: video });
    const { season, episode, absolute } = request;
    if (season === 0) {
        const special = list.find((video) => video?.season === 0 && video.episode === episode);
        return special ? found(special) : { status: 'unavailable', reason: 'missing', message: 'That special is not listed for this series.' };
    }
    if (season !== null && episode !== null) {
        const exact = regular.find((video) => video.season === season && video.episode === episode);
        if (exact) return found(exact);
        const inSeason = regular.filter((video) => video.season === season);
        return { status: 'unavailable', reason: 'missing', message: inSeason.length
            ? `Season ${season} lists episodes ${inSeason[0].episode} to ${inSeason[inSeason.length - 1].episode}.`
            : seasons.length ? `This series lists seasons ${seasons.join(', ')}.` : 'This series has no episode list yet.' };
    }
    if (season !== null && episode === null) return { status: 'clarify', question: `Which episode of season ${season}?` };
    if (absolute !== null) {
        const counted = regular[absolute - 1];
        return counted ? found(counted) : { status: 'unavailable', reason: 'missing', message: `Only ${regular.length} regular episodes are listed.` };
    }
    if (episode === null) return { status: 'clarify', question: 'Which season and episode?' };
    if (seasons.length <= 1) {
        const only = regular.find((video) => video.episode === episode);
        return only ? found(only) : { status: 'unavailable', reason: 'missing', message: `Only ${regular.length} episodes are listed.` };
    }
    const first = regular.find((video) => video.season === seasons[0] && video.episode === episode);
    const counted = regular[episode - 1];
    if (first && counted && first.id === counted.id) return found(first);
    const options = [first, counted].filter(Boolean).map(describeVideo);
    if (!options.length) return { status: 'unavailable', reason: 'missing', message: `Episode ${episode} is not listed.` };
    return { status: 'clarify', options, question: counted && first
        ? `Season ${first.season} episode ${episode}, or episode ${episode} counted across all seasons (season ${counted.season}, episode ${counted.episode})?`
        : 'Which season is that episode in?' };
}

function routeParts(hash) {
    const path = String(hash || '').replace(/^#/, '').split('?')[0];
    return path.split('/').filter(Boolean).map((part) => { try { return decodeURIComponent(part); } catch { return part; } });
}

async function confirmPlayback({ getVideo, getRoute, expectedId, sleep, signal, playerError = () => null,
    timeoutMs = 25000, intervalMs = 500, clock = defaultClock }) {
    const deadline = clock.now() + timeoutMs;
    let base = null;
    let attempted = false;
    try {
        while (clock.now() < deadline) {
            if (signal?.aborted) return { state: 'cancelled' };
            const parts = routeParts(getRoute());
            if (parts[0] === 'player' && expectedId && parts[parts.length - 1] !== expectedId) return { state: 'failed', reason: 'different_item' };
            const shown = parts[0] === 'player' ? playerError() : null;
            if (shown) return { state: 'failed', reason: 'player_error' };
            const video = parts[0] === 'player' ? getVideo() : null;
            if (video) {
                if (video.error) return { state: 'failed', reason: 'media_error', code: video.error.code || null };
                const time = video.currentTime;
                if (base === null && Number.isFinite(time)) base = time;
                if (!video.paused && Number.isFinite(time) && base !== null && time - base >= 0.5) return { state: 'playing', seconds: Math.round(time) };
                if (video.paused && video.readyState >= 2 && !attempted) {
                    attempted = true;
                    try {
                        await withinDeadline(() => video.play(), { clock, signal, deadline });
                    } catch (error) {
                        if (signal?.aborted) throw new Cancelled();
                        if (error instanceof Cancelled || error instanceof DeadlineExceeded) throw error;
                        if (error && error.name === 'NotAllowedError') return { state: 'interaction_required' };
                    }
                }
            }
            await pauseFor(intervalMs, { clock, signal, deadline, sleep });
        }
    } catch (error) {
        if (error instanceof Cancelled) return { state: 'cancelled' };
        if (!(error instanceof DeadlineExceeded)) throw error;
    }
    if (signal?.aborted) return { state: 'cancelled' };
    const video = getVideo();
    return { state: video && video.readyState < 3 ? 'buffering' : 'loading' };
}

function createPlayback(deps) {
    const { search, navigate, getState, getLinks, getVideo, getRoute, chooseSource, listMessage = () => null, playerError = () => null,
        sleep, signal, clock = defaultClock } = deps;
    const active = () => { if (signal?.aborted) throw new Cancelled(); };
    const pause = (ms, deadline) => pauseFor(ms, { clock, signal, deadline, sleep });

    async function waitForMeta(id, timeoutMs = 15000) {
        const deadline = clock.now() + timeoutMs;
        try {
            while (clock.now() < deadline) {
                const state = await withinDeadline(() => getState('meta_details'), { clock, signal, deadline });
                active();
                const content = state?.metaItem?.content;
                if (state?.selected?.metaPath?.id === id && content && ['Ready', 'Err'].includes(content.type)) return content;
                await pause(300, deadline);
            }
        } catch (error) {
            if (!(error instanceof DeadlineExceeded)) throw error;
        }
        active();
        return null;
    }

    async function pickSource(expectedRoute, { timeoutMs = 20000, settleMs = 1500, exclude = new Set() } = {}) {
        const candidates = () => getLinks().filter((item) => !exclude.has(item.href));
        const deadline = clock.now() + timeoutMs;
        let firstSeen = null;
        try {
            while (clock.now() < deadline) {
                active();
                const route = getRoute();
                if (!route.includes(expectedRoute)) throw new Cancelled();
                const choice = chooseSource(candidates(), route);
                if (choice) {
                    firstSeen = firstSeen ?? clock.now();
                    if (clock.now() - firstSeen >= settleMs) return { source: chooseSource(candidates(), getRoute()) || choice };
                }
                await pause(400, deadline);
            }
        } catch (error) {
            if (!(error instanceof DeadlineExceeded)) throw error;
        }
        active();
        return { source: null, message: listMessage() };
    }

    async function startEpisodeOrMovie({ id, video, label }) {
        const expectedId = video ? video.id : id;
        const streamsPath = video
            ? String(video.deepLinks?.metaDetailsStreams || '').replace(/^#/, '')
            : `/detail/movie/${encodeURIComponent(id)}/${encodeURIComponent(id)}`;
        if (!/^\/(?:detail|metadetails)\//.test(streamsPath)) return { ok: false, state: 'failed', message: 'This item cannot be opened here.' };
        // Try the best compatible source, and one alternative if it fails to play.
        const failed = new Set();
        let result = null;
        for (let attempt = 0; attempt < 2; attempt += 1) {
            active();
            navigate(streamsPath);
            await pause(300);
            const picked = await pickSource(`/${encodeURIComponent(expectedId)}`, { exclude: failed, settleMs: attempt ? 300 : 1500 });
            if (!picked.source) {
                if (attempt) break;
                return { ok: false, state: 'source_unavailable', ...label,
                    message: picked.message || 'No playable source up to 1080p is listed for it right now. The source list stays open on screen.' };
            }
            active();
            picked.source.link.click();
            result = await confirmPlayback({ getVideo, getRoute, expectedId, sleep, signal, clock, playerError, timeoutMs: 20000 });
            if (result.state !== 'failed' || result.reason === 'different_item') break;
            failed.add(picked.source.href);
        }
        return { ok: result.state === 'playing', state: result.state, ...label, seconds: result.seconds ?? null, message: SAY[result.state] };
    }

    // The source the viewer is looking at. Reports playing only once time advances on that exact item.
    async function playVisible() {
        try {
            active();
            const choice = chooseSource(getLinks(), getRoute());
            if (!choice) return { ok: false, state: 'source_unavailable', message: 'No labelled source up to 1080p is ready. Choose a source on screen.' };
            const target = routeParts(choice.href);
            const expectedId = target[0] === 'player' && target.length >= 4 ? target[target.length - 1] : null;
            choice.link.click();
            const result = await confirmPlayback({ getVideo, getRoute, expectedId, sleep, signal, clock, playerError, timeoutMs: 20000 });
            return { ok: result.state === 'playing', state: result.state, seconds: result.seconds ?? null, message: SAY[result.state] };
        } catch (error) {
            if (error instanceof Cancelled) return { ok: false, state: 'cancelled', message: 'Cancelled.' };
            return { ok: false, state: 'failed', message: 'Something went wrong while starting that source.' };
        }
    }

    async function play(input) {
        const request = parseRequest(input);
        if (request.error) return { ok: false, state: 'invalid', message: request.error };
        try {
            let title;
            if (request.id) {
                title = { id: request.id, type: request.type, title: request.query || null };
            } else {
                const found = await search(request.query);
                active();
                if (found.status === 'cancelled') return { ok: false, state: 'cancelled', message: 'Cancelled.' };
                const choice = chooseTitle(found.results, request);
                if (choice.status === 'none') return { ok: false, state: 'not_found', message: `I could not find "${request.query}" in the catalogue.` };
                if (choice.status === 'clarify') return { ok: false, state: 'clarify', options: choice.options, message: 'Which one do you mean?' };
                title = choice.item;
            }
            if (title.type === 'movie') {
                return await startEpisodeOrMovie({ type: 'movie', id: title.id, label: { title: title.title, id: title.id, type: 'movie' } });
            }
            active();
            navigate(`/detail/series/${encodeURIComponent(title.id)}`);
            const meta = await waitForMeta(title.id);
            if (!meta || meta.type !== 'Ready') return { ok: false, state: 'failed', title: title.title, message: 'The episode list could not be loaded. Try again in a moment.' };
            const name = meta.content?.name || title.title;
            if (!request.wantsEpisode) {
                return { ok: false, state: 'clarify', title: name, id: title.id, message: 'Which season and episode?' };
            }
            const episode = resolveEpisode(meta.content?.videos, request);
            if (episode.status !== 'match') {
                return { ok: false, state: episode.status === 'clarify' ? 'clarify' : 'episode_unavailable', title: name, id: title.id,
                    options: episode.options, message: episode.question || episode.message };
            }
            return await startEpisodeOrMovie({ type: 'series', id: title.id, video: episode.raw,
                label: { title: name, id: title.id, type: 'series', season: episode.video.season, episode: episode.video.episode, episodeTitle: episode.video.title } });
        } catch (error) {
            if (error instanceof Cancelled) return { ok: false, state: 'cancelled', message: 'Cancelled.' };
            return { ok: false, state: 'failed', message: 'Something went wrong while starting playback.' };
        }
    }

    async function next() {
        try {
            const parts = routeParts(getRoute());
            if (parts[0] !== 'player' || parts.length < 4) return { ok: false, state: 'invalid', message: 'Start an episode first.' };
            const currentId = parts[parts.length - 1];
            const state = await withinDeadline(() => getState('player'), { clock, signal, deadline: clock.now() + 15000 });
            active();
            const meta = state?.metaItem;
            const videos = meta?.type === 'Ready' ? meta.content?.videos : null;
            if (!Array.isArray(videos)) return { ok: false, state: 'failed', message: 'The episode list is not available in the player.' };
            const regular = videos.filter((video) => Number.isInteger(video?.season) && Number.isInteger(video?.episode) && video.season > 0)
                .sort((a, b) => a.season - b.season || a.episode - b.episode);
            const index = regular.findIndex((video) => video.id === currentId);
            if (index < 0) return { ok: false, state: 'invalid', message: 'This is not a series episode.' };
            const following = regular[index + 1];
            if (!following) return { ok: false, state: 'episode_unavailable', message: 'This is the last listed episode.' };
            if (following.upcoming) return { ok: false, state: 'episode_unavailable', message: `The next episode is not released yet${following.released ? ` (listed for ${String(following.released).slice(0, 10)})` : ''}.` };
            return await startEpisodeOrMovie({ type: 'series', id: meta.content.id, video: following,
                label: { title: meta.content.name, id: meta.content.id, type: 'series', season: following.season, episode: following.episode, episodeTitle: following.title || null } });
        } catch (error) {
            if (error instanceof Cancelled) return { ok: false, state: 'cancelled', message: 'Cancelled.' };
            if (error instanceof DeadlineExceeded) return { ok: false, state: 'failed', message: 'The episode list is not available in the player.' };
            return { ok: false, state: 'failed', message: 'Something went wrong while starting the next episode.' };
        }
    }

    return { play, next, playVisible };
}

module.exports = { toInt, normalizeTitle, parseRequest, chooseTitle, resolveEpisode, confirmPlayback, routeParts, createPlayback };
