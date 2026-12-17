// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const { useTranslation } = require('react-i18next');
const { useLocation, useParams, useNavigate } = require('react-router');
const { useSearchParams } = require('react-router-dom');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const NotFound = require('stremio/routes/NotFound');
const { useProfile, useNotifications, useOnScrollToBottom, withCoreSuspender } = require('stremio/common');
const { default: toPath } = require('stremio-router/toPath');
const { Button, DelayedRenderer, Chips, Image, MainNavBars, LibItem, MultiselectMenu } = require('stremio/components');
const { default: Placeholder } = require('./Placeholder');
const useLibrary = require('./useLibrary');
const useSelectableInputs = require('./useSelectableInputs');
const styles = require('./styles');
const { default: useWorkspaceAccess } = require('stremio/common/useWorkspaceAccess');
const { useRouteActive } = require('stremio/common/useRouteFocused');
const useBrowseMemory = require('stremio/common/useBrowseMemory');
const { getActiveAccountId } = require('stremio/core/accountStorage');
const { libraryMatchesRoute, withLibraryTitle } = require('stremio/common/browseRouteIdentity');

const SCROLL_TO_BOTTOM_TRESHOLD = 400;
const normalizeTitle = (value) => typeof value === 'string'
    ? value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    : '';

function withModel(Library) {
    const LibraryWithModel = () => {
        const location = useLocation();
        const model = React.useMemo(() => {
            return typeof location.pathname === 'string' ?
                location.pathname.match('/library') ?
                    'library'
                    :
                    location.pathname.match('/continuewatching') ?
                        'continue_watching'
                        :
                        null
                :
                null;
        }, [location?.pathname]);

        if (model === null) return <NotFound />;

        return <Library model={model} />;
    };
    LibraryWithModel.displayName = 'LibraryWithModel';
    return LibraryWithModel;
}

