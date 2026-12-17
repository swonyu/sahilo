// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { CONSTANTS, useProfile } = require('stremio/common');
const { Button, Image } = require('stremio/components');
const styles = require('./styles');
const { useTranslation } = require('react-i18next');

const NextVideoPopup = ({ className, metaItem, nextVideo, isEpg, skipActions, onDismiss, onNextVideoRequested }) => {
    const { t } = useTranslation();
    const profile = useProfile();
    const blurPosterImage = profile.settings.hideSpoilers && (metaItem?.type === 'series' || metaItem?.type === 'anime') && !nextVideo?.watched;
    const dismissButtonRef = React.useRef(null);
    const watchNowButtonRef = React.useRef(null);

    const videoName = React.useMemo(() => {
        const title = nextVideo && nextVideo.title || metaItem && metaItem.title;

        return !isEpg &&
            typeof nextVideo?.season === 'number' &&
            typeof nextVideo?.episode === 'number' ?
            `${title} (S${nextVideo.season}E${nextVideo.episode})`
            :
            title;
    }, [isEpg, metaItem, nextVideo]);

    const renderPosterFallback = React.useCallback(() => {
        return typeof metaItem?.type === 'string' ?
            <Icon
                className={styles['placeholder-icon']}
                name={CONSTANTS.ICON_FOR_TYPE.has(metaItem.type) ? CONSTANTS.ICON_FOR_TYPE.get(metaItem.type) : CONSTANTS.ICON_FOR_TYPE.get('other')}
            />
            :
            null;
    }, [metaItem]);

    const onDismissButtonClick = React.useCallback(() => {
        if (typeof onDismiss === 'function') {
            onDismiss();
        }
    }, [onDismiss]);

    const onWatchNowButtonClick = React.useCallback(() => {
        if (isEpg) {
            return;
        }

        if (typeof onNextVideoRequested === 'function') {
            onNextVideoRequested();
        }
    }, [isEpg, onNextVideoRequested]);

    React.useEffect(() => {
        // A newly available episode should preserve deliberate playback or dialog focus.
        const focused = typeof document === 'undefined' ? null : document.activeElement;
        if (focused && focused !== document.body && focused !== dismissButtonRef.current && focused !== watchNowButtonRef.current
            && focused.closest?.('button, a[href], input, select, textarea, video, [role="button"], [role="slider"], '
                + '[role="menu"], [role="dialog"], [contenteditable="true"], [tabindex]:not([tabindex="-1"])')) return;
        if (isEpg && dismissButtonRef.current !== null) {
            dismissButtonRef.current.focus({ preventScroll: true });
            return;
        }

        if (watchNowButtonRef.current !== null) {
            watchNowButtonRef.current.focus({ preventScroll: true });
        }
    }, [isEpg, metaItem?.id, nextVideo?.id]);

    return (
        <div className={classnames(className, styles['next-video-popup-container'])}>
            <div className={styles['poster-container']}>
                <Image
                    className={classnames(styles['poster-image'], { [styles['blurred']]: blurPosterImage })}
                    src={nextVideo?.thumbnail}
                    alt={' '}
                    fallbackSources={[metaItem?.poster, metaItem?.background]}
                    renderFallback={renderPosterFallback}
                />
            </div>
            <div className={styles['info-container']}>
                {skipActions}
                <div className={styles['details-container']}>
                    {
                        typeof metaItem?.name === 'string' ?
                            <div className={styles['name']}>
                                <span className={styles['label']}>{t('PLAYER_NEXT_VIDEO_TITLE_SHORT')}</span> { metaItem.name }
                            </div>
                            :
                            null
                    }
                    {
                        typeof videoName === 'string' ?
                            <div className={styles['title']}>
                                { videoName }
                            </div>
                            :
                            null
                    }
                </div>
                <div className={styles['buttons-container']}>
                    <Button ref={dismissButtonRef} className={classnames(styles['button-container'], styles['dismiss'])} aria-label={t('PLAYER_NEXT_VIDEO_BUTTON_DISMISS')} onClick={onDismissButtonClick}>
                        <Icon className={styles['icon']} name={'close'} />
                        <div className={styles['label']}>{t('PLAYER_NEXT_VIDEO_BUTTON_DISMISS')}</div>
                    </Button>
                    {
                        !isEpg ?
                            <Button ref={watchNowButtonRef} className={classnames(styles['button-container'], styles['play-button'])} aria-label={t('PLAYER_NEXT_VIDEO_BUTTON_WATCH')} onClick={onWatchNowButtonClick}>
                                <Icon className={styles['icon']} name={'play'} />
                                <div className={styles['label']}>{t('PLAYER_NEXT_VIDEO_BUTTON_WATCH')}</div>
                            </Button>
                            :
                            null
                    }
                </div>
            </div>
        </div>
    );
};

NextVideoPopup.propTypes = {
    className: PropTypes.string,
    metaItem: PropTypes.object,
    nextVideo: PropTypes.object,
    isEpg: PropTypes.bool,
    skipActions: PropTypes.node,
    onDismiss: PropTypes.func,
    onNextVideoRequested: PropTypes.func
};

module.exports = NextVideoPopup;
