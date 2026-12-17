// Copyright (C) 2017-2026 Smart code 203358507

import { useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { useCore } from 'stremio/core';
import { useToast } from 'stremio/common';

type Track = { id: string, url?: string | null, fallbackUrl?: string | null };

type Video = {
    state: {
        paused: boolean | null,
        time: number | null,
        subtitlesTracks: Track[],
        selectedSubtitlesTrackId: string | null,
        extraSubtitlesTracks: Track[],
        selectedExtraSubtitlesTrackId: string | null,
        extraSubtitlesDelay: number | null,
    },
    setPaused: (paused: boolean) => void,
};

// Transaction model for casting to a native-shell device.
//
// The wire protocol is unchanged: CastToDevice / SetCastingSubtitles / StopCasting are dispatched exactly as before.
// CastToDevice does not return a request id, and the PlayingOnDevice / StoppedCasting / CastingSubtitlesChanged events
// are not guaranteed to carry one either. The only reliable correlation is therefore the StreamingServer.casting session:
// a session is "ours" when its device matches the request and its id is new (it differs from any same-device session that
// existed when we dispatched). After the first sighting we bind to that id. Events are only hints: they never decide
// anything on their own unless they carry an id that equals the bound one, otherwise they just trigger a re-check of the
// session state. Known limit: if the core never reports a session, an attempt can only end by the timeout below.
//
// Local playback is NOT touched until the matching session reports Playing, so a failed, timed-out or cancelled attempt
// has nothing to restore, and a user who paused while connecting stays paused.

export const CAST_CONNECT_TIMEOUT_MS = 20000;
export const CAST_STOP_TIMEOUT_MS = 10000;

// Fixed, safe copy. Core error messages are never rendered because they may contain URLs or credentials.
export const CAST_MESSAGES = {
    dispatch: 'Could not start casting. Playback stays on this device.',
    failed: 'The device could not start playback. Try again or choose another device.',
    timeout: 'The device did not respond in time. Playback stays on this device.',
    stopped: 'Casting was stopped before it started.',
    interrupted: 'Casting stopped unexpectedly. Playback is back on this device.',
    stopFailed: 'Could not confirm that casting stopped. Try again.',
    subtitles: 'Subtitles could not be sent to the device.',
    busy: 'Another TV session is active. Stop it from its original device before starting a new one.',
} as const;

type Subtitles = { subtitlesSrc: string | null, subtitlesDelay: number };
type Phase = 'idle' | 'connecting' | 'connected' | 'stopping';
type CastView = { phase: Phase, device: string | null, error: string | null };
type CastResult = 'started' | 'connected' | 'busy' | 'unavailable' | 'failed';
type SessionStatus = 'Starting' | 'Playing' | 'Stopping' | 'Err';
type CastSession = { id?: unknown, device?: unknown, status?: unknown } | null | undefined;
type Correlation = 'match' | 'mismatch' | 'unknown';
type Core = ReturnType<typeof useCore>;
type Toast = ReturnType<typeof useToast>;

type Attempt = {
    device: string,
    source: string,
    phase: Exclude<Phase, 'idle'>,
    // Same-device session that already existed when the request was dispatched; it must never be mistaken for ours.
    baseline: { id: string | null, status: SessionStatus | null } | null,
    sessionId: string | null,
    resumeOnStop: boolean,
    stopRequested: boolean,
    stopFailed: boolean,
    stopGeneration: number,
    subtitlesKey: string | null,
    timer: ReturnType<typeof setTimeout> | null,
};

type Latest = {
    core: Core,
    toast: Toast,
    streamingUrl: string | null,
    session: CastSession,
    video: Video,
    subtitles: Subtitles,
    external: MutableRefObject<boolean>,
};

type EndOptions = { error?: string, stop?: boolean, resume?: boolean };

const IDLE_VIEW: CastView = Object.freeze({ phase: 'idle', device: null, error: null });

const text = (value: unknown): string | null => {
    if (typeof value === 'string' && value !== '') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return null;
};

// The status may arrive as a plain string or as a tagged object; accept both and ignore anything unknown.
const statusOf = (session: CastSession): SessionStatus | null => {
    const raw = session?.status;
    const name = typeof raw === 'string'
        ? raw
        : typeof raw === 'object' && raw !== null
            ? ('type' in raw && typeof raw.type === 'string' ? raw.type : Object.keys(raw)[0])
            : null;
    switch (typeof name === 'string' ? name.toLowerCase() : '') {
        case 'starting': return 'Starting';
        case 'playing': return 'Playing';
        case 'stopping': return 'Stopping';
        case 'err': return 'Err';
        default: return null;
    }
};

const inspect = (session: CastSession) => ({
    id: text(session?.id),
    rawId: session?.id,
    device: typeof session?.device === 'string' ? session.device : null,
    status: statusOf(session),
});

const correlate = (data: unknown, attempt: Attempt): Correlation => {
    if (data === null || typeof data !== 'object') return 'unknown';
    const { device, id } = data as { device?: unknown, id?: unknown };
    if (typeof device === 'string' && device !== attempt.device) return 'mismatch';
    const eventId = text(id);
    if (eventId !== null && attempt.sessionId !== null) return eventId === attempt.sessionId ? 'match' : 'mismatch';
    return 'unknown';
};

const createController = (getLatest: () => Latest, setView: Dispatch<SetStateAction<CastView>>) => {
    let current: Attempt | null = null;

    const send = (action: { action: string, args?: object }, onReject: (() => void) | null): boolean => {
        try {
            const result: unknown = getLatest().core.transport.dispatch({ action: 'StreamingServer', args: action });
            if (result !== null && typeof result === 'object' && typeof (result as PromiseLike<unknown>).then === 'function') {
                (result as PromiseLike<unknown>).then(undefined, onReject ?? (() => undefined));
            }
            return true;
        } catch {
            return false;
        }
    };

    const clearTimer = (attempt: Attempt) => {
        if (attempt.timer !== null) {
            clearTimeout(attempt.timer);
            attempt.timer = null;
        }
    };

    const arm = (attempt: Attempt, callback: (attempt: Attempt) => void, delay: number) => {
        clearTimer(attempt);
        attempt.timer = setTimeout(() => {
            attempt.timer = null;
            callback(attempt);
        }, delay);
    };

    // StopCasting is global in the native core protocol. Never stop a different
    // reported session, including one that replaced ours while connecting.
    const stopOwned = (attempt: Attempt, onReject: (() => void) | null = null): boolean => {
        const reported = inspect(getLatest().session);
        if (reported.id !== null && (reported.device !== attempt.device ||
            (attempt.sessionId !== null && reported.id !== attempt.sessionId) ||
            (attempt.sessionId === null && reported.id === attempt.baseline?.id))) return false;
        return send({ action: 'StopCasting' }, onReject);
    };

    // Single exit path. Every callback checks `current === attempt`, so stale timers, rejections and events are no-ops.
    const end = (attempt: Attempt, { error, stop = false, resume = false }: EndOptions): boolean => {
        if (current !== attempt) return false;
        clearTimer(attempt);
        current = null;
        const latest = getLatest();
        latest.external.current = false;
        if (stop) stopOwned(attempt);
        setView({ phase: 'idle', device: null, error: error ?? null });
        if (error) latest.toast.show({ type: 'error', title: error, timeout: 5000 });
        // Never resume playback of a different source than the one this attempt paused.
        if (resume && attempt.source === latest.streamingUrl) latest.video.setPaused(false);
        return true;
    };

    // Used for source change and unmount: disconnect our own request, never resume local playback.
    const abandon = () => {
        const attempt = current;
        if (attempt === null) return;
        clearTimer(attempt);
        current = null;
        getLatest().external.current = false;
        // A stop is already underway (requested by us or reported by the device) while stopping.
        if (attempt.phase !== 'stopping') stopOwned(attempt);
        setView(IDLE_VIEW);
    };

    const failStop = (attempt: Attempt) => {
        if (current !== attempt || attempt.phase === 'connecting' || attempt.stopFailed) return;
        clearTimer(attempt);
        attempt.phase = 'connected';
        attempt.stopRequested = false;
        attempt.stopFailed = true;
        setView({ phase: 'connected', device: attempt.device, error: CAST_MESSAGES.stopFailed });
        getLatest().toast.show({ type: 'error', title: CAST_MESSAGES.stopFailed, timeout: 5000 });
    };

    const onStopTimeout = (attempt: Attempt) => {
        if (current !== attempt || attempt.phase !== 'stopping') return;
        // A timeout is not confirmation, including a stop initiated by the receiver.
        failStop(attempt);
    };

    const onConnectTimeout = (attempt: Attempt) => {
        if (current === attempt && attempt.phase === 'connecting') end(attempt, { error: CAST_MESSAGES.timeout, stop: true });
    };

    const beginStop = (attempt: Attempt) => {
        attempt.phase = 'stopping';
        attempt.stopRequested = true;
        attempt.stopFailed = false;
        const generation = ++attempt.stopGeneration;
        setView({ phase: 'stopping', device: attempt.device, error: null });
        arm(attempt, onStopTimeout, CAST_STOP_TIMEOUT_MS);
        const rejected = () => {
            if (attempt.stopGeneration === generation) failStop(attempt);
        };
        if (!stopOwned(attempt, rejected)) rejected();
    };

    const enterDeviceStopping = (attempt: Attempt) => {
        attempt.phase = 'stopping';
        attempt.stopRequested = false;
        setView({ phase: 'stopping', device: attempt.device, error: null });
        arm(attempt, onStopTimeout, CAST_STOP_TIMEOUT_MS);
    };

    const confirm = (attempt: Attempt) => {
        clearTimer(attempt);
        attempt.phase = 'connected';
        const latest = getLatest();
        latest.external.current = true;
        // Pause local playback exactly once, and only if it is still playing: a user who paused while connecting stays
        // paused and will not be resumed when casting ends.
        if (latest.video.state.paused === false) {
            attempt.resumeOnStop = true;
            latest.video.setPaused(true);
        }
        setView({ phase: 'connected', device: attempt.device, error: null });
    };

    const reconcile = () => {
        const attempt = current;
        if (attempt === null) return;
        const latest = getLatest();
        if (attempt.source !== latest.streamingUrl) {
            abandon();
            return;
        }
        const { id, device, status } = inspect(latest.session);

        if (attempt.phase === 'connecting') {
            if (attempt.sessionId === null) {
                const fresh = device === attempt.device && id !== null &&
                    (attempt.baseline === null || id !== attempt.baseline.id);
                if (!fresh) return;
                attempt.sessionId = id;
            }
            if (id !== attempt.sessionId) {
                end(attempt, { error: CAST_MESSAGES.stopped });
            } else if (status === 'Playing') {
                confirm(attempt);
            } else if (status === 'Err') {
                end(attempt, { error: CAST_MESSAGES.failed, stop: true });
            } else if (status === 'Stopping') {
                end(attempt, { error: CAST_MESSAGES.stopped });
            }
            return;
        }

        const mine = attempt.sessionId !== null && id === attempt.sessionId && device === attempt.device;
        if (!mine) {
            // Our session ended (our own stop, the device, or it was replaced).
            end(attempt, { resume: attempt.resumeOnStop });
        } else if (status === 'Err') {
            // A receiver error does not confirm that its playback has ended.
            failStop(attempt);
        } else if (status === 'Stopping' && attempt.phase === 'connected' && !attempt.stopFailed) {
            enterDeviceStopping(attempt);
        }
    };

    const syncSubtitles = () => {
        const attempt = current;
        if (attempt === null || attempt.sessionId === null || attempt.phase === 'stopping') return;
        const latest = getLatest();
        const { id, rawId, device, status } = inspect(latest.session);
        if (id !== attempt.sessionId || device !== attempt.device || status === 'Err' || status === 'Stopping') return;
        const key = JSON.stringify([id, latest.subtitles.subtitlesSrc, latest.subtitles.subtitlesDelay]);
        if (key === attempt.subtitlesKey) return;
        attempt.subtitlesKey = key;
        send({ action: 'SetCastingSubtitles', args: { id: rawId, subtitles: latest.subtitles } }, null);
    };

    const castToDevice = (device: string): CastResult => {
        const latest = getLatest();
        if (!latest.streamingUrl || typeof device !== 'string' || device === '') return 'unavailable';
        if (current !== null) return current.phase === 'connected' && current.device === device ? 'connected' : 'busy';
        const known = inspect(latest.session);
        if (known.id !== null && known.status !== 'Err') {
            setView({ phase: 'idle', device: null, error: CAST_MESSAGES.busy });
            return 'busy';
        }
        const attempt: Attempt = {
            device,
            source: latest.streamingUrl,
            phase: 'connecting',
            baseline: known.device === device ? { id: known.id, status: known.status } : null,
            sessionId: null,
            resumeOnStop: false,
            stopRequested: false,
            stopFailed: false,
            stopGeneration: 0,
            subtitlesKey: null,
            timer: null,
        };
        current = attempt;
        setView({ phase: 'connecting', device, error: null });
        arm(attempt, onConnectTimeout, CAST_CONNECT_TIMEOUT_MS);
        const failedToSend = () => {
            if (current === attempt && attempt.phase === 'connecting') end(attempt, { error: CAST_MESSAGES.dispatch });
        };
        const sent = send({
            action: 'CastToDevice',
            args: { device, source: attempt.source, time: Math.max(0, Math.round(latest.video.state.time ?? 0)), subtitles: latest.subtitles }
        }, failedToSend);
        if (!sent) {
            failedToSend();
            return 'failed';
        }
        return 'started';
    };

    const stopCasting = (): boolean => {
        const attempt = current;
        if (attempt === null) return false;
        if (attempt.phase === 'connecting') {
            // Cancel our own request; local playback was never paused, so there is nothing to restore.
            end(attempt, { stop: true });
        } else if (attempt.phase === 'connected') {
            // Every retry must wait for confirmation; a failed dispatch must not
            // silently resume local playback while the receiver may still play.
            beginStop(attempt);
        }
        return true;
    };

    // Compatible with the previous API: `true` means casting is being stopped and local playback is resumed after the stop.
    // While only connecting, the user's play request cancels the attempt and wins: local playback is still running or
    // paused by the user, so we return `false` and let the caller start/continue local playback itself.
    const stopBeforeLocalPlay = (): boolean => {
        const attempt = current;
        if (attempt === null) return false;
        if (attempt.phase === 'connecting') {
            end(attempt, { stop: true });
            return false;
        }
        attempt.resumeOnStop = true;
        stopCasting();
        return true;
    };

    const onEvent = (name: string, data?: object) => {
        const attempt = current;
        if (attempt === null) return;
        if (name === 'StoppedCasting') {
            const correlation = correlate(data, attempt);
            if (correlation === 'mismatch') return;
            if (correlation === 'match') {
                if (attempt.phase === 'connecting') {
                    end(attempt, { error: CAST_MESSAGES.stopped });
                } else {
                    end(attempt, { resume: attempt.resumeOnStop });
                }
                return;
            }
        }
        // Uncorrelated events are only a hint to re-check the session state.
        reconcile();
    };

    const onError = (source: CoreEvent) => {
        const attempt = current;
        if (attempt === null) return;
        const correlation = correlate(source.args, attempt);
        if (correlation === 'mismatch') return;
        switch (source.event) {
            case 'PlayingOnDevice':
                if (correlation !== 'match') return;
                if (attempt.phase === 'connecting') {
                    end(attempt, { error: CAST_MESSAGES.failed, stop: true });
                } else if (attempt.phase === 'connected') {
                    failStop(attempt);
                }
                return;
            case 'StoppedCasting':
                // Only our own pending stop can produce this error for the current attempt.
                if (attempt.phase === 'stopping' && attempt.stopRequested) failStop(attempt);
                return;
            case 'CastingSubtitlesChanged':
                if (attempt.sessionId !== null) getLatest().toast.show({ type: 'error', title: CAST_MESSAGES.subtitles, timeout: 5000 });
                return;
        }
    };

    return {
        castToDevice,
        stopCasting,
        stopBeforeLocalPlay,
        isCasting: () => current !== null,
        clearError: () => setView((view) => view.error === null ? view : { ...view, error: null }),
        reconcile,
        syncSubtitles,
        onEvent,
        onError,
        abandon,
    };
};

type Controller = ReturnType<typeof createController>;

const useCastDevice = (streamingUrl: string | null, session: StreamingServer['casting'], video: Video, playingOnExternalDevice: MutableRefObject<boolean>) => {
    const core = useCore();
    const toast = useToast();
    const extraTrack = video.state.extraSubtitlesTracks.find(({ id }) => id === video.state.selectedExtraSubtitlesTrackId);
    const track = extraTrack ?? video.state.subtitlesTracks.find(({ id }) => id === video.state.selectedSubtitlesTrackId);
    const trackUrl = track?.fallbackUrl ?? track?.url;
    const subtitlesSrc = trackUrl && /^https?:\/\//i.test(trackUrl) ? trackUrl : null;
    const subtitlesDelay = extraTrack ? Math.round(video.state.extraSubtitlesDelay ?? 0) : 0;
    const subtitles = useMemo(() => ({ subtitlesSrc, subtitlesDelay }), [subtitlesSrc, subtitlesDelay]);
    const castSession = session as unknown as CastSession;
    const { id: sessionId, device: sessionDevice, status: sessionStatus } = inspect(castSession);

    const [view, setView] = useState<CastView>(IDLE_VIEW);
    const latest = useRef<Latest>({ core, toast, streamingUrl, session: castSession, video, subtitles, external: playingOnExternalDevice });
    // Must stay the first effect: effects run in declaration order, so every later effect and every event handler sees
    // the values of the latest committed render.
    useEffect(() => {
        latest.current = { core, toast, streamingUrl, session: castSession, video, subtitles, external: playingOnExternalDevice };
    });
    const controllerRef = useRef<Controller | null>(null);
    if (controllerRef.current === null) {
        controllerRef.current = createController(() => latest.current, setView);
    }
    const controller = controllerRef.current;

    useEffect(() => {
        controller.reconcile();
    }, [controller, streamingUrl, sessionId, sessionDevice, sessionStatus]);

    useEffect(() => {
        controller.syncSubtitles();
    }, [controller, sessionId, sessionStatus, subtitles, view.phase]);

    useEffect(() => {
        core.on('event', controller.onEvent);
        core.on('error', controller.onError);
        return () => {
            core.off('event', controller.onEvent);
            core.off('error', controller.onError);
        };
    }, [core, controller]);

    // Source change or unmount: disconnect only our own request and never resume playback of another source.
    useEffect(() => () => controller.abandon(), [controller, streamingUrl]);

    return {
        castToDevice: controller.castToDevice,
        stopBeforeLocalPlay: controller.stopBeforeLocalPlay,
        isCasting: controller.isCasting,
        stopCasting: controller.stopCasting,
        dismissError: controller.clearError,
        connecting: view.phase === 'connecting',
        connected: view.phase === 'connected',
        stopping: view.phase === 'stopping',
        device: view.device,
        error: view.error,
    };
};

export default useCastDevice;
