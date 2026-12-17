// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const { INTERFACE_LANGUAGE } = require('../../common/interfaceLanguage');
const { useTranslation } = require('react-i18next');
const { sourceLanguage } = require('stremio/translations/sourceLanguage');
const { useNavigate } = require('react-router');
const { default: toPath } = require('stremio-router/toPath');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: useRouteFocused } = require('stremio/common/useRouteFocused');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { Button, Image, Popup } = require('stremio/components');
const useBinaryState = require('stremio/common/useBinaryState');
const useProfile = require('stremio/common/useProfile');
const { usePlatform } = require('stremio/common/Platform');
const { formatEpgTimeRange } = require('stremio/common/EPG');
const { getInterfaceRect } = require('stremio/common/interfaceScale');
const VideoPlaceholder = require('./VideoPlaceholder');
const styles = require('./styles');
const { episodePlaybackState } = require('stremio/common/episodeAutoplay');

const VideoLabel = React.forwardRef(({ shouldScroll, ...props }, ref) => {
    React.useEffect(() => {
        if (shouldScroll && ref.current) {
            // Keep selection scrolling inside the list. scrollIntoView also
            // scrolls outer containers while a drawer is translated offscreen.
            let container = ref.current.parentElement;
            while (container && !['auto', 'scroll', 'overlay'].includes(getComputedStyle(container).overflowY)) {
                container = container.parentElement;
            }
            if (container) {
                const itemBounds = getInterfaceRect(ref.current);
                const listBounds = getInterfaceRect(container);
                const top = itemBounds.top < listBounds.top ? itemBounds.top - listBounds.top
                    : Math.max(0, itemBounds.bottom - listBounds.bottom);
                if (top !== 0) container.scrollBy({ top, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 'auto' : 'smooth' });
            }
        }
    }, [shouldScroll, ref]);

    return <Button {...props} ref={ref} />;
});

VideoLabel.propTypes = {
    shouldScroll: PropTypes.bool,
};

