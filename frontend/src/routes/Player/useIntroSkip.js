// Streamio playback additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const { canOfferIntro, canAutoSkipIntro, fetchIntroMarker } = require('./introMarkers');

const ACK_TIMEOUT_MS = 2500;
const UNDO_TIMEOUT_MS = 8000;
// The engine reports floor(native duration * 1000). Only that exact endpoint
// maps back to native duration; interior/post-credit boundaries stay unchanged.
const markerTarget = (marker, media, allowEnd) => allowEnd && marker.endMs === Math.floor(media.duration * 1000)
    ? media.duration * 1000 : marker.endMs;
const canSeekTo = (media, time, allowEnd = false) => {
    const seconds = allowEnd && time === media.duration * 1000 ? media.duration : time / 1000;
    for (let index = 0; index < media.seekable.length; index++) {
        if (media.seekable.start(index) <= seconds && (seconds < media.seekable.end(index) || allowEnd && seconds === media.duration && seconds === media.seekable.end(index))) return true;
    }
    return false;
};

const useIntroSkip = ({ session, identity, eligible, blocked, playing, time, duration, runtime, autoSkip, mediaRef, seek, confirmSeek, ownsSession, freshStart, suppliedMarker = null, lookupEnabled = true, allowEnd = false, actionGate = null, onVideoEnd = null }) => {
    const [lookup, setLookup] = React.useState(null);
    const [action, setAction] = React.useState(null);
    const [actionFocused, setActionFocused] = React.useState(false);
    const sessionState = React.useRef(null);
    const previous = React.useRef(null);
    const actionOwner = React.useRef({});
    const latest = React.useRef(null);
    const marker = eligible ? suppliedMarker ?? (lookup?.session === session && lookup.identity === identity ? lookup.marker : null) : null;
    const activeAction = action?.session === session ? action : null;

    React.useLayoutEffect(() => {
        latest.current = { session, eligible, blocked, playing, time, duration, marker, seek, confirmSeek, ownsSession, identity, allowEnd, onVideoEnd };
        if (sessionState.current?.session !== session) {
            if (actionGate?.current?.owner === actionOwner.current) actionGate.current = null;
            sessionState.current = { session, manual: false, attempted: false, action: null };
            previous.current = null;
        }
    });

    React.useEffect(() => {
        if (!eligible || !identity || !lookupEnabled) return;
        const controller = new AbortController();
        fetchIntroMarker(identity, controller.signal).then((result) => {
            if (!controller.signal.aborted && latest.current?.session === session && latest.current.eligible
                && latest.current.identity === identity && latest.current.ownsSession()) setLookup({ session, identity, marker: result });
        });
        return () => controller.abort();
    }, [session, identity, eligible, lookupEnabled]);

    React.useEffect(() => () => {
        if (actionGate?.current?.owner === actionOwner.current) actionGate.current = null;
    }, [actionGate]);

    const recordAction = React.useCallback((value) => {
        if (actionGate) {
            if (['pending', 'undoing'].includes(value?.phase)) actionGate.current = { owner: actionOwner.current };
            else if (actionGate.current?.owner === actionOwner.current) actionGate.current = null;
        }
        sessionState.current.action = value;
        setAction(value);
    }, [actionGate]);

    const manualSeek = React.useCallback(() => {
        const current = sessionState.current;
        if (!current) return;
        current.manual = true;
        previous.current = null;
        if (current.action) recordAction(null);
    }, [recordAction]);

    const seekIntro = React.useCallback((expectedSession, automatic = false) => {
        const current = latest.current;
        const state = sessionState.current;
        const media = mediaRef.current?.querySelector('video');
        if (!current?.eligible || current.session !== expectedSession || !current.ownsSession() || current.blocked || !media || media.seeking || state.action || actionGate?.current
            || (automatic && (!current.playing || state.manual || state.attempted))
            || !canOfferIntro({ marker: current.marker, time: media.currentTime * 1000, duration: media.duration * 1000,
                seekable: () => canSeekTo(media, markerTarget(current.marker, media, current.allowEnd), current.allowEnd), allowEnd: current.allowEnd })) return;
        state.attempted = true;
        if (!automatic) state.manual = true;
        const target = markerTarget(current.marker, media, current.allowEnd);
        recordAction({ session: current.session, from: Math.floor(media.currentTime * 1000), target, phase: 'pending',
            finishesVideo: current.allowEnd && target === media.duration * 1000 });
        // HTMLVideo truncates requested milliseconds. Ceil only the validated
        // native endpoint so its clamp can finish a paused fractional-ms video.
        current.seek(current.allowEnd && target === media.duration * 1000 ? Math.ceil(target) : target);
    }, [mediaRef, recordAction, actionGate]);

    const undo = React.useCallback((expectedSession) => {
        const current = latest.current;
        const state = sessionState.current;
        const media = mediaRef.current?.querySelector('video');
        const saved = state?.action;
        if (!current?.eligible || current.session !== expectedSession || !current.ownsSession() || current.blocked || !media || media.seeking
            || actionGate?.current || saved?.phase !== 'skipped' || saved.session !== current.session || !canSeekTo(media, saved.from)) return;
        state.manual = true;
        previous.current = null;
        recordAction({ session: current.session, target: saved.from, phase: 'undoing' });
        current.seek(saved.from);
    }, [mediaRef, recordAction, actionGate]);

    React.useEffect(() => {
        const media = mediaRef.current?.querySelector('video');
        if (!media || !eligible) return;
        const onSeeking = () => {
            if (latest.current.session !== session || mediaRef.current?.querySelector('video') !== media) return;
            const current = sessionState.current;
            const actionInFlight = current?.action;
            if (['pending', 'undoing'].includes(actionInFlight?.phase)
                && Math.abs(media.currentTime * 1000 - actionInFlight.target) <= 1000) return;
            // Loading a saved position can emit a seek before playback begins.
            // The crossing rule already excludes a resume inside the intro.
            if (previous.current !== null || actionInFlight) manualSeek();
        };
        const onSeeked = () => {
            const current = latest.current;
            const pending = sessionState.current?.action;
            const finishesVideo = pending?.phase === 'pending' && pending.finishesVideo;
            const targetReached = finishesVideo
                ? pending.target === media.duration * 1000 && media.currentTime === media.duration
                : pending && Math.abs(media.currentTime * 1000 - pending.target) <= 250;
            if (current.session === session && mediaRef.current?.querySelector('video') === media && current.eligible && current.ownsSession()
                && !media.seeking && ['pending', 'undoing'].includes(pending?.phase) && targetReached) {
                current.confirmSeek(Math.floor(media.currentTime * 1000));
                recordAction(pending.phase === 'pending' && !finishesVideo ? { ...pending, phase: 'skipped' } : null);
                // A paused seek can reach ended=true without a native ended event.
                // Reuse the player's policy only for this acknowledged exact end.
                if (finishesVideo) current.onVideoEnd?.();
            }
        };
        media.addEventListener('seeking', onSeeking);
        media.addEventListener('seeked', onSeeked);
        return () => {
            media.removeEventListener('seeking', onSeeking);
            media.removeEventListener('seeked', onSeeked);
        };
    }, [session, eligible, mediaRef, manualSeek, recordAction]);

    React.useEffect(() => {
        const media = mediaRef.current?.querySelector('video');
        const previousTime = previous.current;
        previous.current = eligible && !blocked && playing && !media?.seeking && marker ? time : null;
        if (!autoSkip || !eligible || blocked || !playing || !marker || !media || media.seeking
            || !canAutoSkipIntro({ marker, duration, runtime, previousTime, time, freshStart })) return;
        seekIntro(session, true);
    }, [session, eligible, blocked, playing, time, duration, marker, runtime, autoSkip, freshStart, mediaRef, seekIntro]);

    React.useEffect(() => {
        if (!activeAction || (activeAction.phase === 'skipped' && actionFocused)) return;
        const timer = setTimeout(() => {
            if (sessionState.current?.action !== activeAction) return;
            if (['pending', 'undoing'].includes(activeAction.phase)) recordAction({ ...activeAction, phase: activeAction.phase === 'pending' ? 'failed' : 'undoFailed' });
            else recordAction(null);
        }, ['pending', 'undoing'].includes(activeAction.phase) ? ACK_TIMEOUT_MS : UNDO_TIMEOUT_MS);
        return () => clearTimeout(timer);
    }, [activeAction, actionFocused, recordAction]);

    const media = mediaRef.current?.querySelector('video');
    const available = eligible && !blocked && !!media && !media.seeking && !activeAction
        && !actionGate?.current && canOfferIntro({ marker, time, duration, allowEnd, seekable: () => canSeekTo(media, markerTarget(marker, media, allowEnd), allowEnd) });
    const shouldReportTime = React.useCallback((reportedTime) => {
        const current = sessionState.current;
        const phase = current?.action?.phase;
        if (phase === 'pending' || phase === 'undoing') return false;
        if (current?.attempted && Number.isFinite(reportedTime)) {
            const element = mediaRef.current?.querySelector('video');
            if (element && (element.seeking || Math.abs(element.currentTime * 1000 - reportedTime) > 250)) return false;
        }
        return true;
    }, [mediaRef]);
    return {
        manualSeek,
        shouldReportTime,
        marker,
        skip: available ? () => seekIntro(session) : null,
        undo: eligible && !blocked && activeAction?.phase === 'skipped' ? () => undo(session) : null,
        setActionFocused,
        status: eligible ? activeAction?.phase : null,
    };
};

module.exports = useIntroSkip;
