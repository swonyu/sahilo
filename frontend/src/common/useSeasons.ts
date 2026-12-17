// Copyright (C) 2017-2026 Smart code 203358507

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

export type SeasonSelection = number | 'other';

const compareSeasons = (a: number, b: number) => (a || Number.MAX_SAFE_INTEGER) - (b || Number.MAX_SAFE_INTEGER);
const hasSeason = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

const useSeasons = (videos: Video[], season: SeasonSelection | null, libraryItem: LibraryItem | null, currentVideoId?: string | null) => {
    const { t } = useTranslation();
    const preferredVideoId = currentVideoId ?? libraryItem?.state.video_id;

    const seasons = useMemo<SeasonSelection[]>(() => {
        const numbered = videos.map((video) => video.season)
            .filter((value, index, values): value is number => hasSeason(value) && values.indexOf(value) === index)
            .sort(compareSeasons);
        return videos.some((video) => !hasSeason(video.season)) ? [...numbered, 'other'] : numbered;
    }, [videos]);

    const selectedSeason = useMemo(() => {
        if (season !== null && seasons.includes(season)) {
            return season;
        }
        const currentVideo = videos.find((video) => video.id === preferredVideoId);
        if (currentVideo) {
            return hasSeason(currentVideo.season) ? currentVideo.season : 'other';
        }
        return seasons.find((value) => value !== 0 && value !== 'other') ?? seasons[0] ?? null;
    }, [seasons, season, videos, preferredVideoId]);

    const seasonVideos = useMemo(() => videos
        .filter((video) => selectedSeason === null || (selectedSeason === 'other' ? !hasSeason(video.season) : video.season === selectedSeason))
        .sort((a, b) => (a.episode ?? 0) - (b.episode ?? 0)), [videos, selectedSeason]);

    const options = useMemo(() => seasons.map((value) => ({
        value: String(value),
        label: value === 'other' ? t('OTHER_EPISODES', { defaultValue: 'Other episodes' }) :
            value === 0 ? t('SPECIAL') : t('SEASON_NUMBER', { season: value }),
    })), [seasons, t]);

    return { seasons, selectedSeason, videos: seasonVideos, options };
};

export default useSeasons;