const Video = ({ className, id, title, thumbnail, poster, background, season, episode, released, upcoming, watched, progress, scheduled, seasonWatched, selected, deepLinks, isEpg, isNow, startTime, endTime, onSelect, onMarkVideoAsWatched, onMarkSeasonAsWatched, ...props }) => {
    const routeFocused = useRouteFocused();
    const profile = useProfile();
    const navigate = useNavigate();
    const platform = usePlatform();
    const { t, i18n } = useTranslation();
    const hasSourceChooser = !isEpg && typeof deepLinks?.metaDetailsStreams === 'string' && deepLinks.metaDetailsStreams.length > 0;
    const hasPlayerLink = typeof deepLinks?.player === 'string' && deepLinks.player.length > 0;
    const isPlayableEpisode = Boolean(episodePlaybackState({ id, season, episode, upcoming, isEpg }));

    const [menuOpen, openMenu, closeMenu, toggleMenu] = useBinaryState(false);
    const canMarkVideo = typeof onMarkVideoAsWatched === 'function';
    const canMarkSeason = !isEpg && Number.isSafeInteger(season) && season >= 0 && typeof onMarkSeasonAsWatched === 'function';
    const hasMenuActions = hasSourceChooser || hasPlayerLink || canMarkVideo || canMarkSeason;
    const actionsLabel = isEpg ?
        t('PROGRAMME_ACTIONS_FOR_TITLE', { defaultValue: 'Programme actions for {{title}}', title: title || id }) :
        t('EPISODE_ACTIONS_FOR_TITLE', { defaultValue: 'Episode actions for {{title}}', title: title || id });
    const popupLabelOnKeyDown = React.useCallback((event) => {
        if (hasMenuActions && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) {
            event.preventDefault();
            event.stopPropagation();
            openMenu();
        }
    }, [hasMenuActions, openMenu]);
    const actionsOnClick = React.useCallback((event) => {
        event.stopPropagation();
        event.currentTarget.focus({ preventScroll: true });
        toggleMenu();
    }, [toggleMenu]);

    const popupLabelOnMouseUp = React.useCallback((event) => {
        if (hasMenuActions && !event.nativeEvent.togglePopupPrevented) {
            if (event.nativeEvent.ctrlKey || event.nativeEvent.button === 2) {
                event.preventDefault();
                openMenu();
            }
        }
    }, [hasMenuActions, openMenu]);
    const popupLabelOnContextMenu = React.useCallback((event) => {
        if (hasMenuActions && !event.nativeEvent.togglePopupPrevented && !event.nativeEvent.ctrlKey && !event.nativeEvent.shiftKey) {
            event.preventDefault();
        }
    }, [hasMenuActions]);
    const popupLabelOnLongPress = React.useCallback((event) => {
        if (hasMenuActions && event.nativeEvent.pointerType !== 'mouse' && !event.nativeEvent.togglePopupPrevented) {
            toggleMenu();
        }
    }, [hasMenuActions, toggleMenu]);
    const popupMenuOnPointerDown = React.useCallback((event) => {
        event.nativeEvent.togglePopupPrevented = true;
    }, []);
    const popupMenuOnContextMenu = React.useCallback((event) => {
        event.nativeEvent.togglePopupPrevented = true;
        if (!event.nativeEvent.ctrlKey && !event.nativeEvent.shiftKey) {
            event.preventDefault();
        }
    }, []);
    const popupMenuOnClick = React.useCallback((event) => {
        event.nativeEvent.togglePopupPrevented = true;
    }, []);
    const popupMenuOnKeyDown = React.useCallback((event) => {
        event.nativeEvent.buttonClickPrevented = true;
    }, []);
    const toggleWatchedOnClick = React.useCallback((event) => {
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
        if (canMarkVideo) onMarkVideoAsWatched({ id, released }, watched);
    }, [closeMenu, canMarkVideo, onMarkVideoAsWatched, id, released, watched]);
    const toggleWatchedSeasonOnClick = React.useCallback((event) => {
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
        if (canMarkSeason) onMarkSeasonAsWatched(season, seasonWatched);
    }, [closeMenu, canMarkSeason, season, seasonWatched, onMarkSeasonAsWatched]);
    const selectVideo = React.useCallback(() => {
        if (typeof onSelect === 'function') {
            onSelect();
        }
    }, [onSelect]);
    const videoButtonOnClick = React.useCallback(() => {
        selectVideo();

        if (deepLinks && typeof deepLinks.metaDetailsStreams === 'string') {
            navigate(toPath(deepLinks.metaDetailsStreams), { replace: !platform.isMobile, state: episodePlaybackState({ id, season, episode, upcoming, isEpg }) });
        }
    }, [deepLinks, navigate, platform.isMobile, selectVideo, id, season, episode, upcoming, isEpg]);
    const playButtonOnClick = React.useCallback((event) => {
        event.preventDefault();
        event.stopPropagation();
        selectVideo();
        if (hasSourceChooser) {
            navigate(toPath(deepLinks.metaDetailsStreams), { replace: !platform.isMobile, state: episodePlaybackState({ id, season, episode, upcoming, isEpg }) });
        } else if (hasPlayerLink) {
            // Preserve direct playback for live EPG and entries without a chooser route.
            navigate(toPath(deepLinks.player));
        }
    }, [deepLinks, hasSourceChooser, hasPlayerLink, navigate, platform.isMobile, selectVideo, id, season, episode, upcoming, isEpg]);
    const watchFromMenuOnClick = React.useCallback((event) => {
        closeMenu();
        playButtonOnClick(event);
    }, [closeMenu, playButtonOnClick]);
    const playButtonOnKeyDown = React.useCallback((event) => {
        event.stopPropagation();
    }, []);
    const renderLabel = React.useMemo(() => function renderLabel({ className, id, title, thumbnail, episode, released, upcoming, watched, progress, scheduled, children, ref, ...props }) {
        const blurThumbnail = profile.settings.hideSpoilers && typeof season === 'number' && typeof episode === 'number' && !watched;
        const epgTimeRange = isEpg ?
            formatEpgTimeRange(startTime, endTime, INTERFACE_LANGUAGE)
            :
            null;

        return (
            <div className={classnames(className, styles['video-row'])}>
                <VideoLabel {...props} ref={ref} shouldScroll={selected && (!watched || !!progress)}
                    className={classnames(styles['video-container'], { [styles['selected']]: selected, [styles['has-actions']]: hasMenuActions, 'active': menuOpen })}
                    title={title} onKeyDown={popupLabelOnKeyDown}>
                    <div className={styles['thumbnail-container']}>
                        <Image
                            className={classnames(styles['thumbnail'], { [styles['blurred']]: blurThumbnail })}
                            src={thumbnail}
                            fallbackSources={[poster, background]}
                            alt={' '}
                            renderFallback={() => (
                                <div className={styles['thumbnail-placeholder']} aria-hidden={'true'}>
                                    <Icon className={styles['placeholder-icon']} name={'symbol'} />
                                    <span>{t('ARTWORK_UNAVAILABLE', { defaultValue: 'Artwork unavailable' })}</span>
                                    <small>{t('ILLUSTRATED_PLACEHOLDER', { defaultValue: 'Illustrated placeholder' })}</small>
                                </div>
                            )}
                        />
                        {
                            progress !== null && !isNaN(progress) && progress > 0 ?
                                <div className={styles['progress-bar-container']}>
                                    <div className={styles['progress-bar']} style={{ width: `${progress}%` }} />
                                    <div className={styles['progress-bar-background']} />
                                </div>
                                :
                                null
                        }
                    </div>
                    <div className={styles['info-container']}>
                        <div className={styles['title-container']}>
                            {episode !== null && !isNaN(episode) ? `${episode}. ` : null}
                            {typeof title === 'string' && title.length > 0 ? title : id}
                        </div>
                        <div className={styles['flex-row-container']}>
                            {
                                epgTimeRange !== null ?
                                    <div className={styles['released-container']}>
                                        {epgTimeRange}
                                    </div>
                                    :
                                    released instanceof Date && !isNaN(released.getTime()) ?
                                        <div className={styles['released-container']}>
                                            {released.toLocaleString(INTERFACE_LANGUAGE, { year: 'numeric', month: 'short', day: 'numeric' })}
                                        </div>
                                        :
                                        scheduled ?
                                            <div className={styles['released-container']} title={t('TBA')}>
                                                {t('TBA')}
                                            </div>
                                            :
                                            null
                            }
                            <div className={styles['upcoming-watched-container']}>
                                {
                                    upcoming && !watched && !isNow ?
                                        <div className={styles['upcoming-container']}>
                                            <div className={styles['flag-label']}>{t('UPCOMING')}</div>
                                        </div>
                                        :
                                        null
                                }
                                {
                                    isNow ?
                                        <div className={styles['live-container']}>
                                            <div className={styles['flag-label']}>
                                                {t('PLAYER_LIVE', { defaultValue: 'Live' })}
                                            </div>
                                        </div>
                                        :
                                        null
                                }
                                {
                                    watched && !isNow ?
                                        <div className={styles['watched-container']}>
                                            <Icon className={styles['flag-icon']} name={'eye'} />
                                            <div className={styles['flag-label']}>{t('CTX_WATCHED')}</div>
                                        </div>
                                        :
                                        null
                                }
                            </div>
                        </div>
                    </div>
                    {
                        hasSourceChooser || hasPlayerLink ?
                            <Button
                                className={styles['play-button-container']}
                                title={hasSourceChooser && !isPlayableEpisode ? t('streamioSources:chooseSource', { lng: sourceLanguage(i18n.language) }) : t('CTX_WATCH')}
                                onClick={playButtonOnClick}
                                onKeyDown={playButtonOnKeyDown}
                            >
                                <Icon className={styles['play-icon']} name={'play'} />
                            </Button>
                            :
                            null
                    }
                </VideoLabel>
                {hasMenuActions ?
                    <button type={'button'} className={styles['actions-button']} aria-label={actionsLabel}
                        aria-haspopup={'dialog'} aria-expanded={menuOpen} onClick={actionsOnClick}>
                        <Icon className={styles['actions-icon']} name={'more-vertical'} aria-hidden={true} />
                    </button> : null}
                {children}
            </div>
        );
    }, [poster, background, hasSourceChooser, hasPlayerLink, isPlayableEpisode, playButtonOnClick, playButtonOnKeyDown, selected, menuOpen, endTime, isEpg, isNow, profile.settings.hideSpoilers, season, startTime, t, i18n.language, hasMenuActions, actionsLabel, actionsOnClick, popupLabelOnKeyDown]);
    const renderMenu = React.useMemo(() => function renderMenu() {
        return (
            <div className={styles['context-menu-content']} role={'dialog'} aria-label={actionsLabel}
                onPointerDown={popupMenuOnPointerDown} onContextMenu={popupMenuOnContextMenu} onClick={popupMenuOnClick} onKeyDown={popupMenuOnKeyDown}>
                {hasSourceChooser || hasPlayerLink ?
                    <Button className={styles['context-menu-option-container']} title={t('CTX_WATCH')} onClick={watchFromMenuOnClick}>
                        <div className={styles['context-menu-option-label']}>{t('CTX_WATCH')}</div>
                    </Button> : null}
                {canMarkVideo ?
                    <Button className={styles['context-menu-option-container']} title={watched ? t('CTX_MARK_NON_WATCHED') : t('CTX_MARK_WATCHED')} onClick={toggleWatchedOnClick}>
                        <div className={styles['context-menu-option-label']}>{watched ? t('CTX_MARK_NON_WATCHED') : t('CTX_MARK_WATCHED')}</div>
                    </Button> : null}
                {canMarkSeason ?
                    <Button className={styles['context-menu-option-container']} title={seasonWatched ? t('CTX_UNMARK_REST') : t('CTX_MARK_REST')} onClick={toggleWatchedSeasonOnClick}>
                        <div className={styles['context-menu-option-label']}>{seasonWatched ? t('CTX_UNMARK_REST') : t('CTX_MARK_REST')}</div>
                    </Button> : null}
            </div>
        );
    }, [watched, seasonWatched, toggleWatchedOnClick, toggleWatchedSeasonOnClick, canMarkVideo, canMarkSeason,
        hasSourceChooser, hasPlayerLink, watchFromMenuOnClick, actionsLabel, popupMenuOnPointerDown, popupMenuOnContextMenu, popupMenuOnClick, popupMenuOnKeyDown, t]);
    React.useEffect(() => {
        if (!routeFocused) {
            closeMenu();
        }
    }, [routeFocused, closeMenu]);
    return (
        <Popup
            className={className}
            id={id}
            title={title}
            thumbnail={thumbnail}
            episode={episode}
            released={released}
            upcoming={upcoming}
            watched={watched}
            progress={progress}
            scheduled={scheduled}
            isEpg={isEpg}
            isNow={isNow}
            startTime={startTime}
            endTime={endTime}
            onClick={videoButtonOnClick}
            {...props}
            onMouseUp={popupLabelOnMouseUp}
            onLongPress={popupLabelOnLongPress}
            onContextMenu={popupLabelOnContextMenu}
            open={menuOpen}
            portal={true}
            autoFocus={true}
            menuClassName={styles['episode-menu']}
            onCloseRequest={closeMenu}
            renderLabel={renderLabel}
            renderMenu={renderMenu}
        />
    );
};

Video.Placeholder = VideoPlaceholder;

Video.propTypes = {
    className: PropTypes.string,
    id: PropTypes.string,
    title: PropTypes.string,
    thumbnail: PropTypes.string,
    poster: PropTypes.string,
    background: PropTypes.string,
    season: PropTypes.number,
    episode: PropTypes.number,
    released: PropTypes.instanceOf(Date),
    upcoming: PropTypes.bool,
    watched: PropTypes.bool,
    progress: PropTypes.number,
    scheduled: PropTypes.bool,
    isEpg: PropTypes.bool,
    isNow: PropTypes.bool,
    startTime: PropTypes.oneOfType([
        PropTypes.string,
        PropTypes.instanceOf(Date)
    ]),
    endTime: PropTypes.oneOfType([
        PropTypes.string,
        PropTypes.instanceOf(Date)
    ]),
    seasonWatched: PropTypes.bool,
    selected: PropTypes.bool,
    deepLinks: PropTypes.shape({
        metaDetailsStreams: PropTypes.string,
        player: PropTypes.string
    }),
    onSelect: PropTypes.func,
    onMarkVideoAsWatched: PropTypes.func,
    onMarkSeasonAsWatched: PropTypes.func,
};

module.exports = Video;
