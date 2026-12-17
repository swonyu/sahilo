// Copyright (C) 2017-2026 Smart code 203358507

import React, { memo, useCallback, useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import classNames from 'classnames';
import Icon from '@stremio/stremio-icons/react';
import { useProfile } from 'stremio/common';
import { getInterfaceRect } from 'stremio/common/interfaceScale';
import Button from 'stremio/components/Button';
import Image from 'stremio/components/Image';
import Popup from 'stremio/components/Popup';
import ProgressBar from 'stremio/components/ProgressBar';
import WatchedBadge from 'stremio/components/WatchedBadge';
import useRowMenu from '../useRowMenu';
import useEpisodeNavigation from '../useEpisodeNavigation';
import { formatDate, hidesSpoiler, spoilerSafeVideo } from '../format';
import { getScrollParent } from './useScrollMemory';
import styles from './Video.less';

type Props = {
    video: Video,
    poster?: string | null,
    background?: string | null,
    selected: boolean,
    seasonWatched: boolean,
    minutesLeft: number | null,
    onSelect: () => void,
    onMarkVideoWatched: (video: Pick<Video, 'id' | 'released'>, watched: boolean) => void,
    onMarkSeasonWatched: (season: number, watched: boolean) => void,
};

type LabelProps = React.ComponentProps<typeof Button> & {
    ref: React.Ref<HTMLDivElement>,
};

const Video = ({ video, poster, background, selected, seasonWatched, minutesLeft, onSelect, onMarkVideoWatched, onMarkSeasonWatched }: Props) => {
    const { t, i18n } = useTranslation();
    const profile = useProfile();
    const { openEpisode } = useEpisodeNavigation();
    const { open, openMenu, closeMenu, toggleMenu, labelProps, menuProps } = useRowMenu();
    const menuId = useId();
    const rowRef = useRef<HTMLDivElement>(null);

    const { id, title, thumbnail, season, episode, released, upcoming, watched, progress, scheduled, deepLinks } = spoilerSafeVideo(video, profile.settings.hideSpoilers);
    const actionsLabel = t('EPISODE_ACTIONS_FOR_TITLE', { defaultValue: 'Episode actions for {{title}}', title: title || id });
    const onMenuKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
            event.preventDefault();
            event.stopPropagation();
            openMenu();
        }
    }, [openMenu]);
    const onActionsClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
        event.currentTarget.focus({ preventScroll: true });
        toggleMenu();
    }, [toggleMenu]);
    const hasProgress = typeof progress === 'number' && progress > 0;
    const blurThumbnail = hidesSpoiler(video, profile.settings.hideSpoilers);
    const releasedLabel = formatDate(released, i18n.language);
    const shouldScroll = selected && (!watched || hasProgress);
    const renderThumbnailFallback = useCallback(() => (
        <div className={styles['thumbnail-empty']} aria-hidden={'true'}>
            <Icon className={styles['thumbnail-empty-icon']} name={'tv'} />
            <span>{typeof episode === 'number' ? `Episode ${episode}` : 'Preview unavailable'}</span>
            <small>{t('ILLUSTRATED_PLACEHOLDER', { defaultValue: 'Illustrated placeholder' })}</small>
        </div>
    ), [episode, t]);

    useEffect(() => {
        const row = rowRef.current;
        const scrollParent = shouldScroll ? getScrollParent(row) : null;
        if (!row || !scrollParent) {
            return;
        }

        const rowBounds = getInterfaceRect(row);
        const listBounds = getInterfaceRect(scrollParent);
        const offset = rowBounds.top < listBounds.top ?
            rowBounds.top - listBounds.top
            :
            Math.max(0, rowBounds.bottom - listBounds.bottom);
        if (offset !== 0) {
            scrollParent.scrollTo({ top: scrollParent.scrollTop + offset, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 'auto' : 'smooth' });
        }
    }, [shouldScroll]);

    const handleClick = useCallback(() => {
        onSelect();
        openEpisode(deepLinks.metaDetailsStreams, video);
    }, [onSelect, openEpisode, deepLinks.metaDetailsStreams, video]);

    const handleWatchClick = useCallback((event: React.MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
        handleClick();
    }, [closeMenu, handleClick]);

    const handleToggleWatched = useCallback((event: React.MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
        onMarkVideoWatched({ id, released }, !watched);
    }, [closeMenu, onMarkVideoWatched, id, released, watched]);

    const handleToggleSeasonWatched = useCallback((event: React.MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
        onMarkSeasonWatched(season!, !seasonWatched);
    }, [closeMenu, onMarkSeasonWatched, season, seasonWatched]);

    const renderLabel = useCallback(({ className, children, ref, ...props }: LabelProps) => (
        <div ref={ref} className={className}>
            <Button
                {...props}
                className={classNames(styles['video'], { [styles['selected']]: selected, [styles['watched']]: watched })}
                title={title}
                onKeyDown={onMenuKeyDown}
            >
                <div className={styles['thumbnail']}>
                    <Image
                        className={classNames(styles['image'], { [styles['blurred']]: blurThumbnail })}
                        src={thumbnail ?? undefined}
                        fallbackSources={blurThumbnail ? [] : [poster, background]}
                        alt={''}
                        renderFallback={renderThumbnailFallback}
                    />
                    {
                        watched ?
                            <WatchedBadge className={styles['watched-badge']} />
                            :
                            null
                    }
                    {
                        hasProgress ?
                            <ProgressBar className={styles['progress']} value={progress} />
                            :
                            null
                    }
                </div>
                <div className={styles['info']}>
                    <div className={styles['title']}>
                        {typeof episode === 'number' ? `${episode}. ` : null}
                        {title.length > 0 ? title : id}
                    </div>
                    <div className={styles['meta']}>
                        {
                            releasedLabel !== null ?
                                <span>{releasedLabel}</span>
                                :
                                scheduled ?
                                    <span>{t('TBA')}</span>
                                    :
                                    null
                        }
                        {
                            hasProgress && minutesLeft !== null ?
                                <span className={styles['time-left']}>{t('CONTINUE_WATCHING_TIME_LEFT', { minutes: minutesLeft })}</span>
                                :
                                null
                        }
                        {
                            upcoming && !watched ?
                                <span className={styles['upcoming']}>{t('UPCOMING')}</span>
                                :
                                null
                        }
                    </div>
                </div>
            </Button>
            <button type={'button'} className={styles['actions-button']} aria-label={actionsLabel}
                aria-haspopup={'dialog'} aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={onActionsClick}>
                <Icon className={styles['actions-icon']} name={'more-vertical'} aria-hidden={true} />
            </button>
            {children}
        </div>
    ), [selected, watched, title, thumbnail, poster, background, renderThumbnailFallback, blurThumbnail, hasProgress, progress, episode, id, releasedLabel, scheduled, minutesLeft, upcoming, t, actionsLabel, open, menuId, onActionsClick, onMenuKeyDown]);

    const renderMenu = useCallback(() => (
        <div className={styles['menu']} id={menuId} role={'dialog'} aria-label={actionsLabel} {...menuProps}>
            <Button className={styles['option']} title={t('CTX_WATCH')} onClick={handleWatchClick}>
                <div className={styles['option-label']}>{t('CTX_WATCH')}</div>
            </Button>
            <Button className={styles['option']} title={watched ? t('CTX_MARK_NON_WATCHED') : t('CTX_MARK_WATCHED')} onClick={handleToggleWatched}>
                <div className={styles['option-label']}>{watched ? t('CTX_MARK_NON_WATCHED') : t('CTX_MARK_WATCHED')}</div>
            </Button>
            {
                typeof season === 'number' ?
                    <Button className={styles['option']} title={seasonWatched ? t('CTX_UNMARK_REST') : t('CTX_MARK_REST')} onClick={handleToggleSeasonWatched}>
                        <div className={styles['option-label']}>{seasonWatched ? t('CTX_UNMARK_REST') : t('CTX_MARK_REST')}</div>
                    </Button>
                    :
                    null
            }
        </div>
    ), [menuProps, handleWatchClick, handleToggleWatched, handleToggleSeasonWatched, watched, season, seasonWatched, t, menuId, actionsLabel]);

    return (
        <div ref={rowRef} className={styles['row']}>
            <Popup
                {...labelProps}
                open={open}
                portal={true}
                autoFocus={true}
                menuClassName={styles['menu-container']}
                renderLabel={renderLabel}
                renderMenu={renderMenu}
                onClick={handleClick}
                onCloseRequest={closeMenu}
            />
        </div>
    );
};

export default memo(Video);
