// Streamio Assistant additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Explicit local actions only. Never return provider URLs, account data or browsing history.
const { markdownForResults } = require('./assistantSearch');
const { routeParts } = require('./assistantPlayback');
// Requests that start navigation or playback. An identical one already in flight is joined rather than
// restarted, so a retried tool call cannot start the same title twice or flicker the player.
const JOINABLE = new Set(['play', 'next_episode', 'play_visible', 'open_title', 'search']);
// Read-only requests never cancel the pending operation.
const PASSIVE = new Set(['status', 'help']);
function actionKey(input) {
    if (!input || typeof input !== 'object') return 'invalid';
    return JSON.stringify(Object.keys(input).sort().map((key) => [key, typeof input[key] === 'string' ? input[key].trim().toLowerCase() : input[key]]));
}
// One operation at a time. A different request cancels the pending one (latest wins), so a late result can
// never start an older title; Stop and teardown cancel it too.
function createActionGate() {
    let pending = null;
    return {
        run(input, execute) {
            const kind = input && typeof input === 'object' ? input.action : null;
            if (PASSIVE.has(kind)) return Promise.resolve().then(() => execute(undefined));
            const key = actionKey(input);
            if (pending && pending.key === key && JOINABLE.has(kind) && !pending.controller.signal.aborted) return pending.promise;
            pending?.controller.abort();
            const controller = new AbortController();
            const entry = { key, controller, promise: null };
            entry.promise = Promise.resolve().then(() => controller.signal.aborted
                ? { ok: false, state: 'cancelled', message: 'Cancelled.' }
                : execute(controller.signal))
                .finally(() => { if (pending === entry) pending = null; });
            pending = entry;
            return entry.promise;
        },
        cancel() { pending?.controller.abort(); pending = null; },
        pending: () => (pending ? pending.key : null),
    };
}
function chooseAssistantSource(sources, route) {
    if (!/^#\/(?:detail|metadetails)\//.test(route)) return null;
    const choices = sources.filter((source) => source.visible && !source.target &&
        source.resolution > 0 && source.resolution <= 1080 && source.href?.startsWith('#/player/'))
        .sort((a, b) => b.resolution - a.resolution);
    return choices.find((source) => source.codec === 'H.264') || choices[0] || null;
}
async function runAssistantAction(input, { navigate, video, quality, playVisible, searchResults, playback, route = '' }) {
    if (!input || typeof input !== 'object') return { ok: false, message: 'Invalid action.' };
    const { action } = input;
    if (action === 'play_visible') {
        if (playback?.playVisible) return playback.playVisible();
        return playVisible ? playVisible() : { ok: false, message: 'Open a title and select an episode first.' };
    }
    if (action === 'play') return playback ? playback.play(input) : { ok: false, state: 'failed', message: 'Playback is unavailable here.' };
    if (action === 'next_episode') return playback ? playback.next() : { ok: false, state: 'failed', message: 'Playback is unavailable here.' };
    if (action === 'continue') {
        if (!video) return { ok: false, state: 'invalid', message: 'Nothing is open in the player. Resuming from viewing history across sessions is not enabled for the assistant.' };
        if (!video.paused) return { ok: true, state: 'playing', message: 'It is already playing.' };
        try { await video.play(); return { ok: true, state: 'resumed', message: 'Continuing.' }; } catch { return { ok: false, state: 'interaction_required', message: 'Press Play on screen to continue.' }; }
    }
    if (action === 'help') return { ok: true, message: 'Ask me to play a movie or an exact episode; I only say it is playing once playback has actually started. Sahilo uses one username login. Add-ons are shared; favourites and Continue Watching are private. Choose a title, then a source. Maximum quality defaults to 1080p; 4K requires confirmation and compatible hardware. The gateway serves the app and handles sign-in. Video delivery depends on the source you choose. There is no automatic quality reduction or transcoding.' };
    if (action === 'search') {
        if (typeof input.query !== 'string' || !input.query.trim() || input.query.length > 100) return { ok: false, message: 'Provide a short title.' };
        navigate('/search?search=' + encodeURIComponent(input.query.trim()));
        if (searchResults) {
            try {
                const result = await searchResults(input.query.trim());
                return {
                    ok: result.status !== 'cancelled', resultStatus: result.status, results: result.results,
                    display_markdown: markdownForResults(result.results),
                    message: result.results.length ? 'Catalogue matches are ready to display in chat. The viewer can open a title; playback has not started.' :
                        result.status === 'cancelled' ? 'This search was superseded or stopped.' : 'No displayable catalogue matches are ready. Search remains open on screen.',
                };
            } catch { return { ok: true, results: [], resultStatus: 'unavailable', message: 'Chat results are unavailable. Search remains open on screen.' }; }
        }
        return { ok: true, message: 'Search opened. Choose a result and source on screen.' };
    }
    if (action === 'open_title') {
        if (!/^tt\d{5,12}$/.test(input.id) || !['movie', 'series'].includes(input.type)) return { ok: false, message: 'A valid title ID and type are required.' };
        navigate(`/detail/${input.type}/${input.id}/${input.id}`);
        return { ok: true, message: 'Title opened. Choose a source on screen.' };
    }
    if (action === 'quality') {
        if (![480, 720, 1080, 2160].includes(input.value)) return { ok: false, message: 'Choose 480, 720, 1080 or 2160.' };
        quality(input.value);
        return { ok: true, message: `Maximum quality set to ${input.value}p. It chooses which source files are offered next; it does not convert the current video.` };
    }
    if (!video) return { ok: false, message: 'Open a video first.' };
    const parts = routeParts(route);
    const item = parts[0] === 'player' && parts.length >= 4 ? { itemType: parts[parts.length - 3], itemId: parts[parts.length - 2], videoId: parts[parts.length - 1] } : {};
    if (action === 'status') return { ok: true, ...item, playing: !video.paused && !video.ended && !video.error && video.readyState >= 2,
        paused: video.paused, buffering: video.readyState < 3, mediaError: video.error?.code || null,
        seconds: Number.isFinite(video.currentTime) ? Math.round(video.currentTime) : null,
        width: video.videoWidth || null, height: video.videoHeight || null,
        muted: Boolean(video.muted), volume: Number.isFinite(video.volume) ? Math.round(video.volume * 100) : null };
    // Each control reports what the player actually did, never just that it was asked.
    if (action === 'pause') {
        video.pause();
        return video.paused ? { ok: true, state: 'paused', message: 'Paused.' } : { ok: false, state: 'failed', message: 'The player did not pause. Use the on-screen controls.' };
    }
    if (action === 'resume') {
        if (!video.paused) return { ok: true, state: 'playing', message: 'It is already playing.' };
        try { await video.play(); } catch { return { ok: false, state: 'interaction_required', message: 'Press Play on screen to resume.' }; }
        return video.paused ? { ok: false, state: 'failed', message: 'The player did not resume. Press Play on screen.' } : { ok: true, state: 'playing', message: 'Resumed.' };
    }
    if (action === 'seek') {
        if (!Number.isFinite(input.value) || Math.abs(input.value) > 600 || !Number.isFinite(video.duration)) return { ok: false, message: 'Seek by at most 600 seconds.' };
        video.currentTime = Math.min(video.duration, Math.max(0, video.currentTime + input.value));
        return { ok: true, state: 'seeked', seconds: Math.round(video.currentTime), message: `Now at ${Math.round(video.currentTime)} seconds.` };
    }
    if (action === 'volume') {
        if (!Number.isFinite(input.value) || input.value < 0 || input.value > 100) return { ok: false, message: 'Volume must be between 0 and 100.' };
        const wasPlaying = !video.paused;
        video.volume = input.value / 100;
        let muted = Boolean(video.muted);
        // Asking for an audible volume also unmutes. Some browsers pause unmuted media without a user gesture; undo that.
        if (input.value > 0 && muted) {
            video.muted = false;
            if (wasPlaying && video.paused) video.muted = true;
            muted = Boolean(video.muted);
        }
        const volume = Math.round(video.volume * 100);
        return { ok: !(input.value > 0 && muted), state: 'volume', volume, muted,
            message: muted && input.value > 0 ? `Volume set to ${volume}%, but the player is still muted. Press the speaker button on screen.` : `Volume is ${volume}%.` };
    }
    return { ok: false, message: 'This action is unavailable.' };
}
module.exports = { runAssistantAction, chooseAssistantSource, createActionGate, actionKey };
