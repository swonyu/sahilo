// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { useTranslation } = require('react-i18next');
const { useHover } = require('react-aria/useHover');
const filterInvalidDOMProps = require('filter-invalid-dom-props').default;
const { useNavigateWithOrigin } = require('stremio-router');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { default: ActionMenu } = require('stremio/components/ActionMenu');
const { default: Button } = require('stremio/components/Button');
const { default: Image } = require('stremio/components/Image');
const Multiselect = require('stremio/components/Multiselect');
const { default: WatchedBadge } = require('stremio/components/WatchedBadge');
const useBinaryState = require('stremio/common/useBinaryState');
const { default: getMetaDetailsHref } = require('stremio/common/getMetaDetailsHref');
const { ICON_FOR_TYPE } = require('stremio/common/CONSTANTS');
const getMetaItemLabels = require('./getMetaItemLabels');
const { illustrationFor } = require('../../common/artworkFallback');
const styles = require('./styles');

const MetaItem = React.memo(({ className, type, name, releaseInfo, poster, background, posterShape, posterChangeCursor, progress, newVideos, options, actionMenu, deepLinks, href: customHref, dataset, optionOnSelect, onDismissClick, playHref, watched, live, ...props }) => {
    const { t } = useTranslation();
    const { releaseLabel, typeLabel, accessibleName } = getMetaItemLabels({ name, type, releaseInfo });
    const artwork = poster && typeof poster === 'object' ? poster : { src: poster, shape: posterShape, changeCursor: posterChangeCursor };
    const { navigateWithOrigin } = useNavigateWithOrigin();
    const [menuOpen, onMenuOpen, onMenuClose] = useBinaryState(false);
    const { hoverProps, isHovered } = useHover({});
    const href = React.useMemo(() => {
        return typeof customHref === 'string' ? customHref : getMetaDetailsHref(deepLinks);
    }, [customHref, deepLinks]);
    const { onClick } = props;
    const metaItemOnClick = React.useCallback((event) => {
        if (typeof onClick === 'function') {
            onClick(event);
        }

        if (
            !event.defaultPrevented &&
            event.button === 0 &&
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey &&
            (!event.currentTarget.target || event.currentTarget.target === '_self') &&
            typeof href === 'string'
        ) {
            event.preventDefault();
            navigateWithOrigin(href);
        }
    }, [href, navigateWithOrigin, onClick]);
    const dismissOnClick = React.useCallback((event) => {
        event.preventDefault();
        event.stopPropagation();
        onDismissClick(event);
    }, [onDismissClick]);
    const menuOnSelect = React.useCallback((event) => {
        if (typeof optionOnSelect === 'function') {
            optionOnSelect({
                type: 'select-option',
                value: event.value,
                dataset: dataset,
                reactEvent: event.reactEvent,
                nativeEvent: event.nativeEvent
            });
        }
    }, [dataset, optionOnSelect]);
    const renderPosterFallback = React.useCallback(() => (
        <div className={styles['poster-placeholder']} aria-hidden={'true'} style={{ backgroundImage: `linear-gradient(180deg, transparent 15%, #11121a66 40%, #11121aee 100%), url("${illustrationFor(name, type)}")` }}>
            <Icon
                className={styles['placeholder-icon']}
                name={ICON_FOR_TYPE.has(type) ? ICON_FOR_TYPE.get(type) : ICON_FOR_TYPE.get('other')}
            />
            <span className={styles['placeholder-type']}>{type === 'movie' ? 'Movie' : type === 'series' ? 'Series' : type === 'anime' ? 'Anime' : 'Title'}</span>
            <span className={styles['placeholder-title']}>{name}</span>
            <span className={styles['placeholder-note']}>{t('ARTWORK_UNAVAILABLE', { defaultValue: 'Artwork unavailable' })}</span>
            <span className={styles['placeholder-note']}>{t('ILLUSTRATED_PLACEHOLDER', { defaultValue: 'Illustrated placeholder' })}</span>
        </div>
    ), [type, name, t]);
    const renderMenuLabelContent = React.useCallback(() => (
        <Icon className={styles['icon']} name={'more-vertical'} />
    ), []);
    const hasOptions = Array.isArray(options) && options.length > 0;
    const menuTitle = t('MORE_OPTIONS', { defaultValue: 'More options' }) + (accessibleName ? ': ' + accessibleName : '');
    const resumeTitle = t('RESUME', { defaultValue: 'Resume' }) + (accessibleName ? ' ' + accessibleName : '');
    return (
        <div {...hoverProps} className={classnames(className, styles['meta-item-container'], styles['poster-shape-poster'], styles[`poster-shape-${artwork.shape}`], { 'active': menuOpen, 'hovered': isHovered })}>
            <Button title={accessibleName} aria-label={accessibleName} href={href} {...filterInvalidDOMProps(props)} className={styles['meta-item-link']} onClick={metaItemOnClick}>
                <div className={classnames(styles['poster-container'], { 'poster-change-cursor': artwork.changeCursor })}>
                    {
                        onDismissClick ?
                            <div title={t('LIBRARY_RESUME_DISMISS')} className={styles['dismiss-icon-layer']} onClick={dismissOnClick}>
                                <Icon className={styles['dismiss-icon']} name={'close'} />
                                <div className={styles['dismiss-icon-backdrop']} />
                            </div>
                            :
                            null
                    }
                    {
                        watched ?
                            <WatchedBadge className={styles['watched-icon-layer']} />
                            :
                            null
                    }
                    <div className={styles['poster-image-layer']}>
                        <Image
                            className={styles['poster-image']}
                            src={artwork.src}
                            fallbackSources={[background]}
                            alt={' '}
                            renderFallback={renderPosterFallback}
                        />
                        {
                            live ?
                                <div className={styles['live-badge-layer']}>
                                    <div className={styles['live-badge-label']}>{t('PLAYER_LIVE', { defaultValue: 'Live' })}</div>
                                </div>
                                :
                                null
                        }
                    </div>
                    {artwork.overlay}
                    {
                        progress > 0 ?
                            <div className={styles['progress-bar-layer']}>
                                <div className={styles['progress-bar']} style={{ width: `${progress}%` }} />
                                <div className={styles['progress-bar-background']} />
                            </div>
                            :
                            null
                    }
                    {
                        newVideos > 0 ?
                            <div className={styles['new-videos']}>
                                <div className={styles['layer']} />
                                <div className={styles['layer']} />
                                <div className={styles['layer']}>
                                    <Icon className={styles['icon']} name={'add'} />
                                    <div className={styles['label']}>
                                        {newVideos}
                                    </div>
                                </div>
                            </div>
                            :
                            null
                    }
                </div>
                {
                    (typeof name === 'string' && name.length > 0) || hasOptions ?
                        <div className={classnames(styles['title-bar-container'], { [styles['has-menu']]: hasOptions })}>
                            <div className={styles['title-label']}>
                                <div className={styles['title-name']} dir={'auto'}>
                                    {typeof name === 'string' && name.length > 0 ? name : ''}
                                </div>
                                <div className={styles['metadata-label']} dir={'ltr'}>
                                    {releaseLabel ? <><bdi dir={'auto'}>{releaseLabel}</bdi><span aria-hidden={'true'}>{' · '}</span></> : null}
                                    <span>{typeLabel}</span>
                                </div>
                            </div>
                        </div>
                        :
                        null
                }
            </Button>
            {typeof playHref === 'string' ?
                <div className={styles['poster-play-layer']}>
                    <Button href={playHref} title={resumeTitle} aria-label={resumeTitle} className={styles['play-icon-layer']}>
                        <Icon className={styles['play-icon']} name={'play'} aria-hidden={true} />
                        <div className={styles['play-icon-outer']} aria-hidden={true} />
                        <div className={styles['play-icon-background']} aria-hidden={true} />
                    </Button>
                </div> : null}
            {
                hasOptions ?
                    actionMenu ?
                        <ActionMenu
                            className={styles['menu-label-container']}
                            title={menuTitle}
                            options={options}
                            onOpen={onMenuOpen}
                            onClose={onMenuClose}
                            onSelect={menuOnSelect}
                            tabIndex={0}
                        >
                            <Icon className={styles['icon']} name={'more-vertical'} />
                        </ActionMenu>
                        :
                        <Multiselect
                            portal={true}
                            className={styles['menu-label-container']}
                            renderLabelContent={renderMenuLabelContent}
                            title={menuTitle}
                            aria-label={menuTitle}
                            aria-expanded={menuOpen}
                            options={options}
                            onOpen={onMenuOpen}
                            onClose={onMenuClose}
                            onSelect={menuOnSelect}
                            tabIndex={0}
                        />
                    :
                    null
            }
        </div>
    );
});

