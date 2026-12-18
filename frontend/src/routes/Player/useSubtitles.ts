// Copyright (C) 2017-2026 Smart code 203358507

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { CONSTANTS, getKeyboardShortcutKeys, languages, useFileDrop, useFileDropListener, useInterval, useShortcut, useTimeout, useToast } from 'stremio/common';
const { normalizeSubtitleLanguage, normalizeSubtitleTracks } = require('./subtitleLanguage');
const { prepareLocalSubtitleBuffer } = require('./localSubtitleEncoding');
const { createLocalSubtitleIdentity } = require('./localSubtitleIdentity');
const { subtitleSourceHandoff } = require('./subtitleSourceHandoff');

import { getActiveAccountId } from 'stremio/core/accountStorage';

const MAX_LOCAL_SUBTITLE_BYTES = 2 * 1024 * 1024;

import {
    getSubtitleDelayStepMultiplier,
    snapSubtitleDelay,
    SUBTITLES_DELAY_REPEAT_DELAY_MS,
    SUBTITLES_DELAY_REPEAT_INTERVAL_MS,
    SUBTITLES_DELAY_STEP_MS,
} from './subtitleDelay';

const withFallbackLabels = (tracks?: SubtitleTrack[] | null): SubtitleTrack[] => {
    if (!Array.isArray(tracks)) {
        return [];
    }

    return normalizeSubtitleTracks(tracks, languages.find).map((track: SubtitleTrack) => ({
        ...track,
        label: track.label || track.url || '',
    }));
};

const findTrackById = (tracks: SubtitleTrack[], id?: string | null) => {
    if (!id) {
        return undefined;
    }

    return tracks.find((track) => track.id === id);
};

const normalizeLanguage = (language?: string | null): string | undefined => normalizeSubtitleLanguage(language, languages.find);

const getTrackStateId = (track: SubtitleTrack, localIdentities?: ReadonlyMap<string, string>) => {
    return track.local ? localIdentities?.get(track.id) : track.id;
};

const findTrackByLanguage = (tracks: SubtitleTrack[], language?: string | null) => {
    const languageCode = normalizeLanguage(language);
    if (!languageCode) {
        return undefined;
    }

    return tracks.find((track) => normalizeLanguage(track.lang) === languageCode);
};

type SubtitleCandidate = {
    source: SubtitleSource,
    id?: string,
    language?: string,
};

type ResolvedSubtitleCandidate = {
    source: SubtitleSource,
    rank: number,
    track: SubtitleTrack,
};

type SubtitleDelayHold = {
    direction: number,
    key: string,
    repeated: boolean,
    startedAt: number,
    stream: unknown,
    value: number,
};

type LocalSubtitleImport = {
    stream: unknown,
    revision: number,
    filename: string,
    identity?: string,
};

const candidateMatchesTrack = (
    candidate: SubtitleCandidate,
    source: SubtitleSource,
    track: SubtitleTrack,
    localIdentities?: ReadonlyMap<string, string>,
) => {
    if (candidate.source !== source || (candidate.id && candidate.id !== getTrackStateId(track, localIdentities))) {
        return false;
    }

    return !candidate.language || normalizeLanguage(track.lang) === candidate.language;
};

const resolveCandidate = (
    candidate: SubtitleCandidate,
    subtitlesTracks: SubtitleTrack[],
    extraSubtitlesTracks: SubtitleTrack[],
    localIdentities?: ReadonlyMap<string, string>,
) => {
    const tracks = candidate.source === 'embedded' ? subtitlesTracks : extraSubtitlesTracks;
    const track = candidate.id ?
        tracks.find((track) => getTrackStateId(track, localIdentities) === candidate.id)
        :
        findTrackByLanguage(tracks, candidate.language);

    return track && (!candidate.language || normalizeLanguage(track.lang) === candidate.language) ?
        track
        :
        undefined;
};

