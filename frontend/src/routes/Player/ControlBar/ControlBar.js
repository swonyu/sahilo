// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: Icon } = require('@stremio/stremio-icons/react');
const ControlButton = require('./ControlButton');
const SeekBar = require('./SeekBar');
const VolumeSlider = require('./VolumeSlider');
const styles = require('./styles');
const { useBinaryState, usePlatform } = require('stremio/common');
const { t } = require('i18next');
const { workspaceUiCopy } = require('stremio/common/workspaceUiCopy');
const { showSources, skipSegmentsTitle } = workspaceUiCopy('en');

const VIDEO_SCALE_ICONS = {
    contain: 'video-scale-fit',
    cover: 'video-scale-crop',
    fill: 'video-scale-stretch'
};

const ControlBar = React.forwardRef(({
    className,
    titleDetails,
    paused,
    time,
    duration,
    buffered,
    volume,
    audioBoost,
    muted,
    playbackSpeed,
    subtitlesTracks,
    canImportLocalSubtitles,
    audioTracks,
    canShowSoundHelp = false,
    metaItem,
    nextVideo,
    stream,
    statisticsAvailable,
    onPlayRequested,
    onPauseRequested,
    onNextVideoRequested,
    onMuteRequested,
    onUnmuteRequested,
    onVolumeChangeRequested,
    onSeekRequested,
    onScrub,
    onShowSources,
    onOpenSkipSegments,
    onToggleSubtitlesMenu,
    onToggleAudioMenu,
    onToggleSpeedMenu,
    onToggleSideDrawer,
    onToggleOptionsMenu,
    controlsMenuOpen,
    controlsMenuRef,
    onToggleControlsMenu,
    onCloseControlsMenu,
    castMenuOpen,
    onToggleCastDevicesMenu,
    videoScale,
    videoScaleLabel,
    live,
    liveTiming,
    seekable,
    buffering,
    onVideoScaleChanged,
    onToggleStatisticsMenu,
    onTouchEnd,
    ...props
}, ref) => {
    const platform = usePlatform();
    const [localButtonsMenuOpen, , closeLocalButtonsMenu, toggleLocalButtonsMenu] = useBinaryState(false);
    const buttonsMenuOpen = typeof controlsMenuOpen === 'boolean' ? controlsMenuOpen : localButtonsMenuOpen;
    const closeButtonsMenu = onCloseControlsMenu || closeLocalButtonsMenu;
    const toggleButtonsMenu = onToggleControlsMenu || toggleLocalButtonsMenu;
    const buttonsMenuTrigger = React.useRef(null);
    const onControlsMouseDown = React.useCallback((event) => {
        event.nativeEvent.controlsMenuClosePrevented = true;
    }, []);
    React.useLayoutEffect(() => {
        if (!buttonsMenuOpen) return;
        const trigger = buttonsMenuTrigger.current;
        if (!trigger) return;
        let active = true;
        let ownsFocus = document.hasFocus() && document.activeElement === trigger;
        const releaseFocus = () => { ownsFocus = false; };
        const onFocusIn = (event) => {
            if (!active) return;
            if (event.target === document.body && !trigger.getClientRects().length && document.hasFocus()) return;
            ownsFocus = document.hasFocus() && event.target === trigger;
        };
        const onFocusOut = (event) => {
            if (event.target === trigger && (
                (event.relatedTarget && event.relatedTarget !== document.body)
                || trigger.getClientRects().length || !document.hasFocus()
            )) releaseFocus();
        };
        const onPointerDown = (event) => {
            if (!trigger.contains(event.target)) releaseFocus();
        };
        const closeWhenInline = () => {
            if (!active || buttonsMenuTrigger.current !== trigger || !trigger.isConnected || trigger.getClientRects().length) return;
            // CSS may move focus to body before the resize event hides this menu.
            const restoreFocus = ownsFocus && document.hasFocus()
                && (document.activeElement === trigger || document.activeElement === document.body);
            releaseFocus();
            closeButtonsMenu();
            if (restoreFocus) {
                Array.from(trigger.parentElement?.querySelectorAll('button:not([disabled])') || [])
                    .find((button) => button !== trigger && button.isConnected && button.getClientRects().length
                        && window.getComputedStyle(button).visibility === 'visible')?.focus({ preventScroll: true });
            }
        };
        closeWhenInline();
        window.addEventListener('resize', closeWhenInline);
        window.addEventListener('focusin', onFocusIn);
        window.addEventListener('focusout', onFocusOut);
        window.addEventListener('pointerdown', onPointerDown, true);
        window.addEventListener('blur', releaseFocus);
        return () => {
            active = false;
            releaseFocus();
            window.removeEventListener('resize', closeWhenInline);
            window.removeEventListener('focusin', onFocusIn);
            window.removeEventListener('focusout', onFocusOut);
            window.removeEventListener('pointerdown', onPointerDown, true);
            window.removeEventListener('blur', releaseFocus);
        };
    }, [buttonsMenuOpen, closeButtonsMenu]);
    const onButtonsKeyDown = (event) => {
        if (event.key !== 'Escape' || !buttonsMenuOpen || !buttonsMenuTrigger.current?.getClientRects().length) return;
        event.preventDefault();
        event.stopPropagation();
        closeButtonsMenu();
        buttonsMenuTrigger.current.focus();
    };
    const onButtonsMenuClick = (event) => {
        const trigger = buttonsMenuTrigger.current;
        if (trigger?.getClientRects().length && event.currentTarget.contains(document.activeElement)) {
            trigger.focus();
        }
        closeButtonsMenu();
    };
    const onSubtitlesButtonMouseDown = React.useCallback((event) => {
        event.nativeEvent.subtitlesMenuClosePrevented = true;
    }, []);
    const onAudioButtonMouseDown = React.useCallback((event) => {
        event.nativeEvent.audioMenuClosePrevented = true;
    }, []);
    const onSpeedButtonMouseDown = React.useCallback((event) => {
        event.nativeEvent.speedMenuClosePrevented = true;
    }, []);
    const onVideosButtonMouseDown = React.useCallback((event) => {
        event.nativeEvent.videosMenuClosePrevented = true;
    }, []);
    const onOptionsButtonMouseDown = React.useCallback((event) => {
        event.nativeEvent.optionsMenuClosePrevented = true;
    }, []);
    const onStatisticsButtonMouseDown = React.useCallback((event) => {
        event.nativeEvent.statisticsMenuClosePrevented = true;
    }, []);
    const onCastDevicesButtonMouseDown = React.useCallback((event) => {
        event.nativeEvent.castDevicesMenuClosePrevented = true;
    }, []);
    const onPlayPauseButtonClick = React.useCallback(() => {
        if (typeof paused !== 'boolean') return;
        if (paused) {
            if (typeof onPlayRequested === 'function') {
                onPlayRequested();
            }
        } else {
            if (typeof onPauseRequested === 'function') {
                onPauseRequested();
            }
        }
    }, [paused, onPlayRequested, onPauseRequested]);
    const onNextVideoButtonClick = React.useCallback(() => {
        if (nextVideo && typeof onNextVideoRequested === 'function') {
            onNextVideoRequested();
        }
    }, [nextVideo, onNextVideoRequested]);
    const soundOff = muted === true || volume === 0;
    const onMuteButtonClick = React.useCallback(() => {
        if (typeof muted !== 'boolean') return;
        if (soundOff) {
            if (typeof onUnmuteRequested === 'function') {
                onUnmuteRequested();
            }
        } else {
            if (typeof onMuteRequested === 'function') {
                onMuteRequested();
            }
        }
    }, [muted, soundOff, onMuteRequested, onUnmuteRequested]);
    const onChromecastButtonClick = React.useCallback(() => {
        onToggleCastDevicesMenu?.();
    }, [onToggleCastDevicesMenu]);
    const boostButton = audioBoost ? (
        <button type={'button'} className={styles['audio-boost-button']}
            disabled={audioBoost.phase === 'checking'} aria-pressed={audioBoost.phase === 'ready'}
            aria-label={audioBoost.phase === 'ready' ? t('streamioSources:gainDisableLabel', { defaultValue: 'Turn off audio boost' }) : t('streamioSources:gainEnableLabel', { defaultValue: 'Enable audio boost up to 200%' })}
            title={audioBoost.phase === 'unavailable' ? t('streamioSources:gainUnavailableHelp', { defaultValue: 'Boost needs a playing source with capturable audio. Ordinary audio is unchanged; click to retry.' }) : t('streamioSources:gainHelp', { defaultValue: 'Audio boost is optional. 100% is normal volume; maximum 200%.' })}
            onClick={audioBoost.phase === 'ready' ? audioBoost.reset : audioBoost.enable}>
            {audioBoost.phase === 'checking' ? t('streamioSources:gainChecking', { defaultValue: 'Checking…' }) : audioBoost.phase === 'ready' ? t('streamioSources:gainReset', { defaultValue: 'Reset boost' }) : audioBoost.phase === 'unavailable' ? t('streamioSources:gainRetry', { defaultValue: 'Retry boost' }) : t('streamioSources:gainEnable', { defaultValue: 'Boost' })}
        </button>
    ) : null;
    const soundHelpAvailable = Boolean(canShowSoundHelp && stream && (!Array.isArray(audioTracks) || audioTracks.length === 0));
    return (
        <div ref={ref} {...props} data-controls-menu-open={buttonsMenuOpen} onTouchStart={props.onMouseOver} onTouchMove={props.onMouseMove} onTouchEnd={onTouchEnd} className={classnames(className, styles['control-bar-container'])}>
            <SeekBar
                className={styles['seek-bar']}
                time={time}
                duration={duration}
                buffered={buffered}
                onSeekRequested={onSeekRequested}
                onScrub={onScrub}
                playbackSpeed={playbackSpeed}
                live={live}
                liveTiming={liveTiming}
                paused={paused}
                onPlayRequested={onPlayRequested}
                seekable={seekable}
                buffering={buffering}
            />
            <div className={styles['control-bar-buttons-container']} onKeyDown={onButtonsKeyDown}>
                <div className={styles['transport-controls']} role={'group'} aria-label={'Playback'}>
                    <ControlButton className={classnames(styles['control-bar-button'], styles['play-pause-button'])} disabled={typeof paused !== 'boolean'}
                        label={paused === false ? t('PLAYER_PAUSE') : t('PLAYER_PLAY')} onClick={onPlayPauseButtonClick}>
                        <Icon className={styles['icon']} name={paused === false ? 'pause' : 'play'} aria-hidden={true} />
                    </ControlButton>
                    {nextVideo && (
                        <ControlButton className={styles['control-bar-button']} label={t('PLAYER_NEXT_VIDEO')} onClick={onNextVideoButtonClick}>
                            <Icon className={styles['icon']} name={'next'} aria-hidden={true} />
                        </ControlButton>
                    )}
                    <ControlButton className={styles['control-bar-button']} disabled={typeof muted !== 'boolean'}
                        label={soundOff ? t('PLAYER_UNMUTE') : t('PLAYER_MUTE')} onClick={onMuteButtonClick}>
                        <Icon
                            className={styles['icon']}
                            aria-hidden={true}
                            name={
                                soundOff ? 'volume-mute' :
                                    !Number.isFinite(volume) ? 'volume-off' :
                                        volume < 30 ? 'volume-low' :
                                            volume < 70 ? 'volume-medium' : 'volume-high'
                            }
                        />
                    </ControlButton>
                    {
                        !platform.isMobile ?
                            <VolumeSlider
                                className={styles['volume-slider']}
                                volume={volume}
                                muted={muted}
                                browserBoost={audioBoost?.phase === 'ready'}
                                onVolumeChangeRequested={onVolumeChangeRequested}
                            />
                            : null
                    }
                    {!platform.isMobile && boostButton}
                    {audioBoost?.phase === 'unavailable' && <span className={styles['audio-boost-status']} role={'status'}>{t('streamioSources:gainUnavailable', { defaultValue: 'Boost unavailable for this source. Ordinary audio is unchanged.' })}</span>}
                </div>
                <div className={styles['spacing']} />
                <div className={styles['essential-controls']} role={'group'} aria-label={titleDetails ? 'Audio, subtitles and title details' : 'Audio and subtitles'}>
                    <ControlButton className={styles['control-bar-button']} disabled={!canImportLocalSubtitles && (!Array.isArray(subtitlesTracks) || subtitlesTracks.length === 0)}
                        label={t('SUBTITLES', { defaultValue: 'Subtitles' })}
                        onMouseDown={onSubtitlesButtonMouseDown} onClick={() => { closeButtonsMenu(); onToggleSubtitlesMenu?.(); }}>
                        <Icon className={styles['icon']} name={'subtitles'} aria-hidden={true} />
                        <span className={styles['control-label']}>{t('SUBTITLES', { defaultValue: 'Subtitles' })}</span>
                    </ControlButton>
                    <ControlButton className={styles['control-bar-button']} disabled={!soundHelpAvailable && (!Array.isArray(audioTracks) || audioTracks.length === 0)}
                        label={soundHelpAvailable ? t('streamioSources:soundTitle', { defaultValue: 'No sound?' }) : t('AUDIO_TRACKS')} onMouseDown={onAudioButtonMouseDown} onClick={() => { closeButtonsMenu(); onToggleAudioMenu?.(); }}>
                        <Icon className={styles['icon']} name={'audio-tracks'} aria-hidden={true} />
                        <span className={styles['control-label']}>{soundHelpAvailable ? t('streamioSources:soundTitle', { defaultValue: 'No sound?' }) : t('AUDIO_TRACKS', { defaultValue: 'Audio' })}</span>
                    </ControlButton>
                    {titleDetails}
                </div>
                <ControlButton ref={buttonsMenuTrigger} className={styles['control-bar-buttons-menu-button']}
                    label={t('PLAYER_MORE_CONTROLS', { defaultValue: 'More playback controls' })}
                    aria-expanded={buttonsMenuOpen} onMouseDown={onControlsMouseDown} onClick={toggleButtonsMenu}>
                    <Icon className={styles['icon']} name={'more-horizontal'} aria-hidden={true} />
                    <span className={styles['control-label']}>{t('MORE', { defaultValue: 'More' })}</span>
                </ControlButton>
                <div ref={controlsMenuRef} className={classnames(styles['control-bar-buttons-menu-container'], { 'open': buttonsMenuOpen })} onMouseDown={onControlsMouseDown} onClick={onButtonsMenuClick} onWheel={(event) => event.stopPropagation()}>
                    {onShowSources && <ControlButton className={classnames(styles['control-bar-button'], styles['sources-button'])}
                        label={showSources} onClick={onShowSources}>{showSources}</ControlButton>}
                    {onOpenSkipSegments && <ControlButton className={classnames(styles['control-bar-button'], styles['sources-button'])}
                        label={skipSegmentsTitle} aria-haspopup={'dialog'} onClick={onOpenSkipSegments}>{skipSegmentsTitle}</ControlButton>}
                    {!platform.isMobile && (
                        <div className={styles['sound-group']} role={'group'} aria-label={t('PLAYER_VOLUME', { defaultValue: 'Volume' })} onClick={(event) => event.stopPropagation()}>
                            <span className={styles['sound-volume-label']}>{t('PLAYER_VOLUME', { defaultValue: 'Volume' })}</span>
                            <span className={styles['sound-volume-percent']}>{Number.isFinite(volume) ? `${Math.round(muted ? 0 : volume)}%` : '—'}</span>
                            <VolumeSlider
                                className={styles['sound-volume-slider']}
                                volume={volume}
                                muted={muted}
                                browserBoost={audioBoost?.phase === 'ready'}
                                onVolumeChangeRequested={onVolumeChangeRequested}
                            />
                            {boostButton}
                            {audioBoost?.phase === 'unavailable' && <span className={styles['audio-boost-status']} role={'status'}>{t('streamioSources:gainUnavailable', { defaultValue: 'Boost unavailable for this source. Ordinary audio is unchanged.' })}</span>}
                        </div>
                    )}
                    {statisticsAvailable && (
                        <ControlButton className={styles['control-bar-button']} label={t('PLAYER_STATISTICS')}
                            onMouseDown={onStatisticsButtonMouseDown} onClick={onToggleStatisticsMenu}>
                            <Icon className={styles['icon']} name={'network'} aria-hidden={true} />
                            <span className={styles['control-label']}>{t('PLAYER_STATISTICS', { defaultValue: 'Statistics' })}</span>
                        </ControlButton>
                    )}
                    <ControlButton className={styles['control-bar-button']} disabled={!Number.isFinite(playbackSpeed)}
                        label={t('PLAYBACK_SPEED')} onMouseDown={onSpeedButtonMouseDown} onClick={onToggleSpeedMenu}>
                        <Icon className={styles['icon']} name={'speed'} aria-hidden={true} />
                        <span className={styles['control-label']}>{t('PLAYBACK_SPEED', { defaultValue: 'Speed' })}</span>
                    </ControlButton>
                    <ControlButton className={styles['control-bar-button']} disabled={typeof onToggleCastDevicesMenu !== 'function'}
                        label={'Play on TV'} aria-haspopup={'dialog'} aria-expanded={Boolean(castMenuOpen)}
                        aria-controls={castMenuOpen ? 'streamio-tv-controls' : undefined}
                        onMouseDown={onCastDevicesButtonMouseDown} onClick={onChromecastButtonClick}>
                        <Icon className={styles['icon']} name={'cast'} aria-hidden={true} />
                        <span className={styles['control-label']}>{t('PLAYER_PLAY_ON_TV', { defaultValue: 'Play on TV' })}</span>
                    </ControlButton>
                    {metaItem?.content?.videos?.length > 0 && (
                        <ControlButton className={styles['control-bar-button']} label={t('EPISODES', { defaultValue: 'Episodes' })}
                            onMouseDown={onVideosButtonMouseDown} onClick={onToggleSideDrawer}>
                            <Icon className={styles['icon']} name={'episodes'} aria-hidden={true} />
                            <span className={styles['control-label']}>{t('EPISODES', { defaultValue: 'Episodes' })}</span>
                        </ControlButton>
                    )}
                    <ControlButton className={styles['control-bar-button']} disabled={!videoScale}
                        label={t('PLAYER_CHANGE_VIDEO_SCALE', { defaultValue: 'Change video scale' })}
                        title={videoScaleLabel} onClick={onVideoScaleChanged}>
                        <Icon className={styles['icon']} name={VIDEO_SCALE_ICONS[videoScale || 'contain']} aria-hidden={true} />
                        <span className={styles['control-label']}>{t('PLAYER_VIDEO_SIZE', { defaultValue: 'Video size' })}</span>
                    </ControlButton>
                    <ControlButton className={styles['control-bar-button']} disabled={!stream}
                        label={t('PLAYER_OPTIONS', { defaultValue: 'Playback options' })}
                        onMouseDown={onOptionsButtonMouseDown} onClick={onToggleOptionsMenu}>
                        <Icon className={styles['icon']} name={'more-horizontal'} aria-hidden={true} />
                        <span className={styles['control-label']}>{t('PLAYER_OPTIONS', { defaultValue: 'Playback options' })}</span>
                    </ControlButton>
                </div>
            </div>
        </div>
    );
});

