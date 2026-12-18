// Copyright (C) 2017-2026 Smart code 203358507

import React, { useMemo, useCallback, useState, useRef, forwardRef, memo } from 'react';
import { useTranslation } from 'react-i18next';
import classNames from 'classnames';
import Icon from '@stremio/stremio-icons/react';
import { useCore } from 'stremio/core';
import { CONSTANTS } from 'stremio/common';
import { filterVisibleEpgPrograms, getEpgDescription, getEpgProgress, getEpgTitle, getEpgValue, getEpgTimeRange, getNonEmptyString, useEpgNow } from 'stremio/common/EPG';
import useSeasons, { type SeasonSelection } from 'stremio/common/useSeasons';
import { matchesEpisodeSearch, useEpisodeSearch } from 'stremio/common/episodeSearch';
import EpisodeSearch from 'stremio/routes/Details/Videos/Search';
import { MetaPreview, Video } from 'stremio/components';
import SegmentedControl from 'stremio/components/SegmentedControl';
import styles from './SideDrawer.less';

type Props = {
    className?: string;
    seriesInfo: SeriesInfo | null;
    metaItem: MetaItem;
    closeSideDrawer: () => void;
    selected: string;
    isEpg: boolean;
    active?: boolean;
    returnFocusRef?: React.RefObject<HTMLButtonElement>;
};

