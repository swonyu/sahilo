// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const classnames = require('classnames');
const useTranslate = require('stremio/common/useTranslate');
const { useTranslation } = require('react-i18next');
const { discoveryCopy } = require('./discoveryCopy');
const { CATALOG_PREVIEW_BATCH, catalogPreview } = require('./catalogPreview');
const { default: useVisibleCatalogs } = require('stremio/common/useVisibleCatalogs');
const { useRouteActive } = require('stremio/common/useRouteFocused');
const { useStreamingServer, useNotifications, withCoreSuspender, useProfile } = require('stremio/common');
const { ContinueWatchingItem, EventModal, LiveTvContinueWatchingItem, MainNavBars, MetaItem, MetaRow } = require('stremio/components');
const WatchCategoryNav = require('stremio/components/WatchCategoryNav/WatchCategoryNav');
const { getWatchCategoryLinks } = require('stremio/common/watchCategories');
const useBoard = require('./useBoard');
const useContinueWatchingPreview = require('./useContinueWatchingPreview');
const { default: useLiveTvContinueWatching } = require('./useLiveTvContinueWatching');
const styles = require('./styles');
const BoardHero = require('./BoardHero');
const useDiscovery = require('./useDiscovery');
const useRecommendations = require('./useRecommendations');
const DiscoveryShelves = require('./DiscoveryShelves');
const ReadingShelves = require('./ReadingShelves');
const { cinemaActive } = require('../../common/remoteSources');
const CommunityShelf = require('./CommunityShelf');
const SurpriseMe = require('./SurpriseMe');
const { readyItems, distinct, eligible, isAnime, classicsOf, keyOf, homeCatalogs, CLASSIC_AGE } = require('./discoveryPolicy');
const { default: NeonRoundPanel } = require('stremio/App/NeonWinnerAnnouncement/NeonRoundPanel');
const neonFeatureFlags = require('stremio/App/NeonWinnerAnnouncement/neonFeatureFlags');
const { default: StreamingServerWarning } = require('./StreamingServerWarning');
const { isWebsiteAccount } = require('stremio/core/accountStorage');

const THRESHOLD = 1;

