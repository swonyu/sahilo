// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const ReactIs = require('react-is');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { Button } = require('stremio/components');
const CONSTANTS = require('stremio/common/CONSTANTS');
const useTranslate = require('stremio/common/useTranslate');
const MetaRowPlaceholder = require('./MetaRowPlaceholder');
const styles = require('./styles');
const { getBrowseSourceKey } = require('stremio/common/browseSourceIdentity');

const MetaRow = ({ className, title, catalog, message, itemComponent, notifications, loading = false }) => {
    const t = useTranslate();
    const sourceKey = getBrowseSourceKey(catalog?.addon);

    const catalogTitle = React.useMemo(() => {
        return title ?? t.catalogTitle(catalog);
    }, [title, catalog, t.catalogTitle]);

    const items = React.useMemo(() => {
        return Array.isArray(catalog?.items) ? catalog.items
            : Array.isArray(catalog?.content?.content) ? catalog.content.content : [];
    }, [catalog]);

    const catalogFailed = catalog?.content?.type === 'Err';
    const emptyCatalog = catalogFailed && (catalog.content.content === 'EmptyContent' || catalog.content.content?.type === 'EmptyContent');
    const displayMessage = catalogFailed
        ? emptyCatalog ? 'No titles match this catalogue.' : 'This catalogue could not load. Refresh the page to try again.'
        : typeof message === 'string' && message.length > 0 ? message : null;

    const href = React.useMemo(() => {
        return catalog?.deepLinks?.discover ?? catalog?.deepLinks?.library;
    }, [catalog]);

    return (
        <div className={classnames(className, styles['meta-row-container'])} data-board-row={catalogTitle ?? ''} aria-busy={loading || undefined}>
            <div className={styles['header-container']}>
                {
                    typeof catalogTitle === 'string' && catalogTitle.length > 0 ?
                        <div className={styles['title-container']} title={catalogTitle}>{catalogTitle}</div>
                        :
                        null
                }
                {
                    href ?
                        <Button className={styles['see-all-container']} title={t.string('BUTTON_SEE_ALL')} href={href} tabIndex={0}
                            aria-label={typeof catalogTitle === 'string' && catalogTitle.trim() ? t.string('BUTTON_SEE_ALL') + ': ' + catalogTitle : t.string('BUTTON_SEE_ALL')}>
                            <div className={styles['label']}>{ t.string('BUTTON_SEE_ALL') }</div>
                            <Icon className={styles['icon']} name={'chevron-forward'} />
                        </Button>
                        :
                        null
                }
            </div>
            {
                loading ? <MetaRowPlaceholder hideHeader={true} /> : displayMessage !== null ?
                    <div className={styles['message-container']}>
                        <div role={'status'}>{displayMessage}</div>
                        {catalogFailed && !emptyCatalog ? <button type={'button'} className={styles['refresh-button']}
                            onClick={() => window.location.reload()}>{t.stringWithPrefix('REFRESH', 'CATALOG_', 'Refresh catalogue')}</button> : null}
                    </div>
                    :
                    <div className={styles['meta-items-container']} data-browse-scroll-key={JSON.stringify([
                        sourceKey, catalog?.type, catalog?.id, catalogTitle,
                    ])}>
                        {
                            ReactIs.isValidElementType(itemComponent) ?
                                items.slice(0, CONSTANTS.CATALOG_PREVIEW_SIZE).map((item, index) => {
                                    return React.createElement(itemComponent, {
                                        ...item,
                                        key: index,
                                        className: classnames(styles['meta-item'], styles['poster-shape-poster'], styles[`poster-shape-${item.posterShape}`]),
                                        notifications,
                                        'data-board-tile': item.id ?? item._id,
                                        'data-browse-key': JSON.stringify([sourceKey, catalog?.type, catalog?.id, item.type, item.id ?? item._id]),
                                    });
                                })
                                :
                                null
                        }
                        {Array(Math.max(0, CONSTANTS.CATALOG_PREVIEW_SIZE - items.length)).fill(null).map((_, index) => (
                            <div key={index} className={classnames(styles['meta-item'], styles['poster-shape-poster'])} />
                        ))}
                    </div>
            }
        </div>
    );
};

MetaRow.Placeholder = MetaRowPlaceholder;

MetaRow.propTypes = {
    loading: PropTypes.bool,
    className: PropTypes.string,
    title: PropTypes.string,
    message: PropTypes.oneOfType([PropTypes.string, PropTypes.object]),
    catalog: PropTypes.shape({
        id: PropTypes.string,
        name: PropTypes.string,
        type: PropTypes.string,
        addon: PropTypes.shape({
            manifest: PropTypes.shape({
                id: PropTypes.string,
                name: PropTypes.string,
            }),
        }),
        content: PropTypes.shape({
            type: PropTypes.string,
            content: PropTypes.oneOfType([
                PropTypes.string,
                PropTypes.object,
                PropTypes.arrayOf(PropTypes.shape({
                    posterShape: PropTypes.string,
                })),
            ]),
        }),
        items: PropTypes.arrayOf(PropTypes.shape({
            posterShape: PropTypes.string,
        })),
        deepLinks: PropTypes.shape({
            discover: PropTypes.string,
            library: PropTypes.string,
        }),
    }),
    itemComponent: PropTypes.elementType,
    notifications: PropTypes.object,
};

module.exports = MetaRow;