MetaItem.displayName = 'MetaItem';

MetaItem.propTypes = {
    className: PropTypes.string,
    type: PropTypes.string,
    name: PropTypes.string,
    releaseInfo: PropTypes.string,
    poster: PropTypes.oneOfType([
        PropTypes.string,
        PropTypes.shape({
            src: PropTypes.string,
            shape: PropTypes.oneOf(['poster', 'landscape', 'square']),
            changeCursor: PropTypes.bool,
            overlay: PropTypes.node,
        }),
    ]),
    background: PropTypes.string,
    posterShape: PropTypes.oneOf(['poster', 'landscape', 'square']),
    posterChangeCursor: PropTypes.bool,
    progress: PropTypes.number,
    newVideos: PropTypes.number,
    options: PropTypes.array,
    actionMenu: PropTypes.bool,
    href: PropTypes.string,
    deepLinks: PropTypes.shape({
        metaDetailsVideos: PropTypes.string,
        metaDetailsStreams: PropTypes.string,
        player: PropTypes.string
    }),
    dataset: PropTypes.object,
    optionOnSelect: PropTypes.func,
    onDismissClick: PropTypes.func,
    playHref: PropTypes.string,
    onClick: PropTypes.func,
    watched: PropTypes.bool,
    live: PropTypes.bool
};

module.exports = MetaItem;