const SideDrawer = memo(forwardRef<HTMLDivElement, Props>(({ seriesInfo, className, closeSideDrawer, selected, isEpg, active = true, returnFocusRef, ...props }: Props, ref) => {
    const { t } = useTranslation();
    const core = useCore();
    const [season, setSeason] = useState<SeasonSelection | null>(seriesInfo?.season ?? null);
    const [selectedVideoId, setSelectedVideoId] = useState<string | null>(null);
    const videosRef = useRef<HTMLDivElement>(null);
    const drawerRef = useRef<HTMLDivElement | null>(null);
    const closeButtonRef = useRef<HTMLButtonElement>(null);
    const setDrawerRef = useCallback((element: HTMLDivElement | null) => {
        drawerRef.current = element;
        if (typeof ref === 'function') ref(element);
        else if (ref) ref.current = element;
    }, [ref]);

    // Restore focus after React restores the commit selection. During the drawer
    // exit transition, its Close button is still connected and can otherwise reclaim focus.
    React.useEffect(() => {
        if (!active) return;
        const panel = drawerRef.current;
        const previous = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
            ? document.activeElement : returnFocusRef?.current;
        closeButtonRef.current?.focus({ preventScroll: true });
        return () => {
            const focused = document.activeElement;
            if (focused !== document.body && !panel?.contains(focused)) return;
            if (previous?.isConnected && previous.getClientRects().length && !previous.matches(':disabled')) {
                previous.focus({ preventScroll: true });
            }
        };
    }, [active, returnFocusRef]);

    const metaItem = useMemo(() => {
        return seriesInfo ?
            {
                ...props.metaItem,
                links: props.metaItem.links.filter(({ category }) => category === CONSTANTS.SHARE_LINK_CATEGORY)
            }
            :
            props.metaItem;
    }, [props.metaItem, seriesInfo]);

    const allVideos = useMemo(() => {
        return Array.isArray(metaItem.videos) ? metaItem.videos : [];
    }, [metaItem.videos]);

    const now = useEpgNow(isEpg);
    const { selectedSeason, videos: seasonVideos, options } = useSeasons(allVideos, season, null, selected);
    const [search, setSearch] = useEpisodeSearch(JSON.stringify([metaItem.type, metaItem.id, selectedSeason, isEpg]));

    const videos = useMemo(() => {
        return isEpg ? filterVisibleEpgPrograms(allVideos, now) : seasonVideos;
    }, [allVideos, isEpg, now, seasonVideos]);

    const previewVideo = useMemo(() => {
        if (!isEpg) {
            return null;
        }

        const selectedId = selectedVideoId ?? selected;

        const selectedVideo = videos.find((video) => video.id === selectedId) ?? null;
        const currentVideo = videos.find((video) => getEpgProgress(video, now) !== null) ?? null;

        return selectedVideo ?? currentVideo ?? videos[0] ?? null;
    }, [isEpg, videos, selectedVideoId, selected, now]);

    const isEpgVideo = previewVideo !== null;
    const released = getEpgValue(isEpgVideo, previewVideo, metaItem, 'released');

    const seasonOnSelect = useCallback((value: string) => {
        setSeason(value === 'other' ? value : parseInt(value, 10));
        videosRef.current?.scrollTo({ top: 0, left: 0 });
    }, []);

    const seasonWatched = React.useMemo(() => {
        return !isEpg && videos.every((video) => video.watched);
    }, [isEpg, videos]);

    const hasEpisodes = Boolean(seriesInfo) || metaItem.type === 'series' || metaItem.type === 'anime';
    const shouldRenderVideos = hasEpisodes || isEpg;
    const filteredVideos = useMemo(() => isEpg ? videos : videos.filter((video) => matchesEpisodeSearch(video, search)), [isEpg, videos, search]);

    const selectedId = isEpg ?
        previewVideo?.id
        :
        selectedVideoId ?? selected;

    const onMarkVideoAsWatched = useCallback((video: Video, watched: boolean) => {
        core.transport.dispatch({
            action: 'Player',
            args: {
                action: 'MarkVideoAsWatched',
                args: [video, !watched]
            }
        });
    }, [core.transport]);

    const onMarkSeasonAsWatched = (season: number, watched: boolean) => {
        core.transport.dispatch({
            action: 'Player',
            args: {
                action: 'MarkSeasonAsWatched',
                args: [season, !watched]
            }
        });
    };

    const onMouseDown = (event: React.MouseEvent) => {
        event.stopPropagation();
    };

    return (
        <div ref={setDrawerRef} className={classNames(styles['side-drawer'], className)} onMouseDown={onMouseDown}>
            <button ref={closeButtonRef} type={'button'} aria-label={t('BUTTON_CLOSE')} className={styles['close-button']} onClick={closeSideDrawer}>
                <Icon className={styles['icon']} name={'chevron-forward'} aria-hidden={true} />
            </button>
            <MetaPreview
                className={styles['info']}
                name={getNonEmptyString(getEpgTitle(isEpgVideo, previewVideo, metaItem)) ?? ''}
                logo={metaItem.logo}
                runtime={getNonEmptyString(getEpgValue(isEpgVideo, previewVideo, metaItem, 'runtime'))}
                releaseInfo={getNonEmptyString(getEpgValue(isEpgVideo, previewVideo, metaItem, 'releaseInfo'))}
                released={released instanceof Date || typeof released === 'string' ? released : null}
                description={getNonEmptyString(getEpgDescription(isEpgVideo, previewVideo, metaItem))}
                links={metaItem.links}
            />
            {
                hasEpisodes && !isEpg && options.length > 1 ?
                    <SegmentedControl
                        className={styles['seasons']}
                        options={options}
                        value={selectedSeason !== null ? String(selectedSeason) : null}
                        ariaLabel={t('SEASON')}
                        onSelect={seasonOnSelect}
                    />
                    :
                    null
            }
            {hasEpisodes && !isEpg && videos.length > 0 ?
                <EpisodeSearch className={styles['search']} value={search}
                    placeholder={t('SEARCH_EPISODES_IN_SEASON', { defaultValue: 'Search this season by title or episode' })}
                    clearLabel={t('CLEAR_EPISODE_SEARCH', { defaultValue: 'Clear episode search' })} onChange={setSearch} /> : null}
            {
                shouldRenderVideos ?
                    <div ref={videosRef} className={styles['videos']}>
                        {filteredVideos.map((video) => {
                            const range = isEpg ? getEpgTimeRange(video) : null;
                            const progress = isEpg ? getEpgProgress(video, now) : video.progress;
                            const isNow = isEpg && progress !== null;
                            const upcoming = isEpg ?
                                range !== null && range.startTime > now
                                :
                                video.upcoming;

                            return (
                                <Video
                                    key={video.id}
                                    className={styles['video']}
                                    id={video.id}
                                    title={video.title}
                                    thumbnail={video.thumbnail}
                                    poster={metaItem.poster}
                                    background={metaItem.background}
                                    season={video.season}
                                    episode={video.episode}
                                    released={video.released}
                                    upcoming={upcoming}
                                    watched={video.watched}
                                    seasonWatched={seasonWatched}
                                    progress={progress}
                                    deepLinks={isEpg ? undefined : video.deepLinks}
                                    scheduled={video.scheduled}
                                    selected={video.id === selectedId}
                                    isEpg={isEpg}
                                    isNow={isNow}
                                    startTime={video.startTime}
                                    endTime={video.endTime}
                                    onSelect={isEpg ? () => setSelectedVideoId(video.id) : undefined}
                                    onMarkVideoAsWatched={onMarkVideoAsWatched}
                                    onMarkSeasonAsWatched={onMarkSeasonAsWatched}
                                />
                            );
                        })}
                        {!isEpg && filteredVideos.length === 0 ?
                            <p className={styles['empty']} role={'status'}>{t('SEARCH_NO_RESULTS')}</p> : null}
                    </div>
                    :
                    null
            }
        </div>
    );
}));

export default SideDrawer;