ControlBar.propTypes = {
    className: PropTypes.string,
    titleDetails: PropTypes.node,
    paused: PropTypes.bool,
    time: PropTypes.number,
    duration: PropTypes.number,
    buffered: PropTypes.number,
    volume: PropTypes.number,
    audioBoost: PropTypes.shape({ phase: PropTypes.string, enable: PropTypes.func, reset: PropTypes.func }),
    muted: PropTypes.bool,
    playbackSpeed: PropTypes.number,
    videoScale: PropTypes.string,
    videoScaleLabel: PropTypes.string,
    live: PropTypes.bool,
    liveTiming: PropTypes.object,
    seekable: PropTypes.bool,
    buffering: PropTypes.bool,
    onVideoScaleChanged: PropTypes.func,
    subtitlesTracks: PropTypes.array,
    canImportLocalSubtitles: PropTypes.bool,
    audioTracks: PropTypes.array,
    canShowSoundHelp: PropTypes.bool,
    metaItem: PropTypes.object,
    nextVideo: PropTypes.object,
    stream: PropTypes.object,
    statisticsAvailable: PropTypes.bool,
    onPlayRequested: PropTypes.func,
    onPauseRequested: PropTypes.func,
    onNextVideoRequested: PropTypes.func,
    onMuteRequested: PropTypes.func,
    onUnmuteRequested: PropTypes.func,
    onVolumeChangeRequested: PropTypes.func,
    onSeekRequested: PropTypes.func,
    onScrub: PropTypes.func,
    onShowSources: PropTypes.func,
    onOpenSkipSegments: PropTypes.func,
    onToggleSubtitlesMenu: PropTypes.func,
    onToggleAudioMenu: PropTypes.func,
    onToggleSpeedMenu: PropTypes.func,
    onToggleSideDrawer: PropTypes.func,
    onToggleOptionsMenu: PropTypes.func,
    controlsMenuOpen: PropTypes.bool,
    controlsMenuRef: PropTypes.object,
    onToggleControlsMenu: PropTypes.func,
    onCloseControlsMenu: PropTypes.func,
    castMenuOpen: PropTypes.bool,
    onToggleCastDevicesMenu: PropTypes.func,
    onToggleStatisticsMenu: PropTypes.func,
    onMouseOver: PropTypes.func,
    onMouseMove: PropTypes.func,
    onTouchEnd: PropTypes.func,
};

module.exports = ControlBar;