const Board = () => {
    const routeActive = useRouteActive();
    const t = useTranslate();
    const { i18n } = useTranslation();
    const copy = discoveryCopy(i18n.language);
    const streamingServer = useStreamingServer();
    const continueWatchingPreview = useContinueWatchingPreview();
    const liveTvContinueWatching = useLiveTvContinueWatching();
    const [board, loadBoardRows] = useBoard();
    const discovery = useDiscovery();
    const discoveryItems = React.useMemo(() => distinct([...discovery.items, ...readyItems(board.catalogs)]), [discovery.items, board.catalogs]);
    const recommendations = useRecommendations(discoveryItems);
    const pool = React.useMemo(() => eligible(recommendations.items), [recommendations.items]);
    const sections = React.useMemo(() => {
        const anime = pool.filter(isAnime).slice(0, 6);
        const classics = classicsOf(pool.filter((item) => !isAnime(item)));
        const reserved = new Set([...anime, ...classics].map(keyOf));
        const series = pool.filter((item) => item.type === 'series' && !reserved.has(keyOf(item))).slice(0, 6);
        return [
            { id: 'anime', title: copy.animeSpotlight, subtitle: copy.animeIntro, items: anime },
            { id: 'series', title: copy.seriesTitle, subtitle: copy.seriesIntro, items: series },
            { id: 'classics', title: copy.classicsTitle, subtitle: copy.classicsIntro(new Date().getFullYear() - CLASSIC_AGE), items: classics },
        ];
    }, [pool, copy]);
    const visibleCatalogs = React.useMemo(() => homeCatalogs(board.catalogs, sections.flatMap((section) => section.items)), [board.catalogs, sections]);
    const [catalogLimit, setCatalogLimit] = React.useState(CATALOG_PREVIEW_BATCH);
    const pendingCatalogFocus = React.useRef(null);
    const catalogFocusVisibility = React.useRef(null);
    const catalogRowLayout = React.useRef(null);
    const moreCatalogsButton = React.useRef(null);
    const cinema = cinemaActive();
    const preview = React.useMemo(() => catalogPreview(visibleCatalogs, catalogLimit, { cinema }),
        [visibleCatalogs, catalogLimit, cinema]);
    const loadPreviewRows = React.useCallback(({ start, end }) => {
        // The core takes inclusive ranges. Keep the original indices on both sides of the hidden row.
        const skip = preview.channelIndex;
        if (skip < start || skip > end) return loadBoardRows({ start, end });
        if (start < skip) loadBoardRows({ start, end: skip - 1 });
        if (end > skip) loadBoardRows({ start: skip + 1, end });
    }, [loadBoardRows, preview.channelIndex]);
    const notifications = useNotifications();
    const profile = useProfile();
    const categoryLinks = React.useMemo(() => getWatchCategoryLinks({ addons: profile.addons, catalogs: board.catalogs, reading: !cinema }),
        [profile.addons, board.catalogs, cinema]);
    const showNeonRound = neonFeatureFlags.roundPanel && isWebsiteAccount();
    const showCommunity = isWebsiteAccount();
    const showReading = showCommunity && !cinema;
    const liveTvCatalog = React.useMemo(() => ({
        items: (Array.isArray(liveTvContinueWatching.items) ? liveTvContinueWatching.items : [])
            .map((item) => ({ ...item, posterShape: 'landscape' })),
    }), [liveTvContinueWatching.items]);
    const boardCatalogsOffset =
        (continueWatchingPreview.items.length > 0 ? 1 : 0) +
        (liveTvCatalog.items.length > 0 ? 1 : 0);
    const showStreamingServerWarning = React.useMemo(() => {
        if (isWebsiteAccount()) return false;
        return streamingServer.settings !== null && streamingServer.settings.type === 'Err' && (
            isNaN(profile.settings.streamingServerWarningDismissed.getTime()) ||
            profile.settings.streamingServerWarningDismissed.getTime() < Date.now());
    }, [profile.settings, streamingServer.settings]);
    const { catalogRows, scrollContainerRef, onScroll } = useVisibleCatalogs({
        catalogs: preview.catalogs,
        loadRange: loadPreviewRows,
        leadingRows: boardCatalogsOffset + 3 + (categoryLinks.length ? 1 : 0) + Number(showCommunity) + Number(showReading),
        preloadRows: THRESHOLD,
    });
    const readCatalogFocus = React.useCallback(() => {
        if (!routeActive || !document.hasFocus()) return null;
        const container = scrollContainerRef.current;
        const focused = document.activeElement;
        const row = focused?.closest('[data-board-row]');
        if (!container || !focused?.isConnected || row?.parentElement !== container) return null;
        const rows = Array.from(container.children)
            .filter((child) => child.classList.contains(styles['board-row'])).slice(boardCatalogsOffset);
        if (!rows.includes(row)) return null;
        const rect = focused.getBoundingClientRect();
        const view = container.getBoundingClientRect();
        const top = Math.max(0, view.top), bottom = Math.min(window.innerHeight, view.bottom);
        const left = Math.max(0, view.left), right = Math.min(window.innerWidth, view.right);
        if (rect.width <= 0 || rect.height <= 0 || bottom <= top || right <= left) return null;
        // Native scrolling can round a fractional CSS-pixel edge by less than one pixel.
        const tolerance = 1;
        return { element: focused, visible: rect.top >= top - tolerance && rect.bottom <= bottom + tolerance
            && rect.left >= left - tolerance && rect.right <= right + tolerance };
    }, [boardCatalogsOffset, scrollContainerRef, routeActive]);
    const recordCatalogFocus = React.useCallback(() => {
        catalogFocusVisibility.current = readCatalogFocus();
    }, [readCatalogFocus]);
    const onCatalogScroll = React.useCallback((event) => {
        recordCatalogFocus();
        onScroll(event);
    }, [onScroll, recordCatalogFocus]);
    const showMoreCatalogs = React.useCallback(() => {
        pendingCatalogFocus.current = { position: catalogRows.length };
        setCatalogLimit((limit) => limit + CATALOG_PREVIEW_BATCH);
    }, [catalogRows.length]);
    const cancelCatalogFocus = React.useCallback((event) => {
        if (pendingCatalogFocus.current?.element === event.target) pendingCatalogFocus.current = null;
        if (catalogFocusVisibility.current?.element === event.target) catalogFocusVisibility.current = null;
    }, []);
    React.useLayoutEffect(() => {
        const request = pendingCatalogFocus.current;
        const container = scrollContainerRef.current;
        if (!request || !container) return;
        if (!routeActive) {
            pendingCatalogFocus.current = null;
            return;
        }
        let position = request.position;
        if (request.element) {
            if (!document.hasFocus()) {
                pendingCatalogFocus.current = null;
                return;
            }
            if (request.element.isConnected) return;
            // Removal does not fire blur. Recover only this More-created focus;
            // a user's Tab, click or window departure cancels the intent.
            if (document.activeElement !== document.body) {
                pendingCatalogFocus.current = null;
                return;
            }
            position = catalogRows.findIndex(({ index }) => index > request.index);
            if (position < 0) position = catalogRows.length - 1;
        }
        const rows = Array.from(container.children)
            .filter((child) => child.classList.contains(styles['board-row']));
        const row = position >= 0 ? rows[boardCatalogsOffset + position] : null;
        const link = row?.querySelector('a[href], button:not([disabled]), [tabindex="0"]');
        if (link) {
            pendingCatalogFocus.current = { index: catalogRows[position].index, element: link };
            link.focus({ preventScroll: true });
            row.scrollIntoView({ block: 'start' });
        } else {
            pendingCatalogFocus.current = null;
            if (request.element) (moreCatalogsButton.current || container).focus({ preventScroll: true });
        }
    }, [catalogRows, boardCatalogsOffset, scrollContainerRef, routeActive]);
    React.useLayoutEffect(() => {
        const layout = catalogRows.map(({ catalog, index }) => `${index}:${catalog.content?.type ?? 'NotLoaded'}`).join(',');
        const previousLayout = catalogRowLayout.current;
        catalogRowLayout.current = layout;
        const previous = catalogFocusVisibility.current;
        const current = readCatalogFocus();
        // Loading results can change row height without changing its index; empty
        // results can also remove it. Preserve only a previously visible target.
        // Deliberate scroll or blur cancels eligibility, without reviving More's
        // cancelled focus intent or scrolling on an unrelated rerender.
        if (previousLayout !== null && previousLayout !== layout && previous?.visible
            && current?.element === previous.element && !current.visible) {
            current.element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
        catalogFocusVisibility.current = readCatalogFocus();
    }, [catalogRows, readCatalogFocus]);
    return (
        <div className={styles['board-container']} dir={copy.direction}>
            <EventModal />
            <MainNavBars className={styles['board-content-container']} route={'board'}>
                <div ref={scrollContainerRef} data-page-scroll-root={true} className={styles['board-content']} onScroll={onCatalogScroll}
                    tabIndex={-1} onFocusCapture={recordCatalogFocus} onBlurCapture={cancelCatalogFocus}>
                    <SurpriseMe pool={pool} loading={discovery.loading} />
                    {recommendations.items.length || discovery.loading ? <BoardHero items={recommendations.items} preserveOrder={true} />
                        : <section className={styles['recommendation-empty']} aria-label={'For you'}>
                            <p role={'status'}>{recommendations.suppressedCount > 0 ? copy.caughtUp : copy.featuredUnavailable}</p>
                            <a href={'#/discover'}>{copy.browseNew}</a>
                        </section>}
                    {categoryLinks.length ? <WatchCategoryNav links={categoryLinks} /> : null}
                    {showNeonRound ? <NeonRoundPanel enabled={true} /> : null}
                    {
                        continueWatchingPreview.items.length > 0 ?
                            <MetaRow
                                className={classnames(styles['board-row'], styles['continue-watching-row'], 'animation-fade-in')}
                                title={t.string('BOARD_CONTINUE_WATCHING')}
                                catalog={continueWatchingPreview}
                                itemComponent={ContinueWatchingItem}
                                notifications={notifications}
                            />
                            :
                            null
                    }
                    {
                        liveTvCatalog.items.length > 0 ?
                            <MetaRow
                                className={classnames(styles['board-row'], styles['board-row-landscape'], 'animation-fade-in')}
                                title={t.string('BOARD_CONTINUE_WATCHING_LIVE')}
                                catalog={liveTvCatalog}
                                itemComponent={LiveTvContinueWatchingItem}
                                notifications={notifications}
                            />
                            :
                            null
                    }
                    {showReading && <ReadingShelves active={routeActive} />}
                    <DiscoveryShelves sections={sections} pool={pool} loading={discovery.loading} failures={discovery.failures} onRetry={discovery.retry} />
                    {showCommunity ? <CommunityShelf /> : null}
                    {catalogRows.map(({ catalog, index }) => {
                        switch (catalog.content?.type) {
                            case 'Ready': {
                                if (!Array.isArray(catalog.content.content) || catalog.content.content.length === 0) return null;
                                return (
                                    <MetaRow
                                        key={index}
                                        className={classnames(styles['board-row'], styles[`board-row-${catalog.content.content[0].posterShape}`], 'animation-fade-in')}
                                        catalog={catalog}
                                        itemComponent={MetaItem}
                                    />
                                );
                            }
                            case 'Err': {
                                if (catalog.content.content !== 'EmptyContent' && catalog.content.content?.type !== 'EmptyContent') {
                                    return (
                                        <MetaRow
                                            key={index}
                                            className={classnames(styles['board-row'], 'animation-fade-in')}
                                            catalog={catalog}
                                            message={'This catalogue could not load. Refresh the page to try again.'}
                                        />
                                    );
                                }
                                return null;
                            }
                            default: {
                                return (
                                    <MetaRow
                                        key={index}
                                        loading={true}
                                        className={classnames(styles['board-row'], styles['board-row-poster'], 'animation-fade-in')}
                                        catalog={catalog}
                                        title={t.catalogTitle(catalog)}
                                    />
                                );
                            }
                        }
                    })}
                    {preview.hasMore || preview.total > CATALOG_PREVIEW_BATCH ? <div className={styles['catalogue-navigation']}>
                        <p role={'status'}>{preview.hasMore && preview.shown === 0
                            ? copy.cataloguesLeft(preview.total)
                            : copy.catalogueCount(preview.shown, preview.total)}</p>
                        {preview.hasMore ? <button ref={moreCatalogsButton} type={'button'} onClick={showMoreCatalogs}>
                            {copy.moreCatalogues}
                        </button> : null}
                    </div> : null}
                </div>
            </MainNavBars>
            {
                showStreamingServerWarning ?
                    <StreamingServerWarning className={styles['board-warning-container']} />
                    :
                    null
            }
        </div>
    );
};

const BoardFallback = () => (
    <div className={styles['board-container']}>
        <MainNavBars className={styles['board-content-container']} route={'board'} />
    </div>
);

module.exports = withCoreSuspender(Board, BoardFallback);
