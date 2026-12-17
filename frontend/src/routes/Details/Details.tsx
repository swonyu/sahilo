// Copyright (C) 2017-2026 Smart code 203358507

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useGoBack, useNavigateWithOrigin } from 'stremio-router';
import { HorizontalNavBar } from 'stremio/components/NavBar';
import DelayedRenderer from 'stremio/components/DelayedRenderer';
import { useContentGamepadNavigation } from 'stremio/services/GamepadNavigation';
import { useProfile, withCoreSuspender } from 'stremio/common';
import { hidesSpoiler, spoilerSafeVideo } from './format';
import StoryCompanion from '../StoryCompanion/StoryCompanion';
import { getActiveAccountId } from 'stremio/core/accountStorage';
import useMediaQuery from 'stremio/common/useMediaQuery';
import screenSizes from 'stremio/common/screen-sizes.less';
import useDetails from './useDetails';
import useSeason from './useSeason';
import useEpisodeNavigation from './useEpisodeNavigation';
import useExternalPlayerCallback from './useExternalPlayerCallback';
import useDetailsActions from './useDetailsActions';
import usePrimaryAction from './usePrimaryAction';
import useHeroCollapse from './useHeroCollapse';
import useMetaLinks from 'stremio/common/useMetaLinks';
import Background from './Background';
import HeroArt from './HeroArt';
import Hero from './Hero';
import Actions from './Actions';
import Toolbar from './Actions/Toolbar';
import Videos from './Videos';
import type { ScrollMemory } from './Videos';
import Streams from './Streams';
import Live from './Live';
import Placeholder from './Placeholder';
import Panel from './Panel';
import Message from './Message';
import styles from './Details.less';

const GAMEPAD_HANDLER_ID = 'metadetails';

const useIsMobile = () => useMediaQuery(`(max-width: ${screenSizes.xxsmall})`);

const LivePlaceholder = () => {
    const { t } = useTranslation();
    const isMobile = useIsMobile();

    return (
        <div className={styles['content']}>
            <Placeholder className={styles['hero']} variant={'live'} />
            <Panel ariaLabel={t('LIVE_TV_SCHEDULE')} header={<Placeholder variant={'guide'} />}>
                <Placeholder variant={isMobile ? 'agenda' : 'timeline'} />
            </Panel>
        </div>
    );
};

