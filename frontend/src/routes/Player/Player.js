// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const { useParams, useNavigate, useLocation } = require('react-router');
const { useSearchParams } = require('react-router-dom');
const classnames = require('classnames');
const debounce = require('lodash.debounce');
const { useTranslation } = require('react-i18next');
const { default: useRouteFocused } = require('stremio/common/useRouteFocused');
const { default: useWorkspaceAccess } = require('stremio/common/useWorkspaceAccess');
const { useCore } = require('stremio/core');
const { useServices, useGamepad } = require('stremio/services');
const { useContentGamepadNavigation } = require('stremio/services/GamepadNavigation');
const { useSettings, useProfile, useFullscreen, useBinaryState, useToast, useStreamingServer, withCoreSuspender, usePlatform, useShortcut, getKeyboardShortcutKey, getKeyboardShortcutKeys, useDiscord, EMPTY_DISCORD_TIMESTAMPS, getPlaybackDiscordActivity } = require('stremio/common');
const { EPG_PLAYER_NOW_REFRESH_INTERVAL, getEpgTimeRange, useLiveRefresh } = require('stremio/common/EPG');
const { default: toPath } = require('stremio-router/toPath');
const { useGoBack } = require('stremio-router');
const { HorizontalNavBar, Transition, ContextMenu } = require('stremio/components');
const { default: Buffering } = require('./Buffering');
const VolumeChangeIndicator = require('./VolumeChangeIndicator');
const Error = require('./Error');
const ControlBar = require('./ControlBar');
const ControlButton = require('./ControlBar/ControlButton');
const { getIntroEpisode, getEpisodeRuntime } = require('./introMarkers');
const useIntroSkip = require('./useIntroSkip');
const { getSkipIdentity } = require('./skipSegments');
const { default: useSkipSegments } = require('./useSkipSegments');
const SkipSegmentsMenu = require('./SkipSegmentsMenu/SkipSegmentsMenu');
const { subtitleSourceHandoff } = require('./subtitleSourceHandoff');
const { default: useIntroPreference } = require('./useIntroPreference');
const NextVideoPopup = require('./NextVideoPopup');
const StatisticsMenu = require('./StatisticsMenu');
const OptionsMenu = require('./OptionsMenu');
const TvPlaybackMenu = require('./TvPlaybackMenu');
const { subscribeExternalDevicePlayback } = require('./tvPlaybackPolicy');
const SubtitlesMenu = require('./SubtitlesMenu');
const PrivatePlaybackNotes = require('./PrivatePlaybackNotes');
const { default: AudioMenu } = require('./AudioMenu');
const SpeedMenu = require('./SpeedMenu');
const { default: SideDrawerButton } = require('./SideDrawerButton');
const { default: SideDrawer } = require('./SideDrawer');
const usePlayer = require('./usePlayer');
const { default: usePlayOnDevice } = require('./usePlayOnDevice');
const { default: useCastDevice } = require('./useCastDevice');
const { default: useKeyboardSeek } = require('./useKeyboardSeek');
const { default: usePlaybackSpeedHold } = require('./usePlaybackSpeedHold');
const { default: useStatistics } = require('./useStatistics');
const useVideo = require('./useVideo');
const usePlaybackMonitor = require('./usePlaybackMonitor');
const { default: useAudio } = require('./useAudio');
const { default: useSubtitles } = require('./useSubtitles');
const styles = require('./styles');
const Video = require('./Video');
const { default: Indicator } = require('./Indicator/Indicator');
const { default: useMediaSession } = require('./useMediaSession');
const StreamGuide = require('./StreamGuide');
const { getSoundRecovery, restorePlayerSound } = require('./soundRecovery');
const useBrowserAudioGain = require('./useBrowserAudioGain');
const { getPlaybackQuality, canLoadStream, getStreamPathKind, getSourceFormat } = require('./playbackPolicy');
const { isWebsiteAccount, getActiveAccountId } = require('stremio/core/accountStorage');
const { getSourcePreferenceKey } = require('../MetaDetails/StreamsList/streamListState');
const { isManagedBrowserPlayback, getPlaybackRecovery, getSourceRecoveryPath, getShowSourcesPath, recoverToSources, createPlaybackLoadGate } = require('./playbackRecovery');
const { getPrivateHttpsPlaybackSettings } = require('./privateHttpsPlayback');

const { workspaceUiCopy } = require('stremio/common/workspaceUiCopy');
const introCopy = workspaceUiCopy('en');

const { automaticPlaybackApproval, episodePlaybackState } = require('stremio/common/episodeAutoplay');

const GAMEPAD_HANDLER_ID = 'player';
const VIDEO_SCALES = ['contain', 'cover', 'fill'];

const CAST_DEVICES_REFRESH_INTERVAL = 5000;

