// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const classnames = require('classnames');
const useTranslate = require('stremio/common/useTranslate');
const { default: useVisibleCatalogs } = require('stremio/common/useVisibleCatalogs');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { withCoreSuspender, useProfile } = require('stremio/common');
const { useLocation } = require('react-router');
const { useRouteActive } = require('stremio/common/useRouteFocused');
const useBrowseMemory = require('stremio/common/useBrowseMemory');
const { getActiveAccountId } = require('stremio/core/accountStorage');
const { default: useWorkspaceAccess } = require('stremio/common/useWorkspaceAccess');
const { Image, MainNavBars, MetaItem, MetaRow } = require('stremio/components');
const useSearch = require('./useSearch');
const styles = require('./styles');
const { useSearchParams } = require('react-router-dom');
const ReadingResults = require('./ReadingResults');
const { readingQuery } = require('./unifiedSearch');
const SEARCH_TYPES = [['all', 'All'], ['video', 'Movies & series'], ['books', 'Books'], ['manga', 'Manga']];
const NO_CATALOGS = [];

const Search = () => {
    const workspace = useWorkspaceAccess();
    const location = useLocation();
    const active = useRouteActive();
    const profile = useProfile();
    const [queryParams] = useSearchParams();
    const t = useTranslate();
    const identity = workspace?.accountId;
    const contentType = identity && SEARCH_TYPES.some(([type]) => type === queryParams.get('type')) ? queryParams.get('type') : 'all';
    const showVideo = contentType === 'all' || contentType === 'video';
    const requestedQuery = readingQuery(queryParams.get('search') ?? queryParams.get('query'));
    const typeLink = (type) => { const params = new URLSearchParams(queryParams); params.set('type', type); return `#/search?${params}`; };
    const [search, loadSearchRows] = useSearch(queryParams);
    const query = React.useMemo(() => {
        return search.selected !== null ?
            search.selected.extra.reduceRight((query, [name, value]) => {
                if (name === 'search') {
                    return value;
                }

                return query;
            }, null)
            :
            null;
    }, [search.selected]);
    const { catalogRows, scrollContainerRef, onScroll } = useVisibleCatalogs({
        catalogs: showVideo ? search.catalogs : NO_CATALOGS,
        loadRange: loadSearchRows,
        leadingRows: 1,
    });
    useBrowseMemory({
        containerRef: scrollContainerRef,
        routeKey: JSON.stringify([location.key, location.pathname, location.search]),
        accountScope: workspace?.accountId ?? getActiveAccountId?.() ?? profile.auth?.user?._id ?? 'local-guest',
        active,
        ready: query === (queryParams.get('search') ?? queryParams.get('query')),
        contentVersion: catalogRows,
    });
    React.useEffect(() => {
        const intro = scrollContainerRef.current?.firstElementChild;
        if (!intro || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(onScroll);
        observer.observe(intro);
        return () => observer.disconnect();
    }, [scrollContainerRef, onScroll]);
    return (
        <MainNavBars className={styles['search-container']} route={'search'} query={query}>
            <div ref={scrollContainerRef} className={styles['search-content']} onScroll={onScroll}>
                <div className={styles['search-intro']}>
                    <header className={styles['search-heading']}><p>DISCOVER</p><h1 aria-label={query === null ? undefined : 'Search results for ' + query}>{query === null ? 'Search titles' : <>Search results</>}</h1>
                        <p>{query === null ? 'Search movies, series, books and manga from one place.' : 'Choose a content type to narrow your search.'}</p>
                    </header>
                    {identity && <nav className={styles['search-types']} aria-label={'Search content type'}>{SEARCH_TYPES.map(([type, label]) =>
                        <a key={type} href={typeLink(type)} aria-current={contentType === type ? 'page' : undefined}>{label}</a>)}</nav>}
                    {identity && requestedQuery && contentType !== 'video' && <ReadingResults key={`${identity}:${requestedQuery}`} identity={identity} query={requestedQuery} type={contentType} />}
                    {identity && requestedQuery && contentType === 'all' && <h2 className={styles['video-heading']}>Movies & series</h2>}
                </div>
                {showVideo && (
                    query === null ?
                        <div className={classnames(styles['search-hints-wrapper'])}>
                            <div className={classnames(styles['search-hints-title-container'], 'animation-fade-in')}>
                                <div className={styles['search-hints-title']}>{t.string('SEARCH_ANYTHING')}</div>
                            </div>
                            <div className={classnames(styles['search-hints-container'], 'animation-fade-in')}>
                                <div className={styles['search-hint-container']}>
                                    <Icon className={styles['icon']} name={'trailer'} />
                                    <div className={styles['label']}>{t.string('SEARCH_CATEGORIES')}</div>
                                </div>
                                <div className={styles['search-hint-container']}>
                                    <Icon className={styles['icon']} name={'actors'} />
                                    <div className={styles['label']}>{t.string('SEARCH_PERSONS')}</div>
                                </div>
                                <div className={styles['search-hint-container']}>
                                    <Icon className={styles['icon']} name={'link'} />
                                    <div className={styles['label']}>{workspace ? 'HTTPS video links' : t.string('SEARCH_PROTOCOLS')}</div>
                                </div>
                                <div className={styles['search-hint-container']}>
                                    <Icon className={styles['icon']} name={'imdb-outline'} />
                                    <div className={styles['label']}>{t.string('SEARCH_TYPES')}</div>
                                </div>
                            </div>
                        </div>
                        :
                        search.catalogs.length === 0 ?
                            <div className={styles['message-container']}>
                                <Image
                                    className={styles['image']}
                                    src={require('/assets/images/empty.png')}
                                    alt={' '}
                                />
                                <div className={styles['message-label']}>{ t.string('STREMIO_TV_SEARCH_NO_ADDONS') }</div>
                            </div>
                            :
                            catalogRows.length === 0 ?
                                <div className={styles['message-container']} role={'status'} aria-live={'polite'}>
                                    <Image
                                        className={styles['image']}
                                        src={require('/assets/images/empty.png')}
                                        alt={''}
                                        aria-hidden={'true'}
                                    />
                                    <div className={styles['message-label']}>{ t.string('SEARCH_NO_RESULTS') }</div>
                                </div>
                                :
                                catalogRows.map(({ catalog, index }) => {
                                    switch (catalog.content?.type) {
                                        case 'Ready': {
                                            return (
                                                <MetaRow
                                                    key={index}
                                                    className={classnames(styles['search-row'], styles[`search-row-${catalog.content.content[0].posterShape}`], 'animation-fade-in')}
                                                    catalog={catalog}
                                                    itemComponent={MetaItem}
                                                />
                                            );
                                        }
                                        case 'Err': {
                                            if (catalog.content.content !== 'EmptyContent') {
                                                return (
                                                    <MetaRow
                                                        key={index}
                                                        className={classnames(styles['search-row'], 'animation-fade-in')}
                                                        catalog={catalog}
                                                        message={catalog.content.content}
                                                    />
                                                );
                                            }
                                            return null;
                                        }
                                        default: {
                                            return (
                                                <MetaRow.Placeholder
                                                    key={index}
                                                    className={classnames(styles['search-row'], styles['search-row-poster'], 'animation-fade-in')}
                                                    catalog={catalog}
                                                    title={t.catalogTitle(catalog)}
                                                />
                                            );
                                        }
                                    }
                                })
                )}
            </div>
        </MainNavBars>
    );
};

const SearchFallback = () => {
    const [queryParams] = useSearchParams();
    return <MainNavBars className={styles['search-container']} route={'search'} query={queryParams.get('search') ?? queryParams.get('query')} />;
};

module.exports = withCoreSuspender(Search, SearchFallback);