const Details = () => {
    const { type, id, videoId } = useParams();
    const location = useLocation();
    const navigate = useNavigate();
    const { getStoredOrigin } = useNavigateWithOrigin();
    const { t } = useTranslation();
    const isMobile = useIsMobile();
    const profile = useProfile();
    const rootRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const scrollMemoryRef = useRef<ScrollMemory | null>(null);
    const details = useDetails({ type, id, videoId });
    const metaItem = details.metaItem?.content.type === 'Ready' ? details.metaItem.content.content : null;
    const metaPath = details.selected?.metaPath ?? null;
    const metaLoading = details.metaItem?.content.type === 'Loading';
    const streamPath = details.selected?.streamPath ?? null;
    const video = useMemo(() => {
        // Navigation follows the route even while the core still selects the previous episode.
        if (metaItem === null || metaItem.id !== id || metaItem.type !== type ||
            metaPath?.resource !== 'meta' || metaPath.type !== type || metaPath.id !== id) return null;
        const selectedVideoId = typeof videoId === 'string' && videoId.length > 0 ? videoId : streamPath?.id;
        return metaItem.videos.find((video) => video.id === selectedVideoId) ?? null;
    }, [id, type, videoId, metaItem, metaPath, streamPath]);
    const displayVideo = video === null ? null : spoilerSafeVideo(video, profile.settings.hideSpoilers);
    const addonUrl = details.metaItem?.addon.transportUrl;
    const isEpgProvider = useMemo(() => {
        return profile.addons.some((addon) => addon.transportUrl === addonUrl && addon.manifest.behaviorHints?.epgProvider === true);
    }, [profile.addons, addonUrl]);
    const isLiveMeta = isEpgProvider && metaItem !== null && (metaItem.behaviorHints?.isLive === true || metaItem.type === 'tv');
    const canMarkWatched = video !== null && details.libraryItem?.state.video_id === video.id && details.libraryItem.state.duration > 0;
    const { share } = useMetaLinks(metaItem?.links);
    const trailerHref = metaItem?.trailerStreams[0]?.deepLinks.player ?? null;
    const [season, setSeason] = useSeason();
    const actions = useDetailsActions(metaItem, details.libraryItem);
    const primary = usePrimaryAction(metaItem, video, details.libraryItem, details.streams, canMarkWatched, { type, id, videoId, selected: details.selected });
    const originPath = useMemo(() => getStoredOrigin(), [getStoredOrigin]);
    const leave = useGoBack(originPath);
    const { fromVideos, insertVideos } = useEpisodeNavigation();
    const directVideo = video !== null && video.id === videoId && !fromVideos && !metaItem?.behaviorHints.defaultVideoId ? video : null;
    // History insertion must not freeze an earlier episode's source response.
    const streams = details.streams;

    const videosVisible = streamPath === null && metaPath !== null && !(type === 'movie' && metaLoading);
    const [videosMounted, setVideosMounted] = useState(videosVisible);
    if (videosVisible && !videosMounted) {
        setVideosMounted(true);
    }
    const videosSeason = season ?? metaItem?.videos.find((episode) => episode.id === videoId)?.season ?? null;

    useExternalPlayerCallback({ type, id, videoId }, details);
    useContentGamepadNavigation(contentRef, GAMEPAD_HANDLER_ID);
    useHeroCollapse(rootRef, contentRef, isMobile && !isLiveMeta);

    const insertedVideosKeyRef = useRef<string | null>(null);
    useEffect(() => {
        if (directVideo !== null && insertedVideosKeyRef.current !== location.key) {
            insertedVideosKeyRef.current = location.key;
            insertVideos(directVideo);
        }
    }, [directVideo, location.key, insertVideos]);

    const onEpisodeSearch = useCallback((season: number, episode: number) => {
        // Provider video IDs are opaque. Use a unique declared episode when this
        // metadata belongs to the current title; retain the legacy recovery fallback.
        const matchingVideos = metaItem !== null && metaItem.id === id && metaItem.type === type &&
            metaPath?.resource === 'meta' && metaPath.type === type && metaPath.id === id ?
            metaItem.videos.filter((video) => video.season === season && video.episode === episode &&
                typeof video.id === 'string' && video.id.length > 0) : [];
        const nextVideoId = encodeURIComponent(matchingVideos.length === 1 ? matchingVideos[0].id : `${id}:${season}:${episode}`);
        const pathname = location.pathname;
        const nextPathname = typeof videoId !== 'string' || videoId.length === 0 ?
            `${pathname}${pathname.endsWith('/') ? '' : '/'}${nextVideoId}`
            :
            pathname.replace(/[^/]+(\/*)$/, (_match, trailingSlash) => `${nextVideoId}${trailingSlash}`);
        // Recovery may leave the previous season; rebuild its return entry from the resolved video.
        navigate(nextPathname, { replace: true, state: { ...location.state, fromVideos: false } });
    }, [id, type, videoId, metaItem, metaPath, location.pathname, location.state, navigate]);

    const navBar = (
        <HorizontalNavBar
            className={styles['nav-bar']}
            backButton={true}
            fullscreenButton={true}
            navMenu={true}
            originPath={fromVideos ? undefined : originPath}
            onBackButtonClick={isMobile ? undefined : leave}
        />
    );

    if (type === 'tv' && (details.selected === null || (isEpgProvider && details.metaItem?.content.type === 'Loading'))) {
        return (
            <div className={styles['details']}>
                {navBar}
                <LivePlaceholder />
            </div>
        );
    }

    if (isLiveMeta && metaItem !== null) {
        return (
            <Live
                key={metaItem.id}
                className={styles['details']}
                contentRef={contentRef}
                meta={metaItem}
                streams={details.streams}
                isMobile={isMobile}
                onToggleLibrary={actions.toggleLibrary}
            >
                {navBar}
            </Live>
        );
    }

    return (
        <div ref={rootRef} className={styles['details']}>
            {
                !isMobile ?
                    <Background src={metaItem?.background} fallbackSrc={metaItem?.poster} />
                    :
                    null
            }
            {navBar}
            <div ref={contentRef} className={styles['content']}>
                {
                    isMobile && metaItem !== null ?
                        <HeroArt
                            art={metaItem.background}
                            poster={metaItem.poster}
                            still={displayVideo?.thumbnail}
                            logo={metaItem.logo}
                            name={metaItem.name}
                            label={
                                video !== null && typeof video.season === 'number' && typeof video.episode === 'number' ?
                                    `${metaItem.name} · ${t('SEASON_NUMBER', { season: video.season })} · ${t('EPISODE')} ${video.episode}`
                                    :
                                    video !== null ? metaItem.name : null
                            }
                            title={displayVideo !== null ? displayVideo.title || displayVideo.id : null}
                            blurred={video !== null && typeof video.thumbnail === 'string' && video.thumbnail.length > 0 && hidesSpoiler(video, profile.settings.hideSpoilers)}
                        />
                        :
                        null
                }
                <div className={styles['hero']}>
                    {
                        metaPath === null ?
                            <DelayedRenderer delay={500}>
                                <Message label={t('ERR_NO_META_SELECTED')} />
                            </DelayedRenderer>
                            :
                            details.metaItem === null ?
                                <Message label={t('ERR_NO_ADDONS_FOR_META')} />
                                :
                                details.metaItem.content.type === 'Err' ?
                                    <Message label={t('ERR_NO_META_FOUND')} />
                                    :
                                    metaItem === null ?
                                        <Placeholder variant={streamPath !== null && type !== 'movie' ? 'episode' : 'hero'} />
                                        :
                                        <Hero key={metaItem.id} metaItem={metaItem} video={displayVideo} libraryItem={details.libraryItem} compact={isMobile}>
                                            <Actions
                                                primary={primary}
                                                trailerHref={trailerHref}
                                                inLibrary={metaItem.inLibrary}
                                                onToggleLibrary={actions.toggleLibrary}
                                                watched={metaItem.watched}
                                                onToggleWatched={actions.toggleWatched}
                                                ratingInfo={details.ratingInfo}
                                                shareUrl={share?.href ?? null}
                                                toggles={!isMobile}
                                            />
                                            <StoryCompanion identity={getActiveAccountId()} context={{ title: metaItem.name, id: metaItem.id,
                                                type: metaItem.type, season: video?.season, episode: video?.episode }} />
                                        </Hero>
                    }
                </div>
                {
                    streamPath !== null ?
                        <Streams
                            streams={streams}
                            sourceVideoId={streamPath.id}
                            sourceRequestReady={streamPath.id === videoId && directVideo === null}
                            video={displayVideo}
                            type={streamPath.type}
                            canMarkWatched={canMarkWatched}
                            onEpisodeSearch={onEpisodeSearch}
                        />
                        :
                        metaPath !== null && type === 'movie' && metaLoading ?
                            <Panel ariaLabel={t('STREAMS')} header={<Placeholder variant={'control'} />}>
                                <Placeholder variant={'streams'} />
                            </Panel>
                            :
                            null
                }
                {
                    videosMounted ?
                        <Videos
                            key={metaItem?.id}
                            hidden={!videosVisible}
                            metaItem={metaItem}
                            type={type}
                            error={details.metaItem === null || details.metaItem.content.type === 'Err'}
                            libraryItem={details.libraryItem}
                            season={videosSeason}
                            onSeasonSelect={setSeason}
                            onToggleNotifications={actions.toggleNotifications}
                            onMarkVideoWatched={actions.markVideoWatched}
                            onMarkSeasonWatched={actions.markSeasonWatched}
                            onEpisodeSearch={onEpisodeSearch}
                            scrollMemoryRef={scrollMemoryRef}
                        />
                        :
                        null
                }
            </div>
            {
                isMobile && metaItem !== null ?
                    <Toolbar
                        inLibrary={metaItem.inLibrary}
                        onToggleLibrary={actions.toggleLibrary}
                        watched={metaItem.watched}
                        onToggleWatched={actions.toggleWatched}
                        ratingInfo={details.ratingInfo}
                    />
                    :
                    isMobile && metaLoading ?
                        <Placeholder variant={'dock'} />
                        :
                        null
            }
        </div>
    );
};

const DetailsFallback = () => {
    const { type } = useParams();

    return (
        <div className={styles['details']}>
            <HorizontalNavBar
                className={styles['nav-bar']}
                backButton={true}
                fullscreenButton={true}
                navMenu={true}
            />
            {
                type === 'tv' ?
                    <LivePlaceholder />
                    :
                    null
            }
        </div>
    );
};

export default withCoreSuspender(Details, DetailsFallback);
