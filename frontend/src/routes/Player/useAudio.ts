// Copyright (C) 2017-2026 Smart code 203358507

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { languages } from 'stremio/common';

type Args = {
    player: Player,
    video: {
        state: {
            stream: unknown | null,
            streamSelection: Player['selected'],
            audioTracks: AudioTrack[],
            selectedAudioTrackId: string | null,
        },
        setAudioTrack: (id: string) => void,
    },
    settings: Settings,
    streamStateChanged: (state: Partial<StreamState>) => void,
};

const normalizeLanguage = (language?: string | null) => {
    if (typeof language !== 'string') {
        return undefined;
    }

    const value = language.trim().replace(/_/g, '-');
    const exact = languages.find(value) ?? languages.find(value.toLowerCase());
    if (exact) return exact.code;

    // Validate the whole tag before dropping extensions/regions. Keep explicit
    // script and regional mappings (zh-Hant, pt-BR) ahead of the base language.
    try {
        const locale = new Intl.Locale(value);
        const candidates = [
            locale.baseName,
            locale.script ? `${locale.language}-${locale.script}` : undefined,
            locale.region ? `${locale.language}-${locale.region}` : undefined,
            locale.language,
        ];
        for (const candidate of candidates) {
            const language = candidate ? languages.find(candidate) : undefined;
            if (language) return language.code;
        }
    } catch {
        return undefined;
    }
    return undefined;
};

const findPreferredTrack = (
    tracks: AudioTrack[],
    selectedId: string | null,
    savedTrack: AudioTrackState | undefined,
    globalLanguage: string | null,
) => {
    const preferredLanguage = normalizeLanguage(savedTrack?.language);
    const saved = tracks.find((track) => track.id === savedTrack?.id);

    if (saved && (!preferredLanguage || normalizeLanguage(saved.lang) === preferredLanguage)) {
        return saved;
    }

    const selected = tracks.find((track) => track.id === selectedId);
    const languageOrder = [preferredLanguage, normalizeLanguage(globalLanguage)];
    for (const language of languageOrder) {
        if (!language) {
            continue;
        }

        const track = selected && normalizeLanguage(selected.lang) === language ?
            selected
            :
            tracks.find((track) => normalizeLanguage(track.lang) === language);
        if (track) {
            return track;
        }
    }

    return undefined;
};

const useAudio = ({ player, video, settings, streamStateChanged }: Args) => {
    const session = useMemo(() => ({ stream: video.state.stream, selected: player.selected, owner: video.state.streamSelection }),
        [video.state.stream, player.selected, video.state.streamSelection]);
    const videoRef = useRef(video);
    const stateChangedRef = useRef(streamStateChanged);
    const sessionRef = useRef<typeof session | null>(null);
    const active = useRef(false);
    const trackSelectionLocked = useRef(false);
    const appliedTrack = useRef<string | null>(null);

    // Publish controller/session state only after commit. A suspended or aborted
    // render must not invalidate the visible source's callback or manual choice.
    useLayoutEffect(() => {
        if (sessionRef.current?.stream !== session.stream || sessionRef.current?.owner !== session.owner) {
            trackSelectionLocked.current = false;
            appliedTrack.current = null;
        }
        sessionRef.current = session;
        videoRef.current = video;
        stateChangedRef.current = streamStateChanged;
    }, [session, video, streamStateChanged]);

    useLayoutEffect(() => {
        active.current = true;
        return () => {
            // Suspense may hide/reveal this committed source. Disable callbacks
            // while inactive without forgetting its existing manual selection.
            active.current = false;
        };
    }, []);
    // Core selection can change before Player's passive unload/load. The loaded
    // stream must belong to that exact selection before controls or preferences
    // may act. This is local request ownership, not remote event provenance.
    const isCurrentSession = useCallback(() => active.current && session.stream !== null && sessionRef.current === session
        && Boolean(session.owner) && session.owner === session.selected, [session]);

    const selectTrack = useCallback((id: string) => {
        const currentVideo = videoRef.current;
        // A retained menu callback must not change a replacement/unloaded source,
        // whose backend may reuse the same track IDs for different languages.
        if (!isCurrentSession()) {
            return;
        }
        const track = currentVideo.state.audioTracks.find((track) => track.id === id);
        if (!track) {
            return;
        }

        const language = normalizeLanguage(track.lang);
        trackSelectionLocked.current = true;
        appliedTrack.current = id;
        currentVideo.setAudioTrack(id);
        stateChangedRef.current({ audioTrack: { id, ...(language ? { language } : {}) } });
    }, [isCurrentSession]);

    useEffect(() => {
        if (!isCurrentSession() || trackSelectionLocked.current) {
            return;
        }

        const track = findPreferredTrack(
            video.state.audioTracks,
            video.state.selectedAudioTrackId,
            player.streamState?.audioTrack,
            settings.audioLanguage,
        );
        if (!track) {
            appliedTrack.current = null;
            return;
        }

        if (appliedTrack.current === track.id) {
            return;
        }

        videoRef.current.setAudioTrack(track.id);
        appliedTrack.current = track.id;
    }, [
        isCurrentSession,
        player.streamState,
        settings.audioLanguage,
        video.state.audioTracks,
        video.state.selectedAudioTrackId,
        video.state.stream,
    ]);

    return selectTrack;
};

export default useAudio;
