// Copyright (C) 2017-2026 Smart code 203358507

import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { toPath } from 'stremio-router';
import { episodePlaybackState } from 'stremio/common/episodeAutoplay';

type HistoryState = {
    from?: unknown,
    fromVideos?: boolean,
    streamioEpisodeAutoplay?: { id: string },
} | null;

const getVideosPath = (video: Video) => {
    const season = typeof video.season === 'number' && Number.isFinite(video.season) ? String(video.season) : 'other';
    const query = `?${new URLSearchParams({ season })}`;
    return toPath(`${video.deepLinks.metaDetailsVideos}${query}`);
};

const useEpisodeNavigation = () => {
    const location = useLocation();
    const navigate = useNavigate();
    const state = location.state as HistoryState;
    const fromVideos = state?.fromVideos === true;

    const openEpisode = useCallback((href: string, video?: Video) => {
        // Never inherit the previous episode's auto-play permission.
        const nextState = { ...state, fromVideos: true, streamioEpisodeAutoplay: undefined,
            ...(video ? episodePlaybackState({ id: video.id, season: video.season, episode: video.episode, upcoming: video.upcoming, isEpg: false }) : {}) };
        navigate(toPath(href), { state: nextState });
    }, [navigate, state]);

    const openVideos = useCallback((video: Video) => {
        if (fromVideos) {
            navigate(-1);
        } else {
            navigate(getVideosPath(video), { replace: true, state: { from: state?.from } });
        }
    }, [navigate, fromVideos, state]);

    const insertVideos = useCallback((video: Video) => {
        navigate(getVideosPath(video), { replace: true, state: { from: state?.from } });
        navigate(`${location.pathname}${location.search}`, { state: { ...state, fromVideos: true } });
    }, [navigate, location.pathname, location.search, state]);

    return { fromVideos, openEpisode, openVideos, insertVideos };
};

export default useEpisodeNavigation;