const Library = ({ model }) => {
    const { type } = useParams();
    const location = useLocation();
    const routeActive = useRouteActive();
    const urlParams = React.useMemo(() => ({
        type
    }), [type]);
    const [queryParams, setQueryParams] = useSearchParams();
    const navigate = useNavigate();
    const { t } = useTranslation();
    const profile = useProfile();
    const workspace = useWorkspaceAccess();
    const notifications = useNotifications();
    const [library, loadNextPage] = useLibrary(model, urlParams, queryParams);
    const [typeSelect, sortChips, hasNextPage] = useSelectableInputs(library);
    const search = (queryParams.get('title') || '').slice(0, 100);
    const setSearch = React.useCallback((value) => setQueryParams((current) => {
        const next = new URLSearchParams(current);
        if (value) next.set('title', value.slice(0, 100)); else next.delete('title');
        return next;
    }, { replace: true }), [setQueryParams]);
    const searchRef = React.useRef(null);
    const scrollContainerRef = React.useRef(null);
    const searchTerms = React.useMemo(() => normalizeTitle(search).split(' ').filter(Boolean), [search]);
    const filteredCatalog = React.useMemo(() => searchTerms.length
        ? library.catalog.filter((item) => searchTerms.every((term) => normalizeTitle(item.name).includes(term)))
        : library.catalog, [library.catalog, searchTerms]);
    const allTypes = library.selectable.types.find((entry) => entry.type === null);
    const filteredType = Boolean(library.selected?.request.type);
    const clearSearch = () => { setSearch(''); searchRef.current?.focus(); };
    const accountScope = workspace?.accountId ?? getActiveAccountId?.() ?? profile.auth?.user?._id ?? null;
    const previousSearchOwner = React.useRef({ model, accountScope });
    React.useEffect(() => {
        const previous = previousSearchOwner.current;
        // Resolving initial workspace metadata is not an account switch.
        if (previous.model !== model || (previous.accountScope !== null && previous.accountScope !== accountScope)) setSearch('');
        previousSearchOwner.current = { model, accountScope };
    }, [model, accountScope, setSearch]);
    const navigateKeepingSearch = React.useCallback((value) => navigate(withLibraryTitle(toPath(value), search)), [navigate, search]);
    useBrowseMemory({
        containerRef: scrollContainerRef,
        routeKey: JSON.stringify([location.key, location.pathname, location.search]),
        accountScope,
        active: routeActive,
        ready: libraryMatchesRoute(library.selected?.request, type, queryParams),
        contentVersion: filteredCatalog,
    });
    const onScrollToBottom = React.useCallback(() => {
        if (hasNextPage) {
            loadNextPage();
        }
    }, [hasNextPage, loadNextPage]);
    const onScroll = useOnScrollToBottom(onScrollToBottom, SCROLL_TO_BOTTOM_TRESHOLD);
    React.useEffect(() => {
        if (!routeActive || !libraryMatchesRoute(library.selected?.request, type, queryParams) || !typeSelect.value) return;
        const path = withLibraryTitle(toPath(typeSelect.value), search);
        if (path !== location.pathname + location.search) navigate(path, { replace: true });
    }, [routeActive, type, typeSelect.value, library.selected, location.pathname, location.search, navigate, search, queryParams]);
    return (
        <MainNavBars className={styles['library-container']} route={model}>
            {
                profile.auth !== null || workspace ?
                    <div className={styles['library-content']}>
                        <header className={styles['library-header']}>
                            <div className={styles['search-field']}>
                                <label htmlFor={'library-title-search'}>Search this view</label>
                                <div className={styles['search-input-row']}>
                                    <input id={'library-title-search'} ref={searchRef} type={'search'} value={search} maxLength={100}
                                        placeholder={model === 'library' ? 'Find a saved title' : 'Find a title to resume'}
                                        autoComplete={'off'} aria-describedby={'library-result-count'}
                                        onChange={(event) => setSearch(event.target.value)}
                                        onKeyDown={(event) => {
                                            if (event.key === 'Escape' && search) { event.preventDefault(); clearSearch(); }
                                        }} />
                                    {search && <button type={'button'} aria-label={'Clear title search'} onClick={clearSearch}>Clear</button>}
                                </div>
                            </div>
                            <p id={'library-result-count'} className={styles['result-count']} role={'status'} aria-live={'polite'}>
                                {library.selected !== null && (searchTerms.length
                                    ? `${filteredCatalog.length} ${filteredCatalog.length === 1 ? 'match' : 'matches'} in ${library.catalog.length} ${hasNextPage ? 'loaded ' : ''}${library.catalog.length === 1 ? 'title' : 'titles'}`
                                    : `${library.catalog.length} ${library.catalog.length === 1 ? 'title' : 'titles'} ${hasNextPage ? 'loaded' : 'in this view'}`)}
                                {library.selected !== null && hasNextPage && <span>{' · Load more to include the rest.'}</span>}
                            </p>
                        </header>
                        <div className={styles['selectable-inputs-container']}>
                            <div className={styles['type-control']} role={'group'} aria-label={'Title type'}>
                                <span className={styles['control-label']}>Type</span>
                                <MultiselectMenu {...typeSelect} onSelect={navigateKeepingSearch} className={styles['select-input-container']} />
                            </div>
                            <div className={styles['sort-control']} role={'group'} aria-label={'Sort titles'}>
                                <span className={styles['control-label']}>Sort</span>
                                <Chips {...sortChips} onSelect={navigateKeepingSearch} />
                            </div>
                        </div>
                        {
                            library.selected === null ?
                                <DelayedRenderer delay={500}>
                                    <div className={styles['message-container']}>
                                        <Image className={styles['image']} src={require('/assets/images/empty.png')} alt={''} />
                                        <div className={styles['message-label']}>{model === 'library' ? t('LIBRARY_NOT_LOADED') : t('BOARD_CONTINUE_WATCHING_NOT_LOADED')}</div>
                                    </div>
                                </DelayedRenderer>
                                :
                                filteredCatalog.length === 0 ?
                                    <div className={styles['message-container']}>
                                        <Image className={styles['image']} src={require('/assets/images/empty.png')} alt={''} />
                                        <h2 className={styles['message-label']}>{searchTerms.length ? 'No matching titles'
                                            : filteredType ? 'No titles in this type yet'
                                                : model === 'library' ? 'Your library is empty' : 'Nothing to continue watching'}</h2>
                                        <p className={styles['message-description']}>{searchTerms.length
                                            ? hasNextPage ? 'Try a different title, clear your search or load more titles below.' : 'Try a different title or clear your search.'
                                            : filteredType ? 'Try all types or discover something new.'
                                                : model === 'library' ? 'Save a title from its details page to keep it here.'
                                                    : 'Start a movie or episode and return here to pick up where you left off.'}</p>
                                        <div className={styles['message-actions']}>
                                            {searchTerms.length > 0 && <button className={styles['secondary-action']} type={'button'} onClick={clearSearch}>Clear search</button>}
                                            {filteredType && allTypes && <button className={styles['secondary-action']} type={'button'}
                                                onClick={() => navigateKeepingSearch(allTypes.deepLinks.library)}>Show all types</button>}
                                            {!searchTerms.length && <Button className={styles['discover-action']} href={'#/discover'}>Discover titles</Button>}
                                        </div>
                                    </div>
                                    :
                                    <div ref={scrollContainerRef} className={classnames(styles['meta-items-container'], 'animation-fade-in')} onScroll={onScroll}>
                                        {
                                            filteredCatalog.map((libItem) => (
                                                <LibItem
                                                    {...libItem}
                                                    key={libItem._id}
                                                    data-browse-key={JSON.stringify([libItem.type, libItem._id])}
                                                    notifications={notifications}
                                                    removable={model === 'library'}
                                                    detailsVideosFirst={model === 'library'}
                                                />
                                            ))
                                        }
                                    </div>
                        }
                        {library.selected !== null && hasNextPage && <div className={styles['load-more-container']}>
                            <button className={styles['secondary-action']} type={'button'} onClick={loadNextPage}>Load more titles</button>
                        </div>}
                    </div>
                    :
                    <Placeholder />
            }
        </MainNavBars>
    );
};

Library.propTypes = {
    model: PropTypes.oneOf(['library', 'continue_watching']),
};

const LibraryFallback = ({ model }) => (
    <MainNavBars className={styles['library-container']} route={model} />
);

LibraryFallback.propTypes = Library.propTypes;

module.exports = withModel(withCoreSuspender(Library, LibraryFallback));