const Player = () => {
    const { stream, streamTransportUrl, metaTransportUrl, type, id, videoId } = useParams();
    const urlParams = React.useMemo(() => ({
        stream,
        streamTransportUrl,
        metaTransportUrl,
        type,
        id,
        videoId
    }), [stream, streamTransportUrl, metaTransportUrl, type, id, videoId]);
    const [queryParams] = useSearchParams();
    const navigate = useNavigate();
    const location = useLocation();
    const goBack = useGoBack();
    const { t } = useTranslation();
    const services = useServices();
    const core = useCore();
    const gamepad = useGamepad();
    const forceTranscoding = React.useMemo(() => {
        return queryParams.has('forceTranscoding');
    }, [queryParams]);
    const profile = useProfile();
    const workspace = useWorkspaceAccess();
    const accountId = workspace?.accountId ?? null;
    const managedSourcePreferences = Boolean(workspace) || isWebsiteAccount();
    const preferenceKey = getSourcePreferenceKey(workspace?.accountId || profile?.auth?.user?.id);
    const [player, videoParamsChanged, streamStateChanged, timeChanged, seek, pausedChanged, ended, nextVideo] = usePlayer(urlParams);
    const quality = getPlaybackQuality(player.selected?.stream, player.stream?.type === 'Ready' ? player.stream.content : null);
    const selectionKey = `${stream}\n${player.selected?.stream?.url ?? ''}`;
    const [approvedSelection, setApprovedSelection] = React.useState(null);
    const [streamGuideOpen, setStreamGuideOpen] = React.useState(false);
    const [notesOpen, setNotesOpen] = React.useState(false);
    React.useEffect(() => { setNotesOpen(false); }, [accountId, type, id, videoId]);
    const automaticApproval = automaticPlaybackApproval(location.state, location.pathname, videoId, preferenceKey, quality);
    const playbackAllowed = canLoadStream(quality, selectionKey, automaticApproval ? selectionKey : approvedSelection);
    const qualityWarning = !!player.selected && !playbackAllowed;
    const streamPathKind = getStreamPathKind(player.selected?.stream, streamTransportUrl);
    const [settings] = useSettings();
    const streamingServer = useStreamingServer();
    const statistics = useStatistics(player, streamingServer);
    const video = useVideo();
    const { load: loadVideo, unload: unloadVideo, setPaused, setTime, setVideoScale, setPlaybackSpeed, setSubtitlesOffsetMinimum } = video;
    const routeFocused = useRouteFocused();
    const platform = usePlatform();
    const toast = useToast();
    const { setActivity } = useDiscord();
    const discordTimestamps = React.useRef(EMPTY_DISCORD_TIMESTAMPS);

    const [seeking, setSeeking] = React.useState(false);

    const [casting, setCasting] = React.useState(() => {
        return services.chromecast.active && services.chromecast.transport.getCastState() === cast.framework.CastState.CONNECTED;
    });
    const playbackDevices = React.useMemo(() => streamingServer.playbackDevices !== null && streamingServer.playbackDevices.type === 'Ready' ? streamingServer.playbackDevices.content : [], [streamingServer]);

    const playerRef = React.useRef(null);
    const bufferingRef = React.useRef();
    const errorRef = React.useRef();

    const [immersed, setImmersed] = React.useState(true);
    const [keyboardControlsFocused, setKeyboardControlsFocused] = React.useState(false);
    const setImmersedDebounced = React.useMemo(() => debounce(setImmersed, 3000), []);
    const [fullscreen, , , toggleFullscreen, , setVideoElement] = useFullscreen();

    React.useEffect(() => {
        const el = video.containerRef.current?.querySelector('video');
        setVideoElement(el || null);
        return () => setVideoElement(null);
    }, [video.state.manifest, setVideoElement, video.containerRef]);

    const [optionsMenuOpen, , closeOptionsMenu, toggleOptionsMenu] = useBinaryState(false);
    const [subtitlesMenuOpen, , closeSubtitlesMenu, toggleSubtitlesMenu] = useBinaryState(false);
    const [audioMenuOpen, openAudioMenu, closeAudioMenu, toggleAudioMenu] = useBinaryState(false);
    const [speedMenuOpen, , closeSpeedMenu, toggleSpeedMenu] = useBinaryState(false);
    const [statisticsMenuOpen, openStatisticsMenu, closeStatisticsMenu, toggleStatisticsMenu] = useBinaryState(false);
    const [castDevicesMenuOpen, , closeCastDevicesMenu, toggleCastDevicesMenu] = useBinaryState(false);
    const metaItemContent = player.metaItem !== null && player.metaItem.type === 'Ready' ? player.metaItem.content : null;

    const isEpg = (player.live ?? null) !== null;
    const currentEpgVideo = player.live?.currentProgram ?? null;
    const upcomingVideo = isEpg ? player.live?.nextProgram ?? null : player.nextVideo;
    const epgNow = useLiveRefresh('Player', 'player', isEpg, EPG_PLAYER_NOW_REFRESH_INTERVAL);
    const livePlayback = isEpg || video.state.live !== null;
    const seekStart = livePlayback ? video.state.live?.start : 0;
    const seekEnd = livePlayback ? video.state.live?.end : video.state.duration;
    const canSeek = Number.isFinite(seekStart) && Number.isFinite(seekEnd) && seekEnd > seekStart && Number.isFinite(video.state.time);
    const [nextVideoPopupDismissal, setNextVideoPopupDismissal] = React.useState(null);
    const liveEpgRange = currentEpgVideo === null ? null : getEpgTimeRange(currentEpgVideo);
    const nextVideoRemainingTime = isEpg ?
        liveEpgRange === null ? null : liveEpgRange.endTime - epgNow
        :
        video.state.time === null || video.state.duration === null ? null : video.state.duration - video.state.time;
    const nextVideoPopupOpen = upcomingVideo !== null &&
        (nextVideoPopupDismissal === null || nextVideoPopupDismissal.stream !== video.state.stream ||
            (isEpg && nextVideoPopupDismissal.programId !== currentEpgVideo?.id)) &&
        nextVideoRemainingTime !== null && nextVideoRemainingTime > 0 &&
        nextVideoRemainingTime <= settings.nextVideoNotificationDuration;
    const [sideDrawerOpen, , closeSideDrawer, toggleSideDrawer] = useBinaryState(false);
    const [controlsMenuOpen, , closeControlsMenu, toggleControlsMenu] = useBinaryState(false);
    const sideDrawerButtonRef = React.useRef(null);
    const controlsMenuRef = React.useRef(null);

    const [skipSegmentsMenuOpen, openSkipSegmentsMenu, closeSkipSegmentsMenu] = useBinaryState(false);

    const blockingMenusOpen = Boolean(notesOpen || controlsMenuOpen || optionsMenuOpen || subtitlesMenuOpen || audioMenuOpen || speedMenuOpen || statisticsMenuOpen
        || castDevicesMenuOpen || sideDrawerOpen || streamGuideOpen || qualityWarning || skipSegmentsMenuOpen);
    const menusOpen = blockingMenusOpen || nextVideoPopupOpen;

    const closeMenus = React.useCallback(() => {
        closeControlsMenu();
        closeSkipSegmentsMenu();
        closeOptionsMenu();
        closeSubtitlesMenu();
        setNotesOpen(false);
        closeAudioMenu();
        closeSpeedMenu();
        closeStatisticsMenu();
        closeCastDevicesMenu();
        closeSideDrawer();
        setStreamGuideOpen(false);
    }, [closeControlsMenu, closeSkipSegmentsMenu, closeOptionsMenu, closeSubtitlesMenu, closeAudioMenu, closeSpeedMenu, closeStatisticsMenu, closeCastDevicesMenu, closeSideDrawer]);

    const castDevices = React.useMemo(() => {
        return playbackDevices
            .filter(({ type }) => type === 'chromecast' || type === 'tv')
            .sort((a, b) => a.type === b.type ? 0 : a.type === 'chromecast' ? -1 : 1);
    }, [playbackDevices]);
    const [castDevicesSearching, setCastDevicesSearching] = React.useState(false);
    const castDevicesLoading = platform.shell.active && (castDevicesSearching || (streamingServer.playbackDevices !== null && streamingServer.playbackDevices.type === 'Loading'));
    const { streamingUrl: castStreamingUrl } = usePlayOnDevice(player.selected?.stream ?? null);
    const shellCastSupported = platform.shell.active && castStreamingUrl !== null;
    const refreshCastDevices = React.useCallback(() => {
        if (platform.shell.active) {
            core.transport.dispatch({
                action: 'StreamingServer',
                args: {
                    action: 'RefreshPlaybackDevices',
                }
            });
        }
    }, [platform.shell.active, core.transport]);
    React.useEffect(() => {
        if (castDevicesMenuOpen && platform.shell.active) {
            setCastDevicesSearching(true);
            refreshCastDevices();
            const interval = setInterval(refreshCastDevices, CAST_DEVICES_REFRESH_INTERVAL);
            const timeout = setTimeout(() => setCastDevicesSearching(false), CAST_DEVICES_REFRESH_INTERVAL);
            return () => {
                clearInterval(interval);
                clearTimeout(timeout);
                setCastDevicesSearching(false);
            };
        }
    }, [castDevicesMenuOpen, refreshCastDevices, platform.shell.active]);

    const onAudioTrackSelected = useAudio({
        player,
        video,
        settings,
        streamStateChanged,
    });

    const subtitleAccountId = getActiveAccountId();
    const subtitleSwitch = React.useMemo(() => ({
        accountId: subtitleAccountId, videoId, titleId: id, type, token: location.state?.streamioSubtitleSwitch,
    }), [subtitleAccountId, videoId, id, type, location.state?.streamioSubtitleSwitch]);
    const {
        getSubtitleSwitchPreference,
        canImportLocalSubtitles,
        streamSubtitles,
        allSubtitleTracks,
        extraSubtitleTracks,
        selectedExtraSubtitleTrackId,
        subtitlesMenuProps,
    } = useSubtitles({
        player,
        video,
        settings,
        streamStateChanged,
        subtitleSwitch,
        menusOpen,
        closeMenus,
        closeSubtitlesMenu,
        toggleSubtitlesMenu,
    });

    const playingOnExternalDevice = React.useRef(false);
    const { castToDevice, stopBeforeLocalPlay, isCasting, stopCasting, connecting: tvConnecting, connected: tvConnected, stopping: tvStopping, error: tvError } = useCastDevice(castStreamingUrl, streamingServer.casting, video, playingOnExternalDevice);
    const onCastDeviceSelected = (deviceId) => {
        castToDevice(deviceId);
    };
    const [error, setError] = React.useState(null);
    const managedBrowser = isManagedBrowserPlayback({ managed: isWebsiteAccount(), shellActive: platform.shell.active,
        casting, external: isCasting() || playingOnExternalDevice.current, playerType: profile.settings.playerType });
    const playbackFailed = Boolean(error) || (managedBrowser && player.stream?.type === 'Err');
    const currentBrowserPlayback = managedBrowser && routeFocused && !playbackFailed && video.state.streamSelection === player.selected && !!video.state.stream;
    const audioGain = useBrowserAudioGain({
        enabled: currentBrowserPlayback,
        owner: accountId, selection: player.selected, stream: video.state.stream, manifest: video.state.manifest,
        containerRef: video.containerRef, volume: video.state.volume, muted: video.state.muted, setVolume: video.setVolume, setMuted: video.setMuted,
    });
    const browserBoostReady = audioGain.controls?.phase === 'ready';
    const volumeMaximum = browserBoostReady || platform.shell.active ? 200 : 100;
    const recovery = getPlaybackRecovery(getSourceFormat(player.selected?.stream, player.stream?.type === 'Ready' ? player.stream.content : null).resolution);
    const sourceRecoveryPath = getSourceRecoveryPath(player, videoId, { type, id });
    const pauseForRecovery = video.setPaused;
    const recoverPlayback = React.useCallback((resolution, navigationState) => {
        // Every explicit same-video source choice carries the current subtitle preference.
        // Keep an existing valid handoff intact; the destination consumes it once.
        if (getShowSourcesPath(sourceRecoveryPath, { type, id, videoId })
            && !subtitleSourceHandoff.matches(navigationState?.streamioSubtitleSwitch, subtitleSwitch)) {
            const token = subtitleSourceHandoff.start(subtitleSwitch, getSubtitleSwitchPreference());
            if (token) navigationState = { ...navigationState, streamioSubtitleSwitch: token };
        }
        recoverToSources({
            sourcePath: sourceRecoveryPath, navigate, goBack, managed: managedSourcePreferences, preferenceKey, navigationState,
            localStorage: { getItem: (key) => localStorage.getItem(key), setItem: (key, value) => localStorage.setItem(key, value) },
            storage: { setItem: (key, value) => sessionStorage.setItem(key, value) },
            notifyQuality: (value) => window.dispatchEvent(new CustomEvent('streamio:quality-change', { detail: value })),
            onLeave: () => { pauseForRecovery(true); setStreamGuideOpen(false); },
        }, resolution);
    }, [sourceRecoveryPath, type, id, videoId, getSubtitleSwitchPreference, subtitleSwitch, navigate, goBack, managedSourcePreferences, preferenceKey, pauseForRecovery]);
    usePlaybackMonitor({ player, video, routeFocused, qualityWarning, external: casting || isCasting(),
        error: playbackFailed, type, videoId });

    const VIDEO_SCALE_LABELS = { contain: t('PLAYER_SCALE_FIT'), cover: t('PLAYER_SCALE_CROP'), fill: t('PLAYER_SCALE_STRETCH') };

    const {
        start: startPlaybackSpeedHold,
        finish: finishPlaybackSpeedHold,
        cancel: cancelPlaybackSpeedHold,
        isActive: isPlaybackSpeedHoldActive,
        consumeClick: consumePlaybackSpeedHoldClick,
    } = usePlaybackSpeedHold(routeFocused && !menusOpen, video.state.stream, video.state.playbackSpeed, setPlaybackSpeed);
    const detailsHold = React.useRef(null);
    const controlBarRef = React.useRef(null);

    const HOLD_DELAY = 400;

    const handleNextVideoNavigation = React.useCallback((video, bingeWatching, ended) => {
        if (ended && !bingeWatching) {
            goBack();
            return;
        }

        const deepLinks = video.deepLinks;
        if (deepLinks.player) {
            navigate(toPath(deepLinks.player), { replace: true });
        } else if (deepLinks.metaDetailsStreams) {
            // A fresh source lookup needs this episode's intent. The chooser still
            // applies account preferences, browser support and ready-source checks.
            const state = episodePlaybackState({ id: video.id, season: video.season,
                episode: video.episode, upcoming: video.upcoming, isEpg: false });
            navigate(toPath(deepLinks.metaDetailsStreams), { replace: true, ...(state ? { state } : {}) });
        }
    }, [navigate, goBack]);

    const introSession = React.useMemo(() => ({ accountId, videoId, selectionKey, selected: video.state.streamSelection, stream: video.state.stream }),
        [accountId, videoId, selectionKey, video.state.streamSelection, video.state.stream]);
    const completedPlaybackSession = React.useRef(null);
    const onEnded = React.useCallback(() => {
        // A paused endpoint seek can finish without emitting native ended. When
        // both arrive, complete this exact loaded session only once.
        if (!isEpg) {
            if (completedPlaybackSession.current === introSession) return;
            completedPlaybackSession.current = introSession;
        }
        ended();

        if (isEpg) {
            return;
        }

        if (player.nextVideo !== null) {
            nextVideo();

            handleNextVideoNavigation(player.nextVideo, profile.settings.bingeWatching, true);
        } else {
            goBack();
        }
    }, [introSession, isEpg, player.nextVideo, profile.settings.bingeWatching, handleNextVideoNavigation, ended, nextVideo, goBack]);

    const onError = React.useCallback((error) => {
        console.error('Player', managedBrowser ? { code: Number.isFinite(error.code) ? error.code : null } : error);
        if (error.critical) {
            setError(error);
        } else {
            toast.show({
                type: 'error',
                title: t('ERROR'),
                message: managedBrowser ? 'A playback problem occurred. Choose another source if playback does not continue.' : error.message,
                timeout: 3000
            });
        }
    }, [managedBrowser, toast, t]);

    const onPlayRequested = React.useCallback(() => {
        setSeeking(false);
        if (stopBeforeLocalPlay()) return;
        playingOnExternalDevice.current = false;
        setPaused(false);
    }, [setPaused, stopBeforeLocalPlay]);

    const onPlayRequestedDebounced = React.useMemo(() => debounce(onPlayRequested, 200), [onPlayRequested]);

    const onPauseRequested = React.useCallback(() => {
        setPaused(true);
    }, [setPaused]);

    const onPauseRequestedDebounced = React.useMemo(() => debounce(onPauseRequested, 200), [onPauseRequested]);
    const { changeMuted } = audioGain;
    const onMuteRequested = React.useCallback(() => {
        changeMuted(true);
    }, [changeMuted]);

    const onUnmuteRequested = React.useCallback(() => {
        restorePlayerSound({ muted: audioGain.muted, volume: audioGain.volume }, audioGain.changeMuted, audioGain.changeVolume);
    }, [audioGain.muted, audioGain.volume, audioGain.changeMuted, audioGain.changeVolume]);

    const onVolumeChangeRequested = audioGain.changeVolume;

    const [autoSkipIntro] = useIntroPreference(accountId);
    const episodeVideo = metaItemContent?.videos?.find((item) => item.id === videoId);
    const { id: episodeId, season, episode } = episodeVideo ?? {};
    const introEpisode = React.useMemo(() => getIntroEpisode({ type, id, videoId, video: { id: episodeId, season, episode } }),
        [type, id, videoId, episodeId, season, episode]);
    const skipIdentity = React.useMemo(() => getSkipIdentity({ type, id, videoId, selected: player.selected }), [type, id, videoId, player.selected]);
    const { saved: savedSegments, save: saveSegments, identityKey: skipIdentityKey } = useSkipSegments(accountId, skipIdentity, video.state.duration);
    const skipControlsAvailable = Boolean(skipIdentity && accountId && accountId === getActiveAccountId() && managedBrowser && routeFocused && !livePlayback && !isCasting() && !playingOnExternalDevice.current);
    const introEligible = Boolean(skipControlsAvailable && !playbackFailed && !qualityWarning && video.state.loaded && canSeek
        && video.state.streamSelection === player.selected);
    const skipActionGate = React.useRef(null);
    const commitSeek = React.useCallback((time) => {
        if (!canSeek) {
            return;
        }
        const target = Math.max(seekStart, Math.min(seekEnd, time));
        setTime(target);
        seek(target, video.state.duration, video.state.manifest?.name);
    }, [canSeek, seekStart, seekEnd, video.state.duration, video.state.manifest, setTime, seek]);
    const confirmIntroSeek = React.useCallback((time) => {
        seek(time, video.state.duration, video.state.manifest?.name);
    }, [seek, video.state.duration, video.state.manifest]);
    const introStart = React.useRef(null);
    const skipProps = { session: introSession, eligible: introEligible, blocked: seeking || blockingMenusOpen,
        playing: video.state.paused === false && !video.state.buffering, time: video.state.time, duration: video.state.duration,
        mediaRef: video.containerRef, seek: video.setTime, confirmSeek: confirmIntroSeek, actionGate: skipActionGate,
        ownsSession: () => accountId === getActiveAccountId() && !isCasting() && !playingOnExternalDevice.current };
    const introControls = useIntroSkip({ ...skipProps, blocked: seeking || menusOpen, identity: introEpisode, suppliedMarker: savedSegments?.intro,
        lookupEnabled: !savedSegments?.intro, runtime: getEpisodeRuntime(episodeVideo?.runtime),
        autoSkip: autoSkipIntro && !savedSegments?.intro,
        freshStart: introStart.current?.selected === player.selected && introStart.current?.time === 0 });
    const outroControls = useIntroSkip({ ...skipProps, identity: null, suppliedMarker: savedSegments?.outro,
        lookupEnabled: false, allowEnd: true, autoSkip: false, runtime: null, onVideoEnd: onEnded });
    const { manualSeek: cancelIntro, shouldReportTime: shouldReportIntroTime, setActionFocused: setIntroActionFocused,
        skip: skipIntro, undo: undoIntro, status: introStatus } = introControls;
    const { manualSeek: cancelOutro, shouldReportTime: shouldReportOutroTime, setActionFocused: setOutroActionFocused,
        skip: skipOutro, undo: undoOutro, status: outroStatus } = outroControls;
    const cancelIntroAutoSkip = React.useCallback(() => { cancelIntro(); cancelOutro(); },
        [cancelIntro, cancelOutro]);
    const shouldReportTime = React.useCallback((time) => shouldReportIntroTime(time) && shouldReportOutroTime(time),
        [shouldReportIntroTime, shouldReportOutroTime]);
    React.useEffect(() => { closeSkipSegmentsMenu(); }, [introSession, routeFocused, closeSkipSegmentsMenu]);
    const {
        time: keyboardSeekTime,
        seekBy: seekByKeyboard,
        seekTo: seekToRequested,
        cancel: cancelKeyboardSeek,
        flush: flushKeyboardSeek,
        release: releaseKeyboardSeek,
    } = useKeyboardSeek({
        time: video.state.time,
        duration: seekEnd,
        minimum: seekStart,
        onSeek: commitSeek,
        setSeeking,
    });
    const onSeekRequested = React.useCallback((time) => {
        cancelIntroAutoSkip();
        seekToRequested(time);
    }, [cancelIntroAutoSkip, seekToRequested]);
    const onOpenSkipSegments = React.useCallback(() => {
        closeMenus();
        cancelIntroAutoSkip();
        cancelKeyboardSeek();
        setImmersed(false);
        openSkipSegmentsMenu();
    }, [closeMenus, cancelIntroAutoSkip, cancelKeyboardSeek, openSkipSegmentsMenu]);
    const onSaveSegments = React.useCallback((ranges) => {
        if (!introEligible || isCasting() || playingOnExternalDevice.current) return false;
        cancelIntroAutoSkip();
        return saveSegments(ranges);
    }, [introEligible, isCasting, cancelIntroAutoSkip, saveSegments]);
    const showSourcesPath = !livePlayback && !qualityWarning && player.selected?.streamRequest?.path?.id === videoId
        ? getShowSourcesPath(sourceRecoveryPath, { type, id, videoId }) : null;
    const showSources = React.useCallback(() => {
        if (!showSourcesPath) return;
        if (video.state.streamSelection === player.selected && !seeking && shouldReportTime(video.state.time)) timeChanged(video.state.time, video.state.duration, video.state.manifest?.name);
        cancelIntroAutoSkip();
        cancelKeyboardSeek();
        onPlayRequestedDebounced.cancel();
        onPauseRequestedDebounced.cancel();
        const preference = getSubtitleSwitchPreference();
        const token = subtitleSourceHandoff.start(subtitleSwitch, preference);
        recoverPlayback(undefined, token ? { streamioSubtitleSwitch: token } : undefined);
    }, [showSourcesPath, getSubtitleSwitchPreference, subtitleSwitch, cancelIntroAutoSkip, shouldReportTime, video.state.streamSelection, player.selected, seeking, timeChanged, video.state.time, video.state.duration,
        video.state.manifest, cancelKeyboardSeek, onPlayRequestedDebounced, onPauseRequestedDebounced, recoverPlayback]);
    const onKeyboardSeekRequested = React.useCallback((offset) => {
        if (!canSeek) {
            return;
        }
        cancelIntroAutoSkip();
        setImmersedDebounced.cancel();
        setImmersed(false);
        seekByKeyboard(offset);
    }, [canSeek, cancelIntroAutoSkip, seekByKeyboard, setImmersedDebounced]);
    const introButtonFocused = React.useRef(false);
    const introActionRef = React.useRef(null);
    const outroActionRef = React.useRef(null);
    const skipPlacement = React.useRef(nextVideoPopupOpen);
    const skipFocusToRestore = React.useRef(null);
    // Capture before React moves the sole action between the floating layer and
    // Up Next. The old DOM button will be removed during that same commit.
    if (skipPlacement.current !== nextVideoPopupOpen && typeof document !== 'undefined') {
        if (introActionRef.current && document.activeElement === introActionRef.current) skipFocusToRestore.current = 'intro';
        else if (outroActionRef.current && document.activeElement === outroActionRef.current) skipFocusToRestore.current = 'outro';
    }
    React.useLayoutEffect(() => {
        skipPlacement.current = nextVideoPopupOpen;
        const action = skipFocusToRestore.current;
        skipFocusToRestore.current = null;
        const target = action === 'intro' ? introActionRef.current : action === 'outro' ? outroActionRef.current : null;
        if (target && document.activeElement === document.body) target.focus({ preventScroll: true });
    }, [nextVideoPopupOpen]);
    const introActionVisible = Boolean(skipIntro || undoIntro || introStatus === 'pending' || introStatus === 'undoing');
    const outroActionVisible = Boolean(skipOutro || undoOutro || outroStatus === 'pending' || outroStatus === 'undoing');
    React.useLayoutEffect(() => {
        if (introActionVisible || outroActionVisible || !introButtonFocused.current) return;
        introButtonFocused.current = false;
        setIntroActionFocused(false);
        setOutroActionFocused(false);
        if (document.activeElement === document.body) {
            controlBarRef.current?.querySelector('button:not([disabled])')?.focus();
        }
    }, [introActionVisible, outroActionVisible, setIntroActionFocused, setOutroActionFocused]);

    const overlayHidden = React.useMemo(() => {
        return !keyboardControlsFocused && keyboardSeekTime === null && immersed && !casting && video.state.paused !== null && !video.state.paused && !menusOpen;
    }, [keyboardControlsFocused, keyboardSeekTime, immersed, casting, video.state.paused, menusOpen]);

    React.useEffect(() => {
        const videoContainerElement = video.containerRef.current;
        const controlBarElement = controlBarRef.current;
        const playerElement = playerRef.current;
        const controlsMenuElement = controlsMenuRef.current;
        const headerElement = playerElement?.querySelector('[data-player-header]');
        if (!videoContainerElement || !controlBarElement || !playerElement) {
            return;
        }

        let active = true;
        const menuLayers = () => Array.from(playerElement.getElementsByClassName(styles['menu-layer']));
        const updateSubtitlesOffsetMinimum = () => {
            if (!active) return;
            // Rectangle ratios retain interface zoom, the raised gap and the safe area.
            const videoRect = videoContainerElement.getBoundingClientRect();
            const playerRect = playerElement.getBoundingClientRect();
            const controlBarTop = controlBarElement.getBoundingClientRect().top;
            const menuClearance = Math.max(0, Math.min(playerRect.height, playerRect.bottom - controlBarTop));
            const menuOffset = playerRect.height > 0 ? menuClearance / playerRect.height * 100 : 0;
            playerElement.style.setProperty('--player-dock-clearance', `${menuOffset}%`);
            // The nested More panel uses CSS pixels; remove interface zoom once.
            const layoutHeight = playerElement.clientHeight || playerRect.height;
            const scale = layoutHeight > 0 && playerRect.height > 0 ? playerRect.height / layoutHeight : 1;
            const availableHeight = Math.max(0, Math.min(playerRect.height, controlBarTop - playerRect.top)) / scale;
            playerElement.style.setProperty('--player-space-above-dock', `${availableHeight}px`);
            const headerClearance = headerElement
                ? Math.max(0, Math.min(playerRect.height, headerElement.getBoundingClientRect().bottom - playerRect.top)) / scale : 0;
            playerElement.style.setProperty('--player-header-clearance', `${headerClearance}px`);
            const controlsMenuRect = controlsMenuOpen && controlsMenuElement?.getClientRects().length
                ? controlsMenuElement.getBoundingClientRect() : null;
            const menuRects = menuLayers().filter((element) => element.getClientRects().length)
                .map((element) => element.getBoundingClientRect());
            if (controlsMenuRect) menuRects.push(controlsMenuRect);
            const subtitlesBoundary = Math.min(controlBarTop, ...menuRects.filter((rect) => rect.height > 0)
                .map((rect) => rect.top - videoRect.height / 100));
            if (video.state.manifest?.props.includes('subtitlesOffsetMinimum')) {
                const clearance = overlayHidden ? 0 : Math.max(0, Math.min(videoRect.height, videoRect.bottom - subtitlesBoundary));
                const offsetMinimum = videoRect.height > 0 ? Math.ceil(clearance / videoRect.height * 100) : 0;
                setSubtitlesOffsetMinimum(offsetMinimum);
            }
        };
        const clearDockClearance = () => {
            active = false;
            playerElement.style.removeProperty('--player-dock-clearance');
            playerElement.style.removeProperty('--player-space-above-dock');
            playerElement.style.removeProperty('--player-header-clearance');
        };

        updateSubtitlesOffsetMinimum();

        const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateSubtitlesOffsetMinimum);
        let observedMenus = new Set();
        const observeMenus = () => {
            if (!resizeObserver) return;
            const next = new Set(menuLayers());
            observedMenus.forEach((element) => { if (!next.has(element)) resizeObserver.unobserve(element); });
            next.forEach((element) => { if (!observedMenus.has(element)) resizeObserver.observe(element); });
            observedMenus = next;
        };
        // Transition mounts its panel after the open-state effect. Watch only this player's direct children.
        const menuObserver = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => {
            if (!active) return;
            observeMenus();
            updateSubtitlesOffsetMinimum();
        });
        menuObserver?.observe(playerElement, { childList: true });
        if (resizeObserver) {
            resizeObserver.observe(videoContainerElement);
            resizeObserver.observe(controlBarElement);
            resizeObserver.observe(playerElement);
            if (controlsMenuElement) resizeObserver.observe(controlsMenuElement);
            if (headerElement) resizeObserver.observe(headerElement);
            observeMenus();
        } else {
            window.addEventListener('resize', updateSubtitlesOffsetMinimum);
        }
        return () => {
            menuObserver?.disconnect();
            resizeObserver?.disconnect();
            if (!resizeObserver) window.removeEventListener('resize', updateSubtitlesOffsetMinimum);
            clearDockClearance();
        };
    }, [overlayHidden, controlsMenuOpen, video.state.manifest, video.containerRef, setSubtitlesOffsetMinimum]);

    const onPlaybackSpeedChanged = React.useCallback((speed) => {
        cancelPlaybackSpeedHold();
        setPlaybackSpeed(speed);
        streamStateChanged({ playbackSpeed: speed });
    }, [cancelPlaybackSpeedHold, setPlaybackSpeed, streamStateChanged]);

    const onVideoScaleChanged = React.useCallback(() => {
        const currentScale = video.state.videoScale || 'contain';
        const currentIndex = VIDEO_SCALES.indexOf(currentScale);
        const nextScale = VIDEO_SCALES[(currentIndex + 1) % VIDEO_SCALES.length];
        setVideoScale(nextScale);
        streamStateChanged({ videoScale: nextScale });
    }, [video.state.videoScale, setVideoScale, streamStateChanged]);

    const onDismissNextVideoPopup = React.useCallback(() => {
        setNextVideoPopupDismissal({ stream: video.state.stream, programId: currentEpgVideo?.id });
    }, [video.state.stream, currentEpgVideo?.id]);

    const onNextVideoRequested = React.useCallback(() => {
        if (isEpg) {
            return;
        }

        if (player.nextVideo !== null) {
            cancelKeyboardSeek();
            nextVideo();

            handleNextVideoNavigation(player.nextVideo, profile.settings.bingeWatching, false);
        }
    }, [player.nextVideo, isEpg, handleNextVideoNavigation, profile.settings, cancelKeyboardSeek, nextVideo]);

    const onVideoClick = React.useCallback(() => {
        if (video.state.paused !== null && !consumePlaybackSpeedHoldClick()) {
            if (video.state.paused) {
                onPlayRequestedDebounced();
            } else {
                onPauseRequestedDebounced();
            }
        }
    }, [video.state.paused, consumePlaybackSpeedHoldClick, onPlayRequestedDebounced, onPauseRequestedDebounced]);

    const onVideoDoubleClick = React.useCallback(() => {
        onPlayRequestedDebounced.cancel();
        onPauseRequestedDebounced.cancel();
        toggleFullscreen();
    }, [toggleFullscreen, onPauseRequestedDebounced, onPlayRequestedDebounced]);

    const onContainerMouseDown = React.useCallback((event) => {
        if (!event.nativeEvent.controlsMenuClosePrevented) {
            closeControlsMenu();
        }
        if (!event.nativeEvent.optionsMenuClosePrevented) {
            closeOptionsMenu();
        }
        if (!event.nativeEvent.subtitlesMenuClosePrevented) {
            closeSubtitlesMenu();
        }
        if (!event.nativeEvent.audioMenuClosePrevented) {
            closeAudioMenu();
        }
        if (!event.nativeEvent.speedMenuClosePrevented) {
            closeSpeedMenu();
        }
        if (!event.nativeEvent.statisticsMenuClosePrevented) {
            closeStatisticsMenu();
        }
        if (!event.nativeEvent.castDevicesMenuClosePrevented) {
            closeCastDevicesMenu();
        }

        closeSideDrawer();
    }, [closeControlsMenu, closeOptionsMenu, closeSubtitlesMenu, closeAudioMenu, closeSpeedMenu, closeStatisticsMenu, closeCastDevicesMenu, closeSideDrawer]);

    const onContainerMouseMove = React.useCallback((event) => {
        setImmersed(false);
        if (!event.nativeEvent.immersePrevented) {
            setImmersedDebounced(true);
        } else {
            setImmersedDebounced.cancel();
        }
    }, [setImmersedDebounced]);

    const onContainerMouseLeave = React.useCallback(() => {
        setImmersedDebounced.cancel();
        setImmersed(true);
    }, [setImmersedDebounced]);

    const onBarMouseMove = React.useCallback((event) => {
        event.nativeEvent.immersePrevented = true;
    }, []);

    const onPlayPause = React.useCallback(() => {
        if (!menusOpen && !nextVideoPopupOpen && video.state.paused !== null) {
            if (video.state.paused) {
                onPlayRequested();
                setSeeking(false);
            } else {
                onPauseRequested();
            }
        }
    }, [menusOpen, nextVideoPopupOpen, video.state.paused, onPauseRequested, onPlayRequested]);

    const onSeekPrev = React.useCallback((event) => {
        if (canSeek && !menusOpen && !nextVideoPopupOpen && video.state.time !== null) {
            const seekDuration = event?.shiftKey ? settings.seekShortTimeDuration : settings.seekTimeDuration;
            const seekTime = video.state.time - seekDuration;
            onSeekRequested(Math.max(seekTime, 0));
        }
    }, [canSeek, menusOpen, nextVideoPopupOpen, video.state.time, onSeekRequested, settings.seekShortTimeDuration, settings.seekTimeDuration]);

    const onSeekNext = React.useCallback((event) => {
        if (canSeek && !menusOpen && !nextVideoPopupOpen && video.state.time !== null) {
            const seekDuration = event?.shiftKey ? settings.seekShortTimeDuration : settings.seekTimeDuration;
            onSeekRequested(video.state.time + seekDuration);
        }
    }, [canSeek, menusOpen, nextVideoPopupOpen, video.state.time, onSeekRequested, settings.seekShortTimeDuration, settings.seekTimeDuration]);

    const onVolumeUp = React.useCallback(() => {
        if (!menusOpen && !nextVideoPopupOpen && video.state.volume !== null) {
            onVolumeChangeRequested(Math.min(audioGain.volume + 5, volumeMaximum));
        }
    }, [menusOpen, nextVideoPopupOpen, video.state.volume, audioGain.volume, volumeMaximum, onVolumeChangeRequested]);

    const onVolumeDown = React.useCallback(() => {
        if (!menusOpen && !nextVideoPopupOpen && video.state.volume !== null) {
            onVolumeChangeRequested(Math.max(audioGain.volume - 5, 0));
        }
    }, [menusOpen, nextVideoPopupOpen, video.state.volume, audioGain.volume, onVolumeChangeRequested]);

    const onGamepadSeekAndVol = React.useCallback((axis) => {
        switch(axis) {
            case 'left': {
                onSeekPrev();
                break;
            }
            case 'right': {
                onSeekNext();
                break;
            }
            case 'up': {
                onVolumeUp();
                break;
            }
            case 'down': {
                onVolumeDown();
                break;
            }
        }
    }, [onSeekPrev, onSeekNext, onVolumeUp, onVolumeDown]);

    useContentGamepadNavigation(playerRef, GAMEPAD_HANDLER_ID);

    React.useEffect(() => {
        gamepad?.on('buttonX', GAMEPAD_HANDLER_ID, onPlayPause);
        gamepad?.on('analogRight', GAMEPAD_HANDLER_ID, onGamepadSeekAndVol);

        return () => {
            gamepad?.off('buttonX', GAMEPAD_HANDLER_ID);
            gamepad?.off('analogRight', GAMEPAD_HANDLER_ID);
        };
    }, [onPlayPause, onGamepadSeekAndVol, gamepad]);

    const playbackLoadGate = React.useRef(createPlaybackLoadGate());
    React.useEffect(() => () => {
        // StrictMode recreates the video engine during its effect replay.
        playbackLoadGate.current = createPlaybackLoadGate();
    }, []);
    const waitingForStreamingServer = streamingServer.settings?.type === 'Loading';
    React.useEffect(() => {
        const decision = playbackLoadGate.current(
            [streamingServer.baseUrl, player.selected, player.stream, streamSubtitles, forceTranscoding, casting, cancelKeyboardSeek, playbackAllowed],
            Boolean(playbackAllowed && player.selected && player.stream?.type === 'Ready' && !waitingForStreamingServer),
        );
        if (decision.reset) {
            setError(null);
            cancelKeyboardSeek();
            unloadVideo();
        }

        if (decision.load) {
            const startTime = !isEpg && player.libraryItem !== null &&
                player.selected.streamRequest !== null &&
                player.selected.streamRequest.path !== null &&
                player.libraryItem.state.video_id === player.selected.streamRequest.path.id ?
                player.libraryItem.state.timeOffset : 0;
            introStart.current = { selected: player.selected, time: startTime };
            loadVideo({
                stream: {
                    ...player.stream.content,
                    subtitles: streamSubtitles
                },
                autoplay: true,
                time: startTime,
                forceTranscoding: forceTranscoding || casting,
                maxAudioChannels: settings.surroundSound ? 32 : 2,
                hardwareDecoding: settings.hardwareDecoding,
                assSubtitlesStyling: settings.assSubtitlesStyling,
                gpuVideoProcessing: settings.gpuVideoProcessing && platform.shell.capabilities.gpuVideoProcessing,
                videoMode: settings.videoMode,
                platform: platform.name,
                streamingServerSettings: getPrivateHttpsPlaybackSettings({
                    pageOrigin: window.location.origin,
                    streamingServerURL: streamingServer.baseUrl ? streamingServer.selected.transportUrl : null,
                    stream: player.stream.content,
                    casting,
                }),
                streamingServerURL: streamingServer.baseUrl ?
                    casting ?
                        streamingServer.baseUrl
                        :
                        streamingServer.selected.transportUrl
                    :
                    null,
                seriesInfo: player.seriesInfo,
            }, {
                chromecastTransport: services.chromecast.active ? services.chromecast.transport : null,
                shellTransport: platform.shell.active ? platform.shell : null,
            }, player.selected);
        }
    }, [
        streamingServer.baseUrl, player.selected, player.stream, streamSubtitles, forceTranscoding, casting,
        cancelKeyboardSeek, playbackAllowed, waitingForStreamingServer, loadVideo, unloadVideo,
        streamingServer.selected?.transportUrl, player.libraryItem, player.seriesInfo, isEpg,
        settings.surroundSound, settings.hardwareDecoding, settings.assSubtitlesStyling,
        settings.gpuVideoProcessing, settings.videoMode, platform.shell, platform.name,
        services.chromecast.active, services.chromecast.transport,
    ]);

    React.useEffect(() => {
        if (player.selected !== null && video.state.streamSelection === player.selected && !seeking
            && shouldReportTime(video.state.time)) {
            timeChanged(video.state.time, video.state.duration, video.state.manifest?.name);
        }
    }, [player.selected, video.state.streamSelection, video.state.time, video.state.duration, video.state.manifest, seeking, shouldReportTime, timeChanged]);

    React.useEffect(() => {
        if (playingOnExternalDevice.current && video.state.paused === false) {
            onPauseRequested();
        } else if (video.state.paused !== null) {
            pausedChanged(video.state.paused);
        }
    }, [video.state.paused, onPauseRequested, pausedChanged]);

    React.useEffect(() => {
        videoParamsChanged(video.state.videoParams);
    }, [video.state.videoParams, videoParamsChanged]);

    React.useEffect(() => {
        if (!isCasting()) playingOnExternalDevice.current = false;
    }, [video.state.stream, isCasting]);

    React.useEffect(() => {
        if (video.state.stream === null || !video.state.manifest?.props.includes('videoScale')) {
            return;
        }

        setVideoScale(player.streamState?.videoScale ?? 'contain');
    }, [player.streamState?.videoScale, video.state.manifest, video.state.stream, setVideoScale]);

    React.useEffect(() => {
        const speed = player.streamState?.playbackSpeed;
        if (video.state.stream === null || !video.state.manifest?.props.includes('playbackSpeed') || typeof speed !== 'number') {
            return;
        }

        setPlaybackSpeed(speed);
    }, [player.streamState?.playbackSpeed, video.state.manifest, video.state.stream, setPlaybackSpeed]);

    React.useEffect(() => {
        if (!Array.isArray(video.state.audioTracks) || video.state.audioTracks.length === 0) {
            closeAudioMenu();
        }
    }, [video.state.audioTracks, closeAudioMenu]);

    React.useEffect(() => {
        if (video.state.playbackSpeed === null) {
            closeSpeedMenu();
        }
    }, [video.state.playbackSpeed, closeSpeedMenu]);

    React.useEffect(() => {
        const toastFilter = (item) => item?.dataset?.type === 'CoreEvent';
        toast.addFilter(toastFilter);
        const onCastStateChange = () => {
            setCasting(services.chromecast.active && services.chromecast.transport.getCastState() === cast.framework.CastState.CONNECTED);
        };
        const onChromecastServiceStateChange = () => {
            onCastStateChange();
            if (services.chromecast.active) {
                services.chromecast.transport.on(
                    cast.framework.CastContextEventType.CAST_STATE_CHANGED,
                    onCastStateChange
                );
            }
        };
        services.chromecast.on('stateChanged', onChromecastServiceStateChange);
        onChromecastServiceStateChange();
        return () => {
            toast.removeFilter(toastFilter);
            services.chromecast.off('stateChanged', onChromecastServiceStateChange);
            if (services.chromecast.active) {
                services.chromecast.transport.off(
                    cast.framework.CastContextEventType.CAST_STATE_CHANGED,
                    onCastStateChange
                );
            }
        };
    }, [services.chromecast, toast]);

    // TV cast events belong to useCastDevice's correlated session controller.
    // Keep the legacy pause behavior only for known external players (e.g. VLC).
    React.useEffect(() => subscribeExternalDevicePlayback(core, playbackDevices, () => {
        playingOnExternalDevice.current = true;
        onPauseRequested();
    }), [core, playbackDevices, onPauseRequested]);

    React.useEffect(() => {
        if (settings.pauseOnMinimize && (platform.shell.state.windowClosed || platform.shell.state.windowHidden)) {
            onPauseRequested();
        }
    }, [settings.pauseOnMinimize, platform.shell.state.windowClosed, platform.shell.state.windowHidden, onPauseRequested]);

    React.useEffect(() => {
        if (video.state.stream === null || typeof player?.title !== 'string') {
            discordTimestamps.current = EMPTY_DISCORD_TIMESTAMPS;
            setActivity(null);
            return;
        }

        const { activity, timestamps } = getPlaybackDiscordActivity({
            title: player.title,
            image: metaItemContent?.poster || metaItemContent?.background || null,
            paused: video.state.paused,
            time: video.state.time,
            duration: video.state.duration,
            timestamps: discordTimestamps.current,
        });

        discordTimestamps.current = timestamps;
        setActivity(activity);
    }, [setActivity, player?.title, metaItemContent, video.state.duration, video.state.paused, video.state.stream, video.state.time]);

    React.useEffect(() => {
        return () => {
            setActivity(null);
        };
    }, [setActivity]);

    useMediaSession(video.state, player, fullscreen, onPlayRequested, onPauseRequested, onNextVideoRequested);

    React.useEffect(() => {
        const onMediaKey = (action) => {
            switch (action) {
                case 'play-pause':
                    if (video.state.paused !== null) {
                        if (video.state.paused) {
                            onPlayRequested();
                        } else {
                            onPauseRequested();
                        }
                    }
                    break;
                case 'play':
                    onPlayRequested();
                    break;
                case 'pause':
                    onPauseRequested();
                    break;
                case 'next-track':
                    if (!isEpg && player.nextVideo !== null) {
                        setTime(0);
                        onNextVideoRequested();
                    }
                    break;
            }
        };
        platform.shell.on('media-key', onMediaKey);
        return () => platform.shell.off('media-key', onMediaKey);
    }, [isEpg, video.state.paused, player.nextVideo, onPlayRequested, onPauseRequested, onNextVideoRequested, platform.shell, setTime]);

    useShortcut('seekForward', React.useCallback((combo) => {
        const seekDuration = combo === 1 ? settings.seekShortTimeDuration : settings.seekTimeDuration;
        onKeyboardSeekRequested(seekDuration);
    }, [settings.seekShortTimeDuration, settings.seekTimeDuration, onKeyboardSeekRequested]), !menusOpen && canSeek);

    useShortcut('seekBackward', React.useCallback((combo) => {
        const seekDuration = combo === 1 ? settings.seekShortTimeDuration : settings.seekTimeDuration;
        onKeyboardSeekRequested(-seekDuration);
    }, [settings.seekShortTimeDuration, settings.seekTimeDuration, onKeyboardSeekRequested]), !menusOpen && canSeek);

    useShortcut('mute', React.useCallback(() => {
        if (audioGain.muted === true || audioGain.volume === 0) {
            onUnmuteRequested();
        } else {
            onMuteRequested();
        }
    }, [onMuteRequested, onUnmuteRequested, audioGain.muted, audioGain.volume]), !menusOpen);

    useShortcut('volume', React.useCallback((combo) => {
        if (video.state.volume !== null) {
            const volume = combo === 0 ? Math.min(audioGain.volume + 5, volumeMaximum) : Math.max(audioGain.volume - 5, 0);
            onVolumeChangeRequested(volume);
        }
    }, [onVolumeChangeRequested, video.state.volume, audioGain.volume, volumeMaximum]), !menusOpen);

    const onAudioMenuRequested = React.useCallback(() => {
        closeMenus();
        if (video.state?.audioTracks?.length > 0) {
            toggleAudioMenu();
        } else if (currentBrowserPlayback) {
            setStreamGuideOpen('sound');
        }
    }, [closeMenus, video.state?.audioTracks?.length, toggleAudioMenu, currentBrowserPlayback]);

    useShortcut('audioMenu', onAudioMenuRequested);

    useShortcut('infoMenu', React.useCallback(() => {
        closeMenus();
        if (player.metaItem?.type === 'Ready') {
            toggleSideDrawer();
        }
    }, [closeMenus, player.metaItem?.type, toggleSideDrawer]));

    useShortcut('speedMenu', React.useCallback(() => {
        closeMenus();
        if (video.state.playbackSpeed !== null) {
            toggleSpeedMenu();
        }
    }, [closeMenus, video.state.playbackSpeed, toggleSpeedMenu]));

    useShortcut('speed', React.useCallback((combo) => {
        if (video.state.playbackSpeed !== null) {
            const speed = combo === 0 ? Math.max(video.state.playbackSpeed - 0.25, 0.25) : Math.min(video.state.playbackSpeed + 0.25, 2);
            onPlaybackSpeedChanged(speed);
        }
    }, [video.state.playbackSpeed, onPlaybackSpeedChanged]), !menusOpen);

    useShortcut('videoScale', onVideoScaleChanged, !menusOpen && video.state.videoScale !== null);

    const selectedStream = player.selected?.stream;
    const statisticsMenuAvailable = statistics.error !== true
        && typeof selectedStream?.infoHash === 'string';

    const finishDetailsHold = React.useCallback(() => {
        const hold = detailsHold.current;
        if (hold === null) return null;

        detailsHold.current = null;
        if (hold.phase === 'pending') {
            clearTimeout(hold.timer);
        } else {
            closeStatisticsMenu();
        }
        return hold.phase;
    }, [closeStatisticsMenu]);

    const releaseDetailsHold = React.useCallback(() => {
        if (finishDetailsHold() !== 'pending') return;

        closeMenus();
        if (statisticsMenuAvailable) {
            toggleStatisticsMenu();
        }
    }, [finishDetailsHold, closeMenus, statisticsMenuAvailable, toggleStatisticsMenu]);

    useShortcut('statisticsMenu', React.useCallback(() => {
        if (detailsHold.current !== null || isPlaybackSpeedHoldActive()) return;

        const hold = { phase: 'pending', timer: null };
        hold.timer = setTimeout(() => {
            hold.phase = 'held';
            hold.timer = null;
            if (statisticsMenuAvailable) {
                closeMenus();
                openStatisticsMenu();
            }
        }, HOLD_DELAY);
        detailsHold.current = hold;
    }, [statisticsMenuAvailable, closeMenus, openStatisticsMenu, isPlaybackSpeedHoldActive]), routeFocused);

    useShortcut('playNext', React.useCallback(() => {
        closeMenus();
        if (!isEpg && player.nextVideo !== null) {
            nextVideo();
            handleNextVideoNavigation(player.nextVideo, false, false);
        }
    }, [isEpg, closeMenus, player.nextVideo, nextVideo, handleNextVideoNavigation]));

    useShortcut('exit', React.useCallback(() => {
        closeMenus();
        // Dismiss the current overlay before treating Escape as leaving playback.
        // A blocked-quality guard still cancels back to sources.
        if (menusOpen && !qualityWarning) {
            if (nextVideoPopupOpen) onDismissNextVideoPopup();
            return;
        }
        // When escExitFullscreen is enabled, FullscreenProvider handles the first
        // Escape press by leaving fullscreen. Only skip navigating back in that case,
        // otherwise Escape would never exit the player in windowed mode.
        if (settings.escExitFullscreen && fullscreen) {
            return;
        }
        goBack();
    }, [closeMenus, menusOpen, qualityWarning, nextVideoPopupOpen, onDismissNextVideoPopup, settings.escExitFullscreen, fullscreen, goBack]));

    React.useLayoutEffect(() => {
        if (!routeFocused) {
            closeControlsMenu();
            finishDetailsHold();
        }

        const isControlEvent = (event) => Boolean(event.target?.closest?.('button, a, input, textarea, select, [role="button"], [role="slider"], [contenteditable="true"]'));
        const onKeyDown = (e) => {
            if (isControlEvent(e)) return;
            const keyboardKey = getKeyboardShortcutKey(e);
            if (keyboardKey !== 'Space' || e.repeat) return;
            if (menusOpen || detailsHold.current !== null || e.ctrlKey || e.metaKey || e.altKey) return;

            startPlaybackSpeedHold('keyboard');
        };

        const onKeyUp = (e) => {
            const keyboardKeys = getKeyboardShortcutKeys(e);

            if (keyboardKeys.includes('KeyD') || keyboardKeys.includes('D')) {
                releaseDetailsHold();
                return;
            }

            if (!keyboardKeys.includes('Space') && !keyboardKeys.includes('ArrowRight') && !keyboardKeys.includes('ArrowLeft')) return;
            if (e.ctrlKey || e.metaKey || e.altKey) {
                if (keyboardKeys.includes('Space')) finishPlaybackSpeedHold('keyboard');
                if (keyboardKeys.includes('ArrowRight') || keyboardKeys.includes('ArrowLeft')) {
                    releaseKeyboardSeek();
                }
                return;
            }

            if (keyboardKeys.includes('ArrowRight') || keyboardKeys.includes('ArrowLeft')) {
                releaseKeyboardSeek();
                setImmersed(false);
                setImmersedDebounced(true);
                return;
            }
            if (keyboardKeys.includes('Space')) {
                const phase = finishPlaybackSpeedHold('keyboard');
                if (!isControlEvent(e) && phase === 'pending' && !menusOpen && video.state.paused !== null) {
                    if (video.state.paused) {
                        onPlayRequested();
                        setSeeking(false);
                    } else {
                        onPauseRequested();
                    }
                }
            }
        };

        const onWheel = ({ deltaY, ctrlKey }) => {
            // Horizontal scrolling and trackpad/browser zoom do not adjust volume.
            if (menusOpen || video.state.volume === null || ctrlKey || deltaY === 0) return;

            if (deltaY > 0) {
                onVolumeChangeRequested(Math.max(audioGain.volume - 5, 0));
            } else {
                if (audioGain.volume < (browserBoostReady ? 200 : 100)) {
                    onVolumeChangeRequested(Math.min(audioGain.volume + 5, browserBoostReady ? 200 : 100));
                }
            }
        };

        const onMouseDownHold = (e) => {
            if (e.button !== 0) return; // left mouse button only
            if (menusOpen || detailsHold.current !== null) return;
            if (controlBarRef.current && controlBarRef.current.contains(e.target)) return;

            startPlaybackSpeedHold('pointer');
        };

        const onMouseUp = (e) => {
            if (e.button !== 0) return;

            finishPlaybackSpeedHold('pointer');
        };

        const onBlur = () => {
            cancelPlaybackSpeedHold();
            finishDetailsHold();
            flushKeyboardSeek();
            setImmersed(false);
            setImmersedDebounced(true);
        };

        if (routeFocused) {
            window.addEventListener('keyup', onKeyUp);
            window.addEventListener('keydown', onKeyDown);
            window.addEventListener('wheel', onWheel);
            window.addEventListener('mousedown', onMouseDownHold);
            window.addEventListener('mouseup', onMouseUp);
            window.addEventListener('blur', onBlur);
        } else {
            cancelKeyboardSeek();
        }
        return () => {
            window.removeEventListener('keyup', onKeyUp);
            window.removeEventListener('keydown', onKeyDown);
            window.removeEventListener('wheel', onWheel);
            window.removeEventListener('mousedown', onMouseDownHold);
            window.removeEventListener('mouseup', onMouseUp);
            window.removeEventListener('blur', onBlur);
        };
    }, [routeFocused, menusOpen, video.state.volume, video.state.paused, audioGain.volume, browserBoostReady, onVolumeChangeRequested, closeControlsMenu, finishDetailsHold, releaseDetailsHold, cancelKeyboardSeek, flushKeyboardSeek, releaseKeyboardSeek, startPlaybackSpeedHold, finishPlaybackSpeedHold, cancelPlaybackSpeedHold, setImmersedDebounced, onPlayRequested, onPauseRequested]);

    React.useEffect(() => {
        video.events.on('error', onError);
        video.events.on('ended', onEnded);

        return () => {
            video.events.off('error', onError);
            video.events.off('ended', onEnded);
        };
    }, [onEnded, onError, video.events]);

    React.useLayoutEffect(() => {
        return () => {
            clearTimeout(detailsHold.current?.timer);
            setImmersedDebounced.cancel();
            onPlayRequestedDebounced.cancel();
            onPauseRequestedDebounced.cancel();
        };
    }, [onPauseRequestedDebounced, onPlayRequestedDebounced, setImmersedDebounced]);

    const skipActions = introEligible && (
        <div className={classnames(styles['intro-actions'], { [styles['inline-skip-actions']]: nextVideoPopupOpen })}>
            <div role={'status'} className={styles['intro-status']}>
                {introStatus === 'skipped' ? introCopy.introSkipped : introStatus === 'failed' ? introCopy.introSkipFailed : introStatus === 'undoFailed' ? introCopy.introUndoFailed : ''}
            </div>
            {introActionVisible && <ControlButton ref={introActionRef}
                label={undoIntro || introStatus === 'undoing' ? introCopy.undoIntro : introCopy.skipIntro}
                aria-disabled={!skipIntro && !undoIntro}
                onClick={undoIntro || skipIntro ? () => { cancelOutro(); (undoIntro ?? skipIntro)(); } : undefined}
                onFocus={() => { introButtonFocused.current = true; setIntroActionFocused(true); }}
                onBlur={() => { introButtonFocused.current = false; setIntroActionFocused(false); }}>
                {undoIntro || introStatus === 'undoing' ? introCopy.undo : introCopy.skipIntro}
            </ControlButton>}
            <div role={'status'} className={styles['intro-status']}>
                {outroStatus === 'skipped' ? introCopy.outroSkipped : outroStatus === 'failed' ? introCopy.outroSkipFailed : outroStatus === 'undoFailed' ? introCopy.outroUndoFailed : ''}
            </div>
            {outroActionVisible && <ControlButton ref={outroActionRef}
                label={undoOutro || outroStatus === 'undoing' ? introCopy.undoOutro : introCopy.skipOutro}
                aria-disabled={!skipOutro && !undoOutro}
                onClick={undoOutro || skipOutro ? () => { cancelIntro(); (undoOutro ?? skipOutro)(); } : undefined}
                onFocus={() => { introButtonFocused.current = true; setOutroActionFocused(true); }}
                onBlur={() => { introButtonFocused.current = false; setOutroActionFocused(false); }}>
                {undoOutro || outroStatus === 'undoing' ? 'Undo' : introCopy.skipOutro}
            </ControlButton>}
        </div>
    );

    return (
        <div ref={playerRef} className={classnames(styles['player-container'], { [styles['overlayHidden']]: overlayHidden })}
            onFocusCapture={(event) => {
                finishPlaybackSpeedHold('keyboard');
                releaseKeyboardSeek();
                setKeyboardControlsFocused(Boolean(event.target.matches?.(':focus-visible')));
            }}
            onBlurCapture={(event) => setKeyboardControlsFocused(Boolean(event.currentTarget.contains(event.relatedTarget) && event.relatedTarget?.matches?.(':focus-visible')))}
            onPointerDownCapture={() => setKeyboardControlsFocused(false)}
            onMouseDown={onContainerMouseDown}
            onMouseMove={onContainerMouseMove}
            onMouseOver={onContainerMouseMove}
            onMouseLeave={onContainerMouseLeave}>
            <Video
                ref={video.containerRef}
                className={styles['layer']}
                onClick={onVideoClick}
                onDoubleClick={onVideoDoubleClick}
            />
            {
                !video.state.loaded ?
                    <div className={classnames(styles['layer'], styles['background-layer'])}>
                        <img className={styles['image']} src={metaItemContent?.background} />
                    </div>
                    :
                    null
            }
            {
                (video.state.buffering || !video.state.loaded) && !playbackFailed && !qualityWarning ?
                    <Buffering
                        ref={bufferingRef}
                        className={classnames(styles['layer'], styles['buffering-layer'])}
                        logo={metaItemContent?.logo}
                        progress={statistics.progress}
                    />
                    :
                    null
            }
            {
                playbackFailed ?
                    <Error
                        ref={errorRef}
                        className={classnames(styles['layer'], styles['error-layer'])}
                        stream={video.state.stream}
                        {...error}
                        recovery={managedBrowser ? {
                            ...recovery,
                            onChooseSource: () => recoverPlayback(),
                            onLowerQuality: () => recoverPlayback(recovery.lowerQuality),
                        } : null}
                    />
                    :
                    null
            }
            {
                menusOpen ?
                    <div className={styles['layer']} />
                    :
                    null
            }
            {
                video.state.volume !== null && overlayHidden ?
                    <VolumeChangeIndicator
                        muted={audioGain.muted}
                        volume={audioGain.volume}
                        browserBoost={browserBoostReady}
                    />
                    :
                    null
            }
            <ContextMenu on={[video.containerRef, bufferingRef, errorRef]} autoClose>
                <OptionsMenu
                    className={classnames(styles['layer'], styles['menu-layer'])}
                    stream={player?.selected?.stream}
                    playbackDevices={playbackDevices}
                    extraSubtitlesTracks={extraSubtitleTracks}
                    selectedExtraSubtitlesTrackId={selectedExtraSubtitleTrackId}
                />
            </ContextMenu>
            <HorizontalNavBar
                data-player-header={true}
                className={classnames(styles['layer'], styles['nav-bar-layer'])}
                title={player.title !== null ? player.title : ''}
                backButton={true}
                fullscreenButton={true}
                hdrInfo={video.state.hdrInfo}
                onMouseMove={onBarMouseMove}
                onMouseOver={onBarMouseMove}
                actions={
                    <>
                        {accountId && videoId && !livePlayback && <button type={'button'} className={styles['stream-path-button']} disabled={!canSeek || video.state.streamSelection !== player.selected} onClick={() => { closeMenus(); setNotesOpen(true); }}>{t('streamioSources:privateNote', { defaultValue: 'Private note' })}</button>}
                        <button type={'button'} className={styles['stream-path-button']} onClick={() => setStreamGuideOpen(true)}>
                            {quality.level === '4k' ? '4K · Details' : 'Playback details'}
                        </button></>
                }
            />
            {notesOpen && accountId && videoId && <PrivatePlaybackNotes key={JSON.stringify([accountId, type, id, videoId])} owner={accountId}
                resource={JSON.stringify(['video', type, id, videoId])} time={video.state.time}
                currentOwner={() => routeFocused && video.state.streamSelection === player.selected && shouldReportTime(video.state.time) && accountId === getActiveAccountId() ? accountId : null}
                onSeek={onSeekRequested} onClose={() => setNotesOpen(false)} />}
            {qualityWarning || streamGuideOpen ? (
                <StreamGuide quality={quality} pathKind={streamPathKind} warning={qualityWarning} videoId={videoId} preferenceKey={preferenceKey}
                    format={getSourceFormat(player.selected?.stream, player.stream?.type === 'Ready' ? player.stream.content : null)}
                    audioTrack={video.state.audioTracks?.find((track) => track.id === video.state.selectedAudioTrackId)?.label}
                    sound={managedBrowser && !qualityWarning ? getSoundRecovery({ ...video.state, muted: audioGain.muted, volume: audioGain.volume }) : null}
                    onRestoreSound={onUnmuteRequested}
                    onChooseAudio={() => { setStreamGuideOpen(false); openAudioMenu(); }}
                    onChooseSource={() => recoverPlayback()}
                    onChoose={recoverPlayback}
                    soundHelpRequested={streamGuideOpen === 'sound'}
                    onContinue={() => { setApprovedSelection(selectionKey); setStreamGuideOpen(false); }}
                    onClose={() => { setStreamGuideOpen(false); if (qualityWarning) goBack(); }} />
            ) : null}
            {!nextVideoPopupOpen && skipActions}
            {skipSegmentsMenuOpen && skipControlsAvailable && <SkipSegmentsMenu
                key={JSON.stringify([accountId, skipIdentityKey, video.state.duration])}
                saved={savedSegments} providerIntro={savedSegments?.intro ? null : introControls.marker} duration={introEligible ? video.state.duration : null}
                currentTime={video.state.time} title={episodeVideo?.title || metaItemContent?.name || id}
                onSave={onSaveSegments} onClose={closeSkipSegmentsMenu} />}
            <ControlBar
                ref={controlBarRef}
                className={classnames(styles['layer'], styles['control-bar-layer'])}
                titleDetails={player.metaItem?.type === 'Ready' ? (
                    <SideDrawerButton
                        ref={sideDrawerButtonRef}
                        hidden={sideDrawerOpen}
                        onClick={() => { closeMenus(); toggleSideDrawer(); }}
                    />
                ) : null}
                paused={video.state.paused}
                time={keyboardSeekTime ?? video.state.time}
                duration={video.state.duration}
                buffered={video.state.buffered}
                volume={audioGain.volume}
                audioBoost={audioGain.controls}
                muted={audioGain.muted}
                playbackSpeed={video.state.playbackSpeed}
                subtitlesTracks={allSubtitleTracks}
                canImportLocalSubtitles={canImportLocalSubtitles}
                audioTracks={video.state.audioTracks}
                canShowSoundHelp={currentBrowserPlayback}
                metaItem={player.metaItem}
                nextVideo={isEpg ? null : player.nextVideo}
                stream={player.selected !== null ? player.selected.stream : null}
                statisticsAvailable={statisticsMenuAvailable}
                onPlayRequested={onPlayRequested}
                onPauseRequested={onPauseRequested}
                onNextVideoRequested={onNextVideoRequested}
                onMuteRequested={onMuteRequested}
                onUnmuteRequested={onUnmuteRequested}
                onVolumeChangeRequested={onVolumeChangeRequested}
                onSeekRequested={onSeekRequested}
                onScrub={cancelIntroAutoSkip}
                onShowSources={showSourcesPath ? showSources : null}
                onOpenSkipSegments={skipControlsAvailable ? onOpenSkipSegments : null}
                onToggleOptionsMenu={toggleOptionsMenu}
                controlsMenuOpen={controlsMenuOpen}
                controlsMenuRef={controlsMenuRef}
                onToggleControlsMenu={() => { closeMenus(); toggleControlsMenu(); }}
                onCloseControlsMenu={closeControlsMenu}
                castMenuOpen={castDevicesMenuOpen}
                onToggleCastDevicesMenu={toggleCastDevicesMenu}
                onToggleSubtitlesMenu={() => { closeMenus(); toggleSubtitlesMenu(); }}
                onToggleAudioMenu={onAudioMenuRequested}
                onToggleSpeedMenu={toggleSpeedMenu}
                videoScale={video.state.videoScale}
                videoScaleLabel={VIDEO_SCALE_LABELS[video.state.videoScale || 'contain']}
                live={livePlayback}
                liveTiming={video.state.live}
                seekable={canSeek}
                buffering={video.state.buffering || !video.state.loaded}
                onVideoScaleChanged={onVideoScaleChanged}
                onToggleStatisticsMenu={toggleStatisticsMenu}
                onToggleSideDrawer={toggleSideDrawer}
                onMouseMove={onBarMouseMove}
                onMouseOver={onBarMouseMove}
                onTouchEnd={onContainerMouseLeave}
            />
            <Indicator
                className={classnames(styles['layer'], styles['indicator-layer'])}
                videoState={video.state}
                disabled={subtitlesMenuOpen || speedMenuOpen}
            />
            {
                nextVideoPopupOpen ?
                    <NextVideoPopup
                        className={classnames(styles['layer'], styles['menu-layer'])}
                        metaItem={metaItemContent}
                        nextVideo={upcomingVideo}
                        skipActions={skipActions}
                        isEpg={isEpg}
                        onDismiss={onDismissNextVideoPopup}
                        onNextVideoRequested={isEpg ? undefined : onNextVideoRequested}
                    />
                    :
                    null
            }
            <Transition when={statisticsMenuOpen} name={'fade'}>
                <StatisticsMenu
                    className={classnames(styles['layer'], styles['menu-layer'])}
                    {...statistics}
                />
            </Transition>
            <Transition when={castDevicesMenuOpen} name={'fade'}>
                <TvPlaybackMenu
                    className={classnames(styles['layer'], styles['menu-layer'])}
                    devices={castDevices}
                    loading={castDevicesLoading}
                    onDeviceSelected={onCastDeviceSelected}
                    containerRef={video.containerRef}
                    shell={platform.shell.active}
                    shellSupported={shellCastSupported}
                    connecting={tvConnecting}
                    connected={tvConnected}
                    stopping={tvStopping}
                    nativeError={tvError}
                    onRefresh={refreshCastDevices}
                    onStop={stopCasting}
                    onClose={closeCastDevicesMenu}
                />
            </Transition>
            <Transition when={sideDrawerOpen} name={'slide-left'}>
                <SideDrawer
                    active={sideDrawerOpen}
                    returnFocusRef={sideDrawerButtonRef}
                    className={classnames(styles['layer'], styles['side-drawer-layer'])}
                    metaItem={metaItemContent}
                    seriesInfo={player.seriesInfo}
                    isEpg={isEpg}
                    closeSideDrawer={closeSideDrawer}
                    selected={player.selected?.streamRequest?.path?.id}
                />
            </Transition>
            <Transition when={subtitlesMenuOpen} name={'fade'}>
                <SubtitlesMenu
                    className={classnames(styles['layer'], styles['menu-layer'])}
                    {...subtitlesMenuProps}
                    playbackTime={video.state.time}
                    playbackSession={video.state.streamSelection}
                />
            </Transition>
            <Transition when={audioMenuOpen} name={'fade'}>
                <AudioMenu
                    className={classnames(styles['layer'], styles['menu-layer'])}
                    audioTracks={video.state.audioTracks}
                    selectedAudioTrackId={video.state.selectedAudioTrackId}
                    onAudioTrackSelected={onAudioTrackSelected}
                />
            </Transition>
            <Transition when={speedMenuOpen} name={'fade'}>
                <SpeedMenu
                    className={classnames(styles['layer'], styles['menu-layer'])}
                    playbackSpeed={video.state.playbackSpeed}
                    onPlaybackSpeedChanged={onPlaybackSpeedChanged}
                />
            </Transition>
            <Transition when={optionsMenuOpen} name={'fade'}>
                <OptionsMenu
                    className={classnames(styles['layer'], styles['menu-layer'])}
                    stream={player.selected?.stream}
                    playbackDevices={playbackDevices}
                    extraSubtitlesTracks={extraSubtitleTracks}
                    selectedExtraSubtitlesTrackId={selectedExtraSubtitleTrackId}
                />
            </Transition>
        </div>
    );
};

const PlayerFallback = () => (
    <div className={classnames(styles['player-container'])} />
);

module.exports = withCoreSuspender(Player, PlayerFallback);
