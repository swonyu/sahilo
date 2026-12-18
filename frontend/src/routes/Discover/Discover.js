// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const { useTranslation } = require('react-i18next');
const { useLocation, useParams } = require('react-router');
const { useSearchParams } = require('react-router-dom');
const classnames = require('classnames');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { useCore } = require('stremio/core');
const { CONSTANTS, useBinaryState, useMediaQuery, useOnScrollToBottom, withCoreSuspender, useProfile } = require('stremio/common');
const { epgDateKey, parseEpgDate } = require('stremio/common/EPG');
const screenSizes = require('stremio/common/screen-sizes.less');
const { default: getMetaDetailsHref } = require('stremio/common/getMetaDetailsHref');
const { useRouteActive } = require('stremio/common/useRouteFocused');
const { useNavigateWithOrigin } = require('stremio-router');
const { AddonDetailsModal, Button, DelayedRenderer, Image, MainNavBars, MetaItem, MetaPreview, ModalDialog, MultiselectMenu } = require('stremio/components');
const { default: MetaPreviewSheet } = require('stremio/components/MetaPreviewSheet');
const WatchCategoryNav = require('stremio/components/WatchCategoryNav/WatchCategoryNav');
const { getWatchCategoryLinks, watchCategoryForRequest } = require('stremio/common/watchCategories');
const { contextualizeGenreLinks, unrepresentedCatalogFilters, clearCatalogFilter } = require('./catalogContext');
const useDiscover = require('./useDiscover');
const useSelectableInputs = require('./useSelectableInputs');
const { default: FiltersSheet } = require('./FiltersSheet');
const { default: Guide } = require('./Guide');
const { default: DaySelector } = require('./Guide/DaySelector');
const { default: ProgramPreview } = require('./Guide/ProgramPreview');
const { default: useLiveTvGuide } = require('./useLiveTvGuide');
const styles = require('./styles');
const DiscoveryTools = require('./DiscoveryTools/DiscoveryTools');
const useBrowseMemory = require('stremio/common/useBrowseMemory');
const { catalogRequestKey, discoverMatchesRoute } = require('stremio/common/browseRouteIdentity');
const { getActiveAccountId } = require('stremio/core/accountStorage');

const SCROLL_TO_BOTTOM_THRESHOLD = 400;