const buildCandidates = (
    savedTrack: SubtitlesTrackState | null | undefined,
    subtitlesEnabled: boolean | undefined,
    globalLanguage: string | null,
    interfaceLanguage?: string,
) => {
    const candidates: SubtitleCandidate[] = [];
    const languagesOrder: string[] = [];
    const savedLanguage = normalizeLanguage(savedTrack?.language);
    const savedSource: SubtitleSource | undefined = savedTrack ?
        (savedTrack.embedded ? 'embedded' : 'external')
        :
        undefined;
    const sources: SubtitleSource[] = savedSource === 'external' ?
        ['external', 'embedded']
        :
        ['embedded', 'external'];

    const addLanguage = (language?: string) => {
        // "local" marks a file source; it cannot identify another file to use.
        if (language && language !== 'local' && !languagesOrder.includes(language)) {
            languagesOrder.push(language);
        }
    };

    if (savedSource && savedTrack?.id) {
        candidates.push({
            source: savedSource,
            id: savedTrack.id,
            ...(savedLanguage ? { language: savedLanguage } : {}),
        });
    }

    addLanguage(savedLanguage);
    addLanguage(normalizeLanguage(globalLanguage));
    if (subtitlesEnabled) {
        addLanguage(normalizeLanguage(interfaceLanguage));
        addLanguage(normalizeLanguage(CONSTANTS.DEFAULT_SUBTITLES_LANGUAGE));
    }

    // Keep language ahead of source so the selected language can cross source types.
    languagesOrder.forEach((language) => {
        sources.forEach((source) => candidates.push({ source, language }));
    });

    return candidates;
};

const resolveBestCandidate = (
    candidates: SubtitleCandidate[],
    subtitlesTracks: SubtitleTrack[],
    extraSubtitlesTracks: SubtitleTrack[],
    localIdentities?: ReadonlyMap<string, string>,
): ResolvedSubtitleCandidate | undefined => {
    for (let rank = 0; rank < candidates.length; rank++) {
        const candidate = candidates[rank];
        const track = resolveCandidate(candidate, subtitlesTracks, extraSubtitlesTracks, localIdentities);
        if (track) {
            return { source: candidate.source, rank, track };
        }
    }

    return undefined;
};

const findCandidateRank = (
    candidates: SubtitleCandidate[],
    source: SubtitleSource,
    track: SubtitleTrack,
    localIdentities?: ReadonlyMap<string, string>,
) => {
    return candidates.findIndex((candidate) => candidateMatchesTrack(candidate, source, track, localIdentities));
};

