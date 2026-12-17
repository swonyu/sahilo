// Copyright (C) 2017-2026 Smart code 203358507

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { matchRoutes } from 'react-router';
import { PLAYER_PATH } from '../../router/getBackFallback';
import { useModelState, useProfile } from 'stremio/common';
import type { PrimaryAction } from './Actions';
import useStreamPlay from './Streams/useStreamPlay';
import useEpisodeNavigation from './useEpisodeNavigation';
import { getEpisodeLabel, getMinutesLeft } from './format';

type ContinueWatchingPreview = {
    items: { _id: string, type?: string, state: { videoId: string | null }, deepLinks: LibraryItemDeepLinks }[],
};

type Selection = {
    type?: string,
    id?: string,
    videoId?: string,
    selected: MetaDetails['selected'],
};

// A cached source is usable only as the core's internal route for this exact
// title/video. Never turn a stale or external cached link into a Resume action.
const getResumeHref = (href: string | null, type: string, id: string, videoId: string): string | null => {
    if (typeof href !== 'string' || !href.startsWith('#/player/') || href.includes('#', 1) ||
        Array.from(href).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 || character === '\\')) {
        return null;
    }
    const parts = href.split('?')[0].split('/');
    if (parts.length !== 8 || parts.slice(2).some((part) => part.length === 0)) return null;
    try {
        if (![type, id, videoId].every((value, index) => decodeURIComponent(parts[index + 5]) === value)) return null;
        const matched = matchRoutes([{ path: PLAYER_PATH }], href.slice(1))?.[0]?.params;
        return matched?.type === type && matched.id === id && matched.videoId === videoId ? href : null;
    } catch {
        return null;
    }
};

const usePrimaryAction = (metaItem: MetaItemMetaDetails | null, video: Video | null, libraryItem: LibraryItem | null, streams: MetaDetails['streams'], canMarkWatched: boolean, selection: Selection): PrimaryAction | null => {
    const { t } = useTranslation();
    const profile = useProfile();
    const continueWatching = useModelState({ model: 'continue_watching_preview', action: null }) as ContinueWatchingPreview;
    const metaPath = selection.selected?.metaPath;
    const streamPath = selection.selected?.streamPath ?? null;
    const routeVideoId = typeof selection.videoId === 'string' && selection.videoId.length > 0 ? selection.videoId : null;
    const resumeVideoId = routeVideoId ?? streamPath?.id ?? libraryItem?.state.video_id ?? null;
    const currentSelection = metaItem !== null && metaItem.id === selection.id && metaItem.type === selection.type &&
        metaPath?.resource === 'meta' && metaPath.id === selection.id && metaPath.type === selection.type &&
        (streamPath === null || (streamPath.resource === 'stream' && streamPath.type === selection.type)) &&
        (routeVideoId === null || streamPath?.id === routeVideoId) &&
        (video === null || video.id === streamPath?.id);
    const currentProgress = libraryItem !== null && libraryItem._id === metaItem?.id && libraryItem.type === metaItem?.type &&
        typeof resumeVideoId === 'string' && resumeVideoId.length > 0 && libraryItem.state.video_id === resumeVideoId;
    const resumeHref = useMemo(() => {
        if (profile.settings.playerType !== null || !currentSelection || !currentProgress || metaItem === null || resumeVideoId === null) return null;
        const saved = continueWatching.items.find((item) => item._id === metaItem.id &&
            (item.type === undefined || item.type === metaItem.type) && item.state.videoId === resumeVideoId);
        return getResumeHref(saved?.deepLinks.player ?? null, metaItem.type, metaItem.id, resumeVideoId);
    }, [profile.settings.playerType, continueWatching.items, currentSelection, currentProgress, metaItem, resumeVideoId]);
    const lastUsed = useMemo(() => {
        return video !== null ?
            streams
                .flatMap((resource) => resource.content.type === 'Ready' ? resource.content.content : [])
                .find((stream) => stream.lastUsed === true) ?? null
            :
            null;
    }, [video, streams]);
    const { href, target, download, play } = useStreamPlay(lastUsed, { videoId: video?.id, videoReleased: video?.released, canMarkWatched });
    const { openEpisode } = useEpisodeNavigation();

    return useMemo(() => {
        if (metaItem === null || !currentSelection || !currentProgress) return null;

        if (video !== null) {
            const minutes = getMinutesLeft(libraryItem, video.id);
            if (minutes === null || (href === null && resumeHref === null)) return null;
            return {
                label: t('LIBRARY_RESUME'),
                sublabel: t('CONTINUE_WATCHING_TIME_LEFT', { minutes }),
                href: href ?? resumeHref,
                target: href === null ? undefined : target,
                download: href === null ? undefined : download,
                onClick: href === null ? undefined : play,
            };
        }

        const current = metaItem.videos.find((video) => video.id === resumeVideoId) ?? null;
        const minutes = getMinutesLeft(libraryItem, resumeVideoId);
        if (minutes === null || (resumeHref === null && (current === null || typeof current.deepLinks.metaDetailsStreams !== 'string'))) return null;

        const episode = current !== null ? getEpisodeLabel(current) : null;
        return {
            label: episode !== null ? `${t('LIBRARY_RESUME')} ${episode}` : t('LIBRARY_RESUME'),
            sublabel: t('CONTINUE_WATCHING_TIME_LEFT', { minutes }),
            href: resumeHref,
            onClick: resumeHref === null && current !== null ? () => openEpisode(current.deepLinks.metaDetailsStreams, current) : undefined,
        };
    }, [metaItem, video, libraryItem, currentSelection, currentProgress, resumeVideoId, href, target, download, play, resumeHref, openEpisode, t]);
};

export default usePrimaryAction;