const Discover = () => {
    const { type, transportUrl, catalogId } = useParams();
    const location = useLocation();
    const urlParams = React.useMemo(() => ({
        type,
        transportUrl,
        catalogId
    }), [type, transportUrl, catalogId]);
    const [queryParams, setQueryParams] = useSearchParams();
    // the selected EPG date lives in the `epg_date` query param only -
    // it is stripped from the catalog extra passed to the discover model
    const epgDate = React.useMemo(() => {
        const date = queryParams.get('epg_date');
        return parseEpgDate(date) !== null ? date : null;
    }, [queryParams]);
    const catalogQueryParams = React.useMemo(() => {
        const params = new URLSearchParams(queryParams);
        params.delete('epg_date');
        return params;
    }, [queryParams]);
    const { t } = useTranslation();
    const core = useCore();
    const { navigateWithOrigin } = useNavigateWithOrigin();
    const routeActive = useRouteActive();
    const [discover, loadNextPage] = useDiscover(urlParams, catalogQueryParams);
    const [selectInputs, hasNextPage] = useSelectableInputs(discover);
    const profile = useProfile();
    const categoryLinks = React.useMemo(() => getWatchCategoryLinks({ addons: profile.addons,
        catalogs: discover.selectable.catalogs, types: discover.selectable.types, reading: true }),
    [profile.addons, discover.selectable.catalogs, discover.selectable.types]);
    const activeCategory = React.useMemo(() => watchCategoryForRequest(discover.selected?.request, profile.addons),
        [discover.selected, profile.addons]);
    const [filtersOpen, openFilters, closeFilters] = useBinaryState(false);
    const selectedTypeOption = selectInputs[0].options.find(({ value }) => value === selectInputs[0].value);
    const selectedCatalogOption = selectInputs[1].options.find(({ value }) => value === selectInputs[1].value);
    const unrepresentedFilters = React.useMemo(() => unrepresentedCatalogFilters(catalogQueryParams, discover.selectable.extra),
        [catalogQueryParams, discover.selectable.extra]);
    const activeFilterCount = new Set([
        ...selectInputs.filter(({ active }) => active).map(({ id }) => id),
        ...unrepresentedFilters.map(({ name }) => 'extra:' + name),
    ]).size;
    const [addonModalOpen, openAddonModal, closeAddonModal] = useBinaryState(false);
    const [mobilePreviewOpen, openMobilePreview, closeMobilePreview] = useBinaryState(false);
    const [selectedMetaItemIndex, setSelectedMetaItemIndex] = React.useState(0);
    const selectedTitleRef = React.useRef(null);
    const selectionKey = catalogRequestKey(discover.selected?.request);
    const pendingHrefRef = React.useRef(null);
    const catalogRouteKey = JSON.stringify([urlParams, catalogQueryParams.toString()]);
    React.useLayoutEffect(() => {
        // URL changes precede the asynchronous core selection update.
        pendingHrefRef.current = null;
    }, [catalogRouteKey]);
    const isMobile = useMediaQuery(`(max-width: ${screenSizes.xsmall})`);

    const compactEpgDate = useMediaQuery(`(max-width: ${screenSizes.xsmall}) and (max-height: ${screenSizes['phone-landscape-size']}) and (orientation: landscape)`);

    const selectedMetaItem = React.useMemo(() => {
        return discover.catalog?.content.type === 'Ready' && Array.isArray(discover.catalog.content.content) &&
            discover.catalog.content.content[selectedMetaItemIndex] || null;
    }, [discover.catalog, selectedMetaItemIndex]);

    const previewLinks = React.useMemo(() => contextualizeGenreLinks(selectedMetaItem?.links,
        discover.selected?.request, discover.selectable.extra),
    [selectedMetaItem, discover.selected, discover.selectable.extra]);

    const metasContainerRef = React.useRef();

    const [epgSelection, setEpgSelection] = React.useState(null);
    const isEpgLayout = discover.selectable.catalogs.find(({ selected }) => selected)?.isEpgGuide === true;
    const guide = useLiveTvGuide(discover, epgDate, isEpgLayout);
    const selectedEpg = React.useMemo(() => {
        if (!isEpgLayout) {
            return null;
        }

        const selectedProgram = epgSelection && guide.programs[epgSelection.channelId]?.find(({ startTime }) => startTime.getTime() === epgSelection.start);
        const channel = guide.channels.find(({ id }) => selectedProgram ? id === epgSelection.channelId : guide.programs[id]?.length > 0);
        if (!channel) {
            return null;
        }

        const programs = guide.programs[channel.id];
        return {
            program: selectedProgram ?? programs.find(({ endTime }) => endTime.getTime() > guide.now) ?? programs[0],
            channelHref: getMetaDetailsHref(channel.deepLinks),
        };
    }, [isEpgLayout, epgSelection, guide.channels, guide.programs, guide.now]);
    const onEpgDayChange = React.useCallback((day) => {
        const date = epgDateKey(day);
        setEpgSelection(null);
        setQueryParams((params) => {
            const nextParams = new URLSearchParams(params);
            nextParams.set('epg_date', date);
            return nextParams;
        }, { replace: true });
    }, [setQueryParams]);
    const onEpgProgramFocus = React.useCallback((program, channel) => {
        setEpgSelection({ channelId: channel.id, start: program.startTime.getTime() });
    }, []);

    React.useLayoutEffect(() => {
        selectedTitleRef.current = null;
        setSelectedMetaItemIndex(0);
        setEpgSelection(null);
    }, [selectionKey]);
    const addToLibrary = React.useCallback(() => {
        if (selectedMetaItem === null) {
            return;
        }

        core.transport.dispatch({
            action: 'Ctx',
            args: {
                action: 'AddToLibrary',
                args: selectedMetaItem
            }
        });
    }, [selectedMetaItem, core.transport]);
    const removeFromLibrary = React.useCallback(() => {
        if (selectedMetaItem === null) {
            return;
        }

        core.transport.dispatch({
            action: 'Ctx',
            args: {
                action: 'RemoveFromLibrary',
                args: selectedMetaItem.id
            }
        });
    }, [selectedMetaItem, core.transport]);
    const toggleWatched = React.useCallback(() => {
        if (selectedMetaItem === null) {
            return;
        }

        core.transport.dispatch({
            action: 'Ctx',
            args: {
                action: 'MetaItemMarkAsWatched',
                args: {
                    meta_item: selectedMetaItem,
                    is_watched: !selectedMetaItem.watched,
                }
            }
        });
    }, [selectedMetaItem, core.transport]);
    const metaItemsOnFocusCapture = React.useCallback((event) => {
        if (event.target.dataset.index !== undefined && !isNaN(event.target.dataset.index)) {
            selectedTitleRef.current = event.target.dataset.browseKey ?? null;
            setSelectedMetaItemIndex(parseInt(event.target.dataset.index, 10));
        }
    }, []);
    const metaItemOnClick = React.useCallback((event) => {
        if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
            || (typeof event.button === 'number' && event.button !== 0)) return;
        const index = Number(event.currentTarget.dataset.index);
        const hasIndex = Number.isInteger(index);

        if (isMobile && hasIndex) {
            event.preventDefault();
            selectedTitleRef.current = event.currentTarget.dataset.browseKey ?? null;
            setSelectedMetaItemIndex(index);
            openMobilePreview();
            return;
        }

        if (!hasIndex) {
            return;
        }

        if (event.currentTarget.dataset.index !== selectedMetaItemIndex.toString()) {
            event.preventDefault();
            event.currentTarget.focus();
        }
    }, [isMobile, selectedMetaItemIndex, openMobilePreview]);
    const onEpgProgramClick = React.useCallback((program, channel) => {
        if (!isMobile && program === selectedEpg?.program) {
            if (selectedEpg.channelHref !== null) {
                navigateWithOrigin(selectedEpg.channelHref);
            }
            return;
        }

        onEpgProgramFocus(program, channel);
        if (isMobile) {
            openMobilePreview();
        }
    }, [isMobile, selectedEpg, onEpgProgramFocus, openMobilePreview, navigateWithOrigin]);
    const catalogSize = discover.catalog?.content.type === 'Ready' && Array.isArray(discover.catalog.content.content)
        ? discover.catalog.content.content.length : 0;
    const catalogReady = !isEpgLayout && discover.catalog?.content.type === 'Ready'
        && discoverMatchesRoute(discover.selected?.request, urlParams, catalogQueryParams);
    const restoreTitle = React.useCallback((key) => {
        const items = discover.catalog?.content.type === 'Ready' ? discover.catalog.content.content : [];
        const index = Array.isArray(items) ? items.findIndex((item) => JSON.stringify([item.type, item.id]) === key) : -1;
        if (index >= 0) { selectedTitleRef.current = key; setSelectedMetaItemIndex(index); }
    }, [discover.catalog]);
    useBrowseMemory({
        containerRef: metasContainerRef,
        routeKey: JSON.stringify([location.key, location.pathname, location.search]),
        accountScope: getActiveAccountId?.() ?? profile.auth?.user?._id ?? 'local-guest',
        active: routeActive && !isEpgLayout,
        ready: catalogReady,
        contentVersion: discover.catalog,
        onRestoreSelection: restoreTitle,
    });
    React.useEffect(() => {
        if (!catalogReady) return;
        const items = discover.catalog.content.content;
        const index = selectedTitleRef.current
            ? items.findIndex((item) => JSON.stringify([item.type, item.id]) === selectedTitleRef.current) : -1;
        if (index >= 0) setSelectedMetaItemIndex(index);
        else {
            selectedTitleRef.current = items[0] ? JSON.stringify([items[0].type, items[0].id]) : null;
            setSelectedMetaItemIndex(0);
        }
    }, [catalogReady, discover.catalog]);
    const paginationEnabled = routeActive && !isEpgLayout && hasNextPage && catalogSize > 0;
    const paginationKey = JSON.stringify([discover.selected?.request, discover.catalog?.content.type, catalogSize]);
    const onScrollToBottom = React.useCallback(() => {
        if (paginationEnabled) loadNextPage();
    }, [paginationEnabled, loadNextPage]);
    const onScroll = useOnScrollToBottom(paginationEnabled ? onScrollToBottom : null, SCROLL_TO_BOTTOM_THRESHOLD, paginationKey);
    React.useEffect(() => {
        const container = metasContainerRef.current;
        if (!paginationEnabled || !container) return;
        let listening = true;
        const measure = () => {
            if (listening) onScroll({ currentTarget: container, target: container });
        };
        // Recheck after data changes and viewport reflow, even when no scroll is possible.
        measure();
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
        observer?.observe(container);
        window.addEventListener('resize', measure);
        return () => {
            listening = false;
            observer?.disconnect();
            window.removeEventListener('resize', measure);
        };
    }, [paginationEnabled, discover.catalog, onScroll]);
    React.useEffect(() => {
        pendingHrefRef.current = null;
        if (!isMobile) closeFilters();
        closeAddonModal();
        closeMobilePreview();
    }, [selectionKey, isMobile, closeFilters, closeAddonModal, closeMobilePreview]);
    const renderEmptyState = () => (
        <DelayedRenderer delay={500}>
            <div className={styles['message-container']}>
                <Image className={styles['image']} src={require('/assets/images/empty.png')} alt={' '} />
                <div className={styles['message-label']}>{t('NO_CATALOG_SELECTED')}</div>
            </div>
        </DelayedRenderer>
    );

    const renderCatalogMessage = (empty) => (
        <div className={styles['message-container']}>
            <Image className={styles['image']} src={require('/assets/images/empty.png')} alt={''} />
            <div className={styles['message-label']} role={'status'}>{empty
                ? 'No titles match these filters. Try another category or filter.'
                : 'This catalogue could not load. Refresh the page to try again.'}</div>
            {!empty ? <button type={'button'} className={styles['refresh-button']}
                onClick={() => window.location.reload()}>{t('CATALOG_REFRESH', { defaultValue: 'Refresh catalogue' })}</button> : null}
        </div>
    );

    const renderCatalogContent = () => {
        // in EPG mode the discover catalog is intentionally not loaded -
        // the guide feeds from the LiveTvGuide model instead
        if (isEpgLayout) {
            return (
                <Guide
                    {...guide}
                    selectedProgram={isMobile ? null : selectedEpg?.program ?? null}
                    onProgramClick={onEpgProgramClick}
                    onProgramFocus={onEpgProgramFocus}
                />
            );
        }

        if (discover.catalog === null) return renderEmptyState();
        if (discover.catalog.content.type === 'Err') {
            const error = discover.catalog.content.content;
            return renderCatalogMessage(error === 'EmptyContent' || error?.type === 'EmptyContent');
        }

        if (discover.catalog.content.type === 'Loading') {
            return (
                <div ref={metasContainerRef} className={classnames(styles['meta-items-container'], 'animation-fade-in')}>
                    {Array(CONSTANTS.CATALOG_PAGE_SIZE).fill(null).map((_, index) => (
                        <div key={index} className={styles['meta-item-placeholder']}>
                            <div className={styles['poster-container']} />
                            <div className={styles['title-bar-container']}>
                                <div className={styles['title-label']} />
                            </div>
                        </div>
                    ))}
                </div>
            );
        }

        if (!Array.isArray(discover.catalog.content.content)) return renderCatalogMessage(false);
        if (discover.catalog.content.content.length === 0) return renderCatalogMessage(true);

        return (
            <div ref={metasContainerRef} className={classnames(styles['meta-items-container'], 'animation-fade-in')} onScroll={onScroll} onFocusCapture={metaItemsOnFocusCapture}>
                {discover.catalog.content.content.map((metaItem, index) => (
                    <MetaItem
                        key={index}
                        className={classnames({ 'selected': selectedMetaItemIndex === index })}
                        type={metaItem.type}
                        name={metaItem.name}
                        releaseInfo={metaItem.releaseInfo}
                        poster={metaItem.poster}
                        background={metaItem.background}
                        posterShape={metaItem.posterShape}
                        playname={selectedMetaItemIndex === index}
                        deepLinks={metaItem.deepLinks}
                        watched={metaItem.watched}
                        data-index={index}
                        data-browse-key={JSON.stringify([metaItem.type, metaItem.id])}
                        onClick={metaItemOnClick}
                    />
                ))}
            </div>
        );
    };

    const showHref = selectedMetaItem?.deepLinks.player ?? selectedMetaItem?.deepLinks.metaDetailsStreams ?? selectedMetaItem?.deepLinks.metaDetailsVideos ?? null;
    const metaPreviewProps = selectedMetaItem && {
        name: selectedMetaItem.name,
        logo: selectedMetaItem.logo,
        runtime: selectedMetaItem.runtime,
        releaseInfo: selectedMetaItem.releaseInfo,
        released: selectedMetaItem.released,
        description: selectedMetaItem.description,
        trailerHref: selectedMetaItem.trailerStreams[0]?.deepLinks.player ?? null,
        inLibrary: selectedMetaItem.inLibrary,
        onToggleLibrary: selectedMetaItem.inLibrary ? removeFromLibrary : addToLibrary,
        watched: selectedMetaItem.watched,
        onToggleWatched: toggleWatched,
    };

    const renderMetaPreview = () => {
        if (isMobile) {
            return null;
        }

        if (isEpgLayout) {
            if (selectedEpg !== null) {
                return (
                    <ProgramPreview
                        className={styles['preview']}
                        program={selectedEpg.program}
                        now={guide.now}
                        channelHref={selectedEpg.channelHref}
                    />
                );
            } else if (guide.loading) {
                return <div className={styles['preview']} />;
            }

            return null;
        }

        if (selectedMetaItem !== null) {
            return (
                <MetaPreview
                    {...metaPreviewProps}
                    className={styles['preview']}
                    background={selectedMetaItem.background}
                    poster={selectedMetaItem.poster}
                    links={previewLinks}
                    show={showHref !== null ? { href: showHref } : null}
                />
            );
        } else if (discover.catalog?.content.type === 'Loading') {
            return <div className={styles['preview']} />;
        }

        return null;
    };

    React.useEffect(() => {
        if (!routeActive) {
            pendingHrefRef.current = null;
            closeFilters();
            closeMobilePreview();
        }
    }, [routeActive, closeFilters, closeMobilePreview]);
    const onMobileShowClick = React.useCallback((event) => {
        event.preventDefault();
        if (!routeActive) return;
        pendingHrefRef.current = selectedEpg !== null ? selectedEpg.channelHref : getMetaDetailsHref(selectedMetaItem && selectedMetaItem.deepLinks);
        closeMobilePreview();
    }, [routeActive, selectedEpg, selectedMetaItem, closeMobilePreview]);
    const onMobilePreviewExited = React.useCallback(() => {
        const href = pendingHrefRef.current;
        pendingHrefRef.current = null;
        if (routeActive && isMobile && typeof href === 'string') {
            navigateWithOrigin(href);
        }
    }, [routeActive, isMobile, navigateWithOrigin]);
    const renderMobilePreview = () => {
        if (selectedEpg !== null) {
            return (
                <ProgramPreview
                    program={selectedEpg.program}
                    now={guide.now}
                    channelHref={selectedEpg.channelHref}
                    onShowClick={onMobileShowClick}
                />
            );
        }

        return (
            <MetaPreview
                {...metaPreviewProps}
                background={selectedMetaItem.background}
                poster={selectedMetaItem.poster}
                links={previewLinks.filter((link) => link?.category !== 'Cast' && link?.category !== 'Directors')}
                show={showHref !== null ? { href: showHref, icon: 'chevron-forward', onClick: onMobileShowClick } : null}
            />
        );
    };
    return (
        <MainNavBars className={styles['discover-container']} route={'discover'}>
            <div className={styles['discover-content']}>
                <div className={styles['catalog-container']}>
                    {!isEpgLayout && <DiscoveryTools />}
                    {!isEpgLayout && categoryLinks.length ? <WatchCategoryNav links={categoryLinks} active={activeCategory}
                        className={styles['watch-categories']} compact={true} /> : null}
                    <div className={classnames(styles['selectable-inputs-container'], { [styles['epg-inputs']]: isEpgLayout })}>
                        {isMobile ? <div className={styles['mobile-filters']}>
                            <div className={styles['catalog-summary']}>
                                <div className={styles['catalog-type']}>{selectedTypeOption?.label ?? t('SELECT_TYPE')}</div>
                                <div className={styles['catalog-name']} title={selectedCatalogOption?.label}>{selectedCatalogOption?.label ?? t('SELECT_CATALOG')}</div>
                            </div>
                            <Button
                                className={styles['mobile-filter-button']}
                                role={'button'}
                                aria-label={t('CATALOG_FILTERS')}
                                aria-haspopup={'dialog'}
                                aria-expanded={filtersOpen}
                                onClick={openFilters}
                            >
                                <Icon name={'filters'} />
                                <span>{t('FILTERS')}</span>
                                {activeFilterCount > 0 && <span className={styles['filter-count']}>{activeFilterCount}</span>}
                            </Button>
                        </div> : <div className={styles['selectable-inputs']}>
                            {selectInputs.map(({ title, options, value, onSelect }, index) => (
                                <MultiselectMenu
                                    key={index}
                                    className={styles['select-input']}
                                    title={title}
                                    options={options}
                                    value={value}
                                    onSelect={onSelect}
                                    portal={isEpgLayout}
                                />
                            ))}
                            <div className={styles['filter-container']}>
                                <Button className={styles['filter-button']} title={t('ALL_FILTERS')} onClick={openFilters}>
                                    <Icon className={styles['filter-icon']} name={'filters'} />
                                </Button>
                            </div>
                        </div>}
                        {
                            isEpgLayout && compactEpgDate ?
                                <DaySelector
                                    compact={true}
                                    selectedDate={guide.selectedDate}
                                    today={guide.today}
                                    onDayChange={onEpgDayChange}
                                />
                                :
                                null
                        }
                    </div>
                    {!isEpgLayout && unrepresentedFilters.length > 0 ?
                        <div className={styles['active-query-filters']} role={'status'} aria-live={'polite'}
                            aria-label={t('CATALOG_ACTIVE_FILTERS', { defaultValue: 'Active catalogue filters' })}>
                            {unrepresentedFilters.map(({ name, values, canClear }) => (
                                <div key={name} className={styles['active-query-filter']}>
                                    <span className={styles['active-query-value']}>
                                        {name === 'genre' ? t('GENRE', { defaultValue: 'Genre' }) : t('SEARCH', { defaultValue: 'Search' })}
                                        {': '}<bdi dir={'auto'}>{values.join(', ')}</bdi>
                                    </span>
                                    {canClear ? <button type={'button'} className={styles['active-query-clear']}
                                        aria-label={name === 'genre' ? t('CATALOG_CLEAR_GENRE', { defaultValue: 'Clear genre filter' })
                                            : t('CATALOG_CLEAR_SEARCH', { defaultValue: 'Clear catalogue search' })}
                                        onClick={() => setQueryParams((current) => clearCatalogFilter(current, name))}>
                                        {t('CLEAR', { defaultValue: 'Clear' })}
                                    </button> : null}
                                </div>
                            ))}
                        </div> : null}
                    {
                        discover.catalog !== null && !discover.catalog.installed ?
                            <div className={styles['missing-addon-warning-container']}>
                                <div className={styles['warning-label']}>{t('ERR_ADDON_NOT_INSTALLED')}</div>
                                <Button className={styles['install-button']} title={t('INSTALL_ADDON')} onClick={openAddonModal}>
                                    <div className={styles['label']}>{t('ADDON_INSTALL')}</div>
                                </Button>
                            </div>
                            :
                            null
                    }
                    {
                        isEpgLayout && !compactEpgDate ?
                            <DaySelector
                                selectedDate={guide.selectedDate}
                                today={guide.today}
                                onDayChange={onEpgDayChange}
                            />
                            :
                            null
                    }
                    {renderCatalogContent()}
                </div>
                {renderMetaPreview()}
            </div>
            {
                selectedEpg !== null || selectedMetaItem !== null ?
                    <MetaPreviewSheet
                        show={isMobile && mobilePreviewOpen}
                        onCloseRequest={closeMobilePreview}
                        onExited={onMobilePreviewExited}
                        ariaLabel={selectedEpg?.program.title ?? selectedMetaItem.name}
                    >
                        {renderMobilePreview()}
                    </MetaPreviewSheet>
                    :
                    null
            }
            <FiltersSheet inputs={selectInputs} show={isMobile && filtersOpen} onCloseRequest={closeFilters} />
            {
                filtersOpen && !isMobile ?
                    <ModalDialog title={t('CATALOG_FILTERS')} className={styles['selectable-inputs-modal']} onCloseRequest={closeFilters}>
                        {selectInputs.map(({ title, options, value, onSelect }, index) => (
                            <MultiselectMenu
                                key={index}
                                className={styles['select-input']}
                                title={title}
                                options={options}
                                value={value}
                                onSelect={onSelect}
                            />
                        ))}
                    </ModalDialog>
                    :
                    null
            }
            {
                addonModalOpen && discover.selected !== null ?
                    <AddonDetailsModal transportUrl={discover.selected.request.base} onCloseRequest={closeAddonModal} />
                    :
                    null
            }
        </MainNavBars>
    );
};

const DiscoverFallback = () => (
    <MainNavBars className={styles['discover-container']} route={'discover'} />
);

module.exports = withCoreSuspender(Discover, DiscoverFallback);