const useSubtitles = ({
    player,
    video,
    settings,
    streamStateChanged,
    subtitleSwitch,
    menusOpen,
    closeMenus,
    closeSubtitlesMenu,
    toggleSubtitlesMenu,
}: UseSubtitlesArgs): UseSubtitlesResult => {
    const { t } = useTranslation();
    const { setSubtitlesTrack, setExtraSubtitlesTrack, setSubtitlesDelay, setSubtitlesSize, setSubtitlesOffset } = video;
    const toast = useToast();
    const subtitleSuccessToastId = useRef<number | null>(null);
    const clearSubtitleSuccessToast = useCallback(() => {
        const id = subtitleSuccessToastId.current;
        subtitleSuccessToastId.current = null;
        if (id !== null) toast.remove(id);
    }, [toast]);
    const showSubtitleSuccess = useCallback((message: string) => {
        clearSubtitleSuccessToast();
        subtitleSuccessToastId.current = toast.show({
            type: 'success',
            title: t('PLAYER_SUBTITLES_LOADED'),
            message,
            timeout: 3000,
        });
    }, [clearSubtitleSuccessToast, t, toast]);
    const { read: readLocalFile } = useFileDrop();
    const accountId = getActiveAccountId();
    const videoRef = useRef(video);
    const playerRef = useRef(player);
    const settingsRef = useRef(settings);
    const trackSelectionLocked = useRef(false);
    const appliedTrack = useRef<{ id: string, source: SubtitleSource } | null>(null);
    const selectionRevision = useRef(0);
    const session = useMemo(() => ({ accountId, stream: video.state.stream, selected: player.selected, owner: video.state.streamSelection }),
        [accountId, video.state.stream, player.selected, video.state.streamSelection]);
    const sessionRef = useRef<typeof session | null>(null);
    const stateChangedRef = useRef(streamStateChanged);
    const active = useRef(false);
    const explicitlyOff = useRef(false);
    const switchPreference = useRef<{ scope: SubtitleSwitch, owner: typeof session.owner, choice: SubtitleSwitchPreference } | null>(null);
    const pendingLocalImport = useRef<LocalSubtitleImport | null>(null);
    const localTrackIdentities = useRef(new Map<string, string>());
    const subtitleDelayHold = useRef<SubtitleDelayHold | null>(null);
    const subtitleDelayInterval = useInterval(SUBTITLES_DELAY_REPEAT_INTERVAL_MS);
    const subtitleDelayTimeout = useTimeout(SUBTITLES_DELAY_REPEAT_DELAY_MS);

    // Only committed renders may replace the controller or invalidate a source.
    // In particular, suspended renders must not steal a pending file import.
    useLayoutEffect(() => {
        if (sessionRef.current?.stream !== session.stream || sessionRef.current?.accountId !== session.accountId) {
            trackSelectionLocked.current = false;
            explicitlyOff.current = false;
            appliedTrack.current = null;
            localTrackIdentities.current.clear();
        }
        if (sessionRef.current !== session) {
            clearSubtitleSuccessToast();
            selectionRevision.current += 1;
            pendingLocalImport.current = null;
        }
        sessionRef.current = session;
        videoRef.current = video;
        playerRef.current = player;
        settingsRef.current = settings;
        stateChangedRef.current = streamStateChanged;
        const carried = switchPreference.current;
        if (carried && (carried.scope !== subtitleSwitch || carried.owner !== session.selected)) switchPreference.current = null;
        if (subtitleSwitch?.token && session.stream !== null && session.owner && session.owner === session.selected
            && !switchPreference.current) {
            const choice = subtitleSourceHandoff.consume(subtitleSwitch.token, subtitleSwitch) as SubtitleSwitchPreference | null;
            if (choice) switchPreference.current = { scope: subtitleSwitch, owner: session.owner, choice };
        }
    }, [session, video, player, settings, streamStateChanged, subtitleSwitch, clearSubtitleSuccessToast]);
    useLayoutEffect(() => {
        active.current = true;
        return () => {
            active.current = false;
            clearSubtitleSuccessToast();
            selectionRevision.current += 1;
            pendingLocalImport.current = null;
        };
    }, [clearSubtitleSuccessToast]);
    const isCurrentSession = useCallback(() => active.current && session.stream !== null && sessionRef.current === session
        && session.accountId === getActiveAccountId()
        && Boolean(session.owner) && session.owner === session.selected, [session]);

    const getSubtitleSwitchPreference = useCallback((): SubtitleSwitchPreference | null => {
        if (!isCurrentSession()) return null;
        const current = videoRef.current.state;
        const carried = switchPreference.current?.choice;
        if (explicitlyOff.current) return { mode: 'off' };
        if (carried) return carried;
        if (playerRef.current.streamState?.subtitlesEnabled === false) return { mode: 'off' };
        const track = findTrackById(current.subtitlesTracks, current.selectedSubtitlesTrackId)
            ?? findTrackById(current.extraSubtitlesTracks, current.selectedExtraSubtitlesTrackId);
        if (track?.local) return { mode: 'off' };
        const language = normalizeLanguage(track?.lang);
        return language && /^[a-z]{3}$/.test(language) ? { mode: 'language', language } : null;
    }, [isCurrentSession]);

    const streamSubtitles = useMemo(() => {
        return withFallbackLabels(player.selected?.stream.subtitles);
    }, [player.selected]);

    const externalSubtitles = useMemo(() => {
        return withFallbackLabels(player.subtitles);
    }, [player.subtitles]);

    const allTracks = useMemo(() => {
        return video.state.subtitlesTracks.concat(video.state.extraSubtitlesTracks);
    }, [video.state.subtitlesTracks, video.state.extraSubtitlesTracks]);

    const hasTracks = allTracks.length > 0;
    const canImportLocalSubtitles = Boolean(video.state.stream !== null && video.state.streamSelection
        && video.state.streamSelection === player.selected && video.state.manifest?.commands?.includes('addLocalSubtitles'));
    const hasMenu = hasTracks || canImportLocalSubtitles;
    const applySubtitleStyle = useCallback(() => {
        const currentSettings = settingsRef.current;
        const currentVideo = videoRef.current;

        currentVideo.setSubtitlesSize(currentSettings.subtitlesSize);
        currentVideo.setSubtitlesOffset(currentSettings.subtitlesOffset);
        currentVideo.setSubtitlesTextColor(currentSettings.subtitlesTextColor);
        currentVideo.setSubtitlesBackgroundColor(currentSettings.subtitlesBackgroundColor);
        currentVideo.setSubtitlesOutlineColor(currentSettings.subtitlesOutlineColor);
    }, []);

    const rememberTrack = useCallback((track: SubtitleTrack, embedded: boolean) => {
        if (!isCurrentSession()) return;
        const id = getTrackStateId(track, localTrackIdentities.current);
        if (!id) return;
        const saved = playerRef.current.streamState;
        const sameTrack = saved?.subtitleTrack?.id === id && saved.subtitleTrack.embedded === embedded;
        stateChangedRef.current({
            subtitleTrack: {
                id,
                embedded,
                language: track.lang,
            },
            subtitlesEnabled: true,
            // A correction belongs to this subtitle file, not another release/language.
            ...(!sameTrack && Number.isFinite(saved?.subtitleDelay) ? { subtitleDelay: 0 } : {}),
        });
    }, [isCurrentSession]);

    const disableSubtitles = useCallback(() => {
        if (!isCurrentSession()) return;
        clearSubtitleSuccessToast();
        selectionRevision.current += 1;
        pendingLocalImport.current = null;
        trackSelectionLocked.current = true;
        explicitlyOff.current = true;
        switchPreference.current = null;
        appliedTrack.current = null;
        videoRef.current.setSubtitlesTrack(null);
        videoRef.current.setExtraSubtitlesTrack(null);
        stateChangedRef.current({ subtitlesEnabled: false });
    }, [isCurrentSession, clearSubtitleSuccessToast]);

    const selectEmbeddedTrack = useCallback((track: SubtitleTrack | null) => {
        if (!isCurrentSession()) return;
        if (!track) {
            disableSubtitles();
            return;
        }

        const currentTrack = findTrackById(videoRef.current.state.subtitlesTracks, track.id);
        if (!currentTrack) return;
        clearSubtitleSuccessToast();
        trackSelectionLocked.current = true;
        explicitlyOff.current = false;
        switchPreference.current = null;
        appliedTrack.current = { id: currentTrack.id, source: 'embedded' };
        selectionRevision.current += 1;
        pendingLocalImport.current = null;
        videoRef.current.setSubtitlesTrack(currentTrack.id);
        rememberTrack(currentTrack, true);
    }, [isCurrentSession, disableSubtitles, rememberTrack, clearSubtitleSuccessToast]);

    const applyExtraTrack = useCallback((track: SubtitleTrack) => {
        if (!isCurrentSession()) return;
        clearSubtitleSuccessToast();
        trackSelectionLocked.current = true;
        explicitlyOff.current = false;
        switchPreference.current = null;
        appliedTrack.current = { id: track.id, source: 'external' };
        selectionRevision.current += 1;
        pendingLocalImport.current = null;
        videoRef.current.setExtraSubtitlesTrack(track.id);
        // Persist only after the runtime confirms valid cues were loaded.
        // An invalid local replacement may leave the previous track active.
    }, [isCurrentSession, clearSubtitleSuccessToast]);

    const selectExtraTrack = useCallback((track: SubtitleTrack | null) => {
        if (!isCurrentSession()) return;
        if (!track) {
            disableSubtitles();
            return;
        }
        const currentTrack = findTrackById(videoRef.current.state.extraSubtitlesTracks, track.id);
        if (currentTrack) applyExtraTrack(currentTrack);
    }, [isCurrentSession, disableSubtitles, applyExtraTrack]);

    const displayedFailure = video.state.extraSubtitlesLoadState;
    const retryStream = video.state.stream;
    const retryExtraTrack = useCallback(() => {
        if (!isCurrentSession()) return;
        const failed = videoRef.current.state.extraSubtitlesLoadState;
        if (failed?.status === 'failed' && failed === displayedFailure && videoRef.current.state.stream === retryStream) {
            selectionRevision.current += 1;
            pendingLocalImport.current = null;
            trackSelectionLocked.current = true;
            appliedTrack.current = { id: failed.id, source: 'external' };
            videoRef.current.retryExtraSubtitlesTrack(failed.id, failed.requestId);
        }
    }, [displayedFailure, retryStream, isCurrentSession]);

    const changeDelay = useCallback((delay: number) => {
        if (!isCurrentSession()) return;
        videoRef.current.setSubtitlesDelay(delay);
        stateChangedRef.current({ subtitleDelay: delay });
    }, [isCurrentSession]);

    const finishSubtitleDelayHold = useCallback((applyStep: boolean) => {
        const hold = subtitleDelayHold.current;
        subtitleDelayInterval.cancel();
        subtitleDelayTimeout.cancel();
        subtitleDelayHold.current = null;

        if (applyStep && hold && !hold.repeated) {
            const delay = hold.value + hold.direction * SUBTITLES_DELAY_STEP_MS;
            changeDelay(snapSubtitleDelay(delay, hold.direction));
        }
    }, [changeDelay, subtitleDelayInterval, subtitleDelayTimeout]);

    useLayoutEffect(() => () => finishSubtitleDelayHold(false), [finishSubtitleDelayHold]);

    const startSubtitleDelayHold = useCallback((combo: number, key: string, repeat: boolean) => {
        if (!isCurrentSession() || repeat || subtitleDelayHold.current) return;

        const hold = {
            direction: combo === 1 ? 1 : -1,
            key: key.toUpperCase(),
            repeated: false,
            startedAt: performance.now(),
            stream: videoRef.current.state.stream,
            value: videoRef.current.state.extraSubtitlesDelay ?? 0,
        };
        subtitleDelayHold.current = hold;

        subtitleDelayTimeout.start(() => subtitleDelayInterval.start(() => {
            if (subtitleDelayHold.current !== hold) return;
            if (videoRef.current.state.stream !== hold.stream) {
                finishSubtitleDelayHold(false);
                return;
            }

            hold.repeated = true;
            const multiplier = getSubtitleDelayStepMultiplier(performance.now() - hold.startedAt);
            const delay = hold.value + hold.direction * SUBTITLES_DELAY_STEP_MS * multiplier;
            hold.value = snapSubtitleDelay(delay, hold.direction);
            changeDelay(hold.value);
        }));
    }, [changeDelay, finishSubtitleDelayHold, isCurrentSession, subtitleDelayInterval, subtitleDelayTimeout]);

    useEffect(() => {
        const onKeyUp = (event: KeyboardEvent) => {
            const key = subtitleDelayHold.current?.key;
            if (!key) return;

            const keys = getKeyboardShortcutKeys(event);
            if (keys.includes(`Key${key}`) || keys.includes(key)) {
                finishSubtitleDelayHold(true);
            }
        };
        const onBlur = () => finishSubtitleDelayHold(false);

        document.addEventListener('keyup', onKeyUp);
        window.addEventListener('blur', onBlur);
        return () => {
            document.removeEventListener('keyup', onKeyUp);
            window.removeEventListener('blur', onBlur);
        };
    }, [finishSubtitleDelayHold]);

    useEffect(() => {
        if (menusOpen) finishSubtitleDelayHold(false);
    }, [finishSubtitleDelayHold, menusOpen]);

    const changeSize = useCallback((size: number) => {
        if (!isCurrentSession()) return;
        videoRef.current.setSubtitlesSize(size);
        stateChangedRef.current({ subtitleSize: size });
    }, [isCurrentSession]);

    const updateSize = useCallback((delta: number) => {
        const sizes = CONSTANTS.SUBTITLES_SIZES as number[];
        const sizeIndex = sizes.indexOf(video.state.subtitlesSize ?? -1);
        const nextIndex = Math.max(0, Math.min(sizes.length - 1, sizeIndex + delta));

        changeSize(sizes[nextIndex]);
    }, [changeSize, video.state.subtitlesSize]);

    const changeOffset = useCallback((offset: number) => {
        if (!isCurrentSession()) return;
        videoRef.current.setSubtitlesOffset(offset);
        stateChangedRef.current({ subtitleOffset: offset });
    }, [isCurrentSession]);

    const reportLocalFileError = useCallback((reason: 'too-large' | 'read-failed' | 'unsupported') => {
        toast.show({
            type: 'error', title: t('ERROR'), timeout: 5000,
            message: reason === 'too-large'
                ? 'The subtitle file must be 2 MiB or smaller.'
                : reason === 'unsupported' ? 'Choose an SRT or WebVTT subtitle file.'
                    : 'The subtitle file could not be read. Try choosing it again.',
        });
    }, [t, toast]);

    const onSubtitlesDrop = useCallback(async (file: File, buffer: ArrayBuffer) => {
        if (!isCurrentSession()) return;
        const pending: LocalSubtitleImport = { stream: videoRef.current.state.stream, revision: ++selectionRevision.current, filename: file.name };
        pendingLocalImport.current = pending;
        try {
            const prepared = prepareLocalSubtitleBuffer(buffer, settingsRef.current.subtitlesLanguage, languages.find);
            pending.identity = await createLocalSubtitleIdentity(prepared, globalThis.crypto);
            if (!isCurrentSession() || pendingLocalImport.current !== pending
                || pending.revision !== selectionRevision.current || pending.stream !== videoRef.current.state.stream) return;
            // The pinned video engine emits trackAdded synchronously for this
            // command. Do not let unrelated/late local events select a track.
            videoRef.current.addLocalSubtitles(file.name, prepared);
        } catch {
            // FileDrop invokes listeners without awaiting them. Handle failures
            // here so asynchronous preparation/import cannot reject unobserved.
            if (isCurrentSession() && pendingLocalImport.current === pending
                && pending.revision === selectionRevision.current) reportLocalFileError('read-failed');
        } finally {
            if (pendingLocalImport.current === pending) pendingLocalImport.current = null;
        }
    }, [isCurrentSession, reportLocalFileError]);

    const localFileOptions = useMemo(() => ({
        maxBytes: MAX_LOCAL_SUBTITLE_BYTES,
        captureReadGuard: () => {
            // A newer file read owns the next import even while its bytes are
            // still pending. Typed subscriptions share this same cancellation.
            if (pendingLocalImport.current) {
                selectionRevision.current += 1;
                pendingLocalImport.current = null;
            }
            const owner = sessionRef.current;
            const revision = selectionRevision.current;
            return () => active.current && owner !== null && owner.stream !== null && Boolean(owner.owner) && owner.owner === owner.selected
                && sessionRef.current === owner && owner.accountId === getActiveAccountId() && selectionRevision.current === revision;
        },
        onError: reportLocalFileError,
    }), [reportLocalFileError]);
    useFileDropListener(CONSTANTS.SUPPORTED_LOCAL_SUBTITLES, onSubtitlesDrop, localFileOptions);
    const onLocalSubtitleFileSelected = useCallback(async (file: File) => {
        // The menu retains this callback when the native chooser opens. A source
        // or account change while it is open must never import into the new owner.
        if (!canImportLocalSubtitles || !isCurrentSession()) return;
        const accepted = await readLocalFile(file, onSubtitlesDrop);
        if (accepted === false && isCurrentSession()) reportLocalFileError('unsupported');
    }, [canImportLocalSubtitles, isCurrentSession, readLocalFile, onSubtitlesDrop, reportLocalFileError]);

    useEffect(() => {
        if (isCurrentSession()) {
            videoRef.current.addExtraSubtitlesTracks(externalSubtitles);
        }
    }, [externalSubtitles, isCurrentSession]);

    useEffect(() => {
        if (!isCurrentSession() || trackSelectionLocked.current) {
            return;
        }

        const carried = switchPreference.current?.choice;
        const subtitlesEnabled = carried ? carried.mode === 'language' : player.streamState?.subtitlesEnabled;

        if (subtitlesEnabled === false || (!subtitlesEnabled && settings.subtitlesLanguage === null)) {
            if (video.state.selectedSubtitlesTrackId !== null ||
                video.state.selectedExtraSubtitlesTrackId !== null) {
                setSubtitlesTrack(null);
                setExtraSubtitlesTrack(null);
            }
            appliedTrack.current = null;
            return;
        }

        const candidates: SubtitleCandidate[] = carried?.mode === 'language'
            ? [{ source: 'embedded', language: carried.language }, { source: 'external', language: carried.language }]
            : buildCandidates(player.streamState?.subtitleTrack, subtitlesEnabled, settings.subtitlesLanguage, settings.interfaceLanguage);
        const bestCandidate = resolveBestCandidate(
            candidates,
            video.state.subtitlesTracks,
            carried ? video.state.extraSubtitlesTracks.filter((track) => !track.local) : video.state.extraSubtitlesTracks,
            localTrackIdentities.current,
        );
        const selectedSource = video.state.selectedSubtitlesTrackId !== null ?
            'embedded'
            :
            video.state.selectedExtraSubtitlesTrackId !== null ?
                'external'
                :
                undefined;
        const selectedTrack = selectedSource === 'embedded' ?
            findTrackById(video.state.subtitlesTracks, video.state.selectedSubtitlesTrackId)
            :
            selectedSource === 'external' ?
                findTrackById(video.state.extraSubtitlesTracks, video.state.selectedExtraSubtitlesTrackId)
                :
                undefined;

        if (!bestCandidate) {
            if (subtitlesEnabled && selectedTrack) {
                setSubtitlesTrack(null);
                setExtraSubtitlesTrack(null);
            }
            appliedTrack.current = null;
            return;
        }

        const selectedRank = selectedTrack && selectedSource ?
            findCandidateRank(candidates, selectedSource, selectedTrack, localTrackIdentities.current)
            :
            -1;
        const trackToApply: Pick<ResolvedSubtitleCandidate, 'source' | 'track'> = selectedRank === bestCandidate.rank && selectedTrack && selectedSource ?
            { source: selectedSource, track: selectedTrack }
            :
            bestCandidate;

        // Reapply once per stream even if the controller already reports the same track.
        if (appliedTrack.current?.id === trackToApply.track.id &&
            appliedTrack.current.source === trackToApply.source) {
            return;
        }

        if (trackToApply.source === 'embedded') {
            setSubtitlesTrack(trackToApply.track.id);
        } else {
            setExtraSubtitlesTrack(trackToApply.track.id);
        }

        const delay = player.streamState?.subtitleDelay;
        // Selecting an external track resets its delay in stremio-video.
        if (trackToApply.source === 'external' && video.state.selectedExtraSubtitlesTrackId === trackToApply.track.id && typeof delay === 'number') {
            setSubtitlesDelay(delay);
        }
        appliedTrack.current = {
            id: trackToApply.track.id,
            source: trackToApply.source,
        };
    }, [
        isCurrentSession,
        player.streamState,
        settings.subtitlesLanguage,
        settings.interfaceLanguage,
        setSubtitlesTrack,
        setExtraSubtitlesTrack,
        setSubtitlesDelay,
        video.state.extraSubtitlesTracks,
        video.state.selectedExtraSubtitlesTrackId,
        video.state.selectedSubtitlesTrackId,
        video.state.stream,
        video.state.subtitlesTracks,
    ]);

    useEffect(() => {
        if (!isCurrentSession()) {
            return;
        }

        const delay = player.streamState?.subtitleDelay;
        if (typeof delay === 'number') {
            setSubtitlesDelay(delay);
        }

        const size = player.streamState?.subtitleSize;
        if (typeof size === 'number') {
            setSubtitlesSize(size);
        }

        const offset = player.streamState?.subtitleOffset;
        if (typeof offset === 'number') {
            setSubtitlesOffset(offset);
        }
    }, [isCurrentSession, player.streamState, video.state.stream, setSubtitlesDelay, setSubtitlesSize, setSubtitlesOffset]);

    useEffect(() => {
        if (!hasMenu) {
            closeSubtitlesMenu();
        }
    }, [closeSubtitlesMenu, hasMenu]);

    useEffect(() => {
        const onExtraSubtitlesTrackLoaded = (track: SubtitleTrack) => {
            if (!isCurrentSession()) return;
            const carried = switchPreference.current?.choice;
            if (explicitlyOff.current || carried?.mode === 'off'
                || (carried?.mode === 'language' && (track.local || normalizeLanguage(track.lang) !== carried.language))) return;
            const saved = playerRef.current.streamState;
            const sameTrack = saved?.subtitleTrack?.id === getTrackStateId(track, localTrackIdentities.current)
                && saved?.subtitleTrack?.embedded === false;
            // Loading commits asynchronously and resets the renderer's delay. Restore
            // only this exact saved track, immediately after that reset.
            videoRef.current.setSubtitlesDelay(sameTrack && typeof saved?.subtitleDelay === 'number'
                && Number.isFinite(saved.subtitleDelay) ? saved.subtitleDelay : 0);
            rememberTrack(track, false);
            // Local file import needs explicit confirmation; routine track selection
            // is already shown in the menu and must not cover authored subtitle cues.
            if (track.local) showSubtitleSuccess(t('PLAYER_SUBTITLES_LOADED_LOCAL'));
        };

        const onExtraSubtitlesTrackAdded = (track: SubtitleTrack) => {
            const pending = pendingLocalImport.current;
            if (track.local && pending && pending.stream === videoRef.current.state.stream
                && pending.revision === selectionRevision.current && pending.identity && track.label === pending.filename) {
                // This event precedes the engine's React track-list update.
                // Only the matching synchronous import can use its supplied track.
                localTrackIdentities.current.set(track.id, pending.identity);
                applyExtraTrack(track);
            }
        };

        video.events.on('extraSubtitlesTrackLoaded', onExtraSubtitlesTrackLoaded);
        video.events.on('extraSubtitlesTrackAdded', onExtraSubtitlesTrackAdded);
        video.events.on('implementationChanged', applySubtitleStyle);

        return () => {
            video.events.off('extraSubtitlesTrackLoaded', onExtraSubtitlesTrackLoaded);
            video.events.off('extraSubtitlesTrackAdded', onExtraSubtitlesTrackAdded);
            video.events.off('implementationChanged', applySubtitleStyle);
        };
    }, [applySubtitleStyle, rememberTrack, applyExtraTrack, isCurrentSession, showSubtitleSuccess, t, video.events]);

    useShortcut('subtitlesDelay', startSubtitleDelayHold, !menusOpen);

    useShortcut('subtitlesSize', useCallback((combo) => {
        updateSize(combo === 1 ? 1 : -1);
    }, [updateSize]), !menusOpen);

    useShortcut('toggleSubtitles', useCallback(() => {
        if (!isCurrentSession()) return;
        const subtitlesEnabled = video.state.selectedSubtitlesTrackId !== null ||
            video.state.selectedExtraSubtitlesTrackId !== null;

        if (subtitlesEnabled) {
            disableSubtitles();
            return;
        }

        const candidates = buildCandidates(player.streamState?.subtitleTrack, true, settings.subtitlesLanguage, settings.interfaceLanguage);
        const bestCandidate = resolveBestCandidate(
            candidates,
            video.state.subtitlesTracks,
            video.state.extraSubtitlesTracks,
            localTrackIdentities.current,
        );
        if (!bestCandidate) {
            explicitlyOff.current = false;
            switchPreference.current = null;
            trackSelectionLocked.current = false;
            appliedTrack.current = null;
            stateChangedRef.current({ subtitlesEnabled: true });
            return;
        }

        if (bestCandidate.source === 'embedded') {
            selectEmbeddedTrack(bestCandidate.track);
        } else {
            selectExtraTrack(bestCandidate.track);
        }
    }, [
        isCurrentSession,
        disableSubtitles,
        player.streamState,
        selectEmbeddedTrack,
        selectExtraTrack,
        settings.subtitlesLanguage,
        settings.interfaceLanguage,
        video.state.extraSubtitlesTracks,
        video.state.selectedExtraSubtitlesTrackId,
        video.state.selectedSubtitlesTrackId,
        video.state.subtitlesTracks,
    ]), !menusOpen);

    useShortcut('subtitlesMenu', useCallback(() => {
        closeMenus();
        if (hasMenu) {
            toggleSubtitlesMenu();
        }
    }, [closeMenus, hasMenu, toggleSubtitlesMenu]));

    const menuProps = useMemo(() => ({
        onLocalSubtitleFileSelected: canImportLocalSubtitles ? onLocalSubtitleFileSelected : undefined,
        subtitlesLanguage: settings.subtitlesLanguage,
        interfaceLanguage: settings.interfaceLanguage,
        subtitlesTracks: video.state.subtitlesTracks,
        selectedSubtitlesTrackId: video.state.selectedSubtitlesTrackId,
        subtitlesOffset: video.state.subtitlesOffset,
        subtitlesSize: video.state.subtitlesSize,
        extraSubtitlesTracks: video.state.extraSubtitlesTracks,
        selectedExtraSubtitlesTrackId: video.state.selectedExtraSubtitlesTrackId,
        extraSubtitlesLoadState: video.state.extraSubtitlesLoadState,
        onRetryExtraSubtitles: retryExtraTrack,
        extraSubtitlesOffset: video.state.extraSubtitlesOffset,
        extraSubtitlesDelay: video.state.extraSubtitlesDelay,
        extraSubtitlesSize: video.state.extraSubtitlesSize,
        assSubtitlesStylingActive: video.state.assSubtitlesStylingActive,
        onSubtitlesTrackSelected: selectEmbeddedTrack,
        onExtraSubtitlesTrackSelected: selectExtraTrack,
        onSubtitlesOffsetChanged: changeOffset,
        onSubtitlesSizeChanged: changeSize,
        onExtraSubtitlesOffsetChanged: changeOffset,
        onExtraSubtitlesDelayChanged: changeDelay,
        onExtraSubtitlesSizeChanged: changeSize,
    }), [
        canImportLocalSubtitles,
        onLocalSubtitleFileSelected,
        changeDelay,
        changeOffset,
        changeSize,
        selectEmbeddedTrack,
        selectExtraTrack,
        retryExtraTrack,
        video.state.extraSubtitlesLoadState,
        settings.interfaceLanguage,
        settings.subtitlesLanguage,
        video.state.extraSubtitlesDelay,
        video.state.extraSubtitlesOffset,
        video.state.extraSubtitlesSize,
        video.state.extraSubtitlesTracks,
        video.state.assSubtitlesStylingActive,
        video.state.selectedExtraSubtitlesTrackId,
        video.state.selectedSubtitlesTrackId,
        video.state.subtitlesOffset,
        video.state.subtitlesSize,
        video.state.subtitlesTracks,
    ]);

    return {
        getSubtitleSwitchPreference,
        canImportLocalSubtitles,
        streamSubtitles,
        allSubtitleTracks: allTracks,
        extraSubtitleTracks: video.state.extraSubtitlesTracks,
        selectedExtraSubtitleTrackId: video.state.selectedExtraSubtitlesTrackId,
        subtitlesMenuProps: menuProps,
    };
};

export { buildCandidates, resolveBestCandidate };
export default useSubtitles;
