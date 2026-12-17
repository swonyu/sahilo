// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const { useNavigate } = require('react-router');
const { createSearchParams, useSearchParams } = require('react-router-dom');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const debounce = require('lodash.debounce');
const { useTranslation } = require('react-i18next');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { default: useRouteFocused } = require('stremio/common/useRouteFocused');
const Button = require('stremio/components/Button').default;
const TextInput = require('stremio/components/TextInput').default;
const { default: usePlayUrl } = require('stremio/common/usePlayUrl');
const { withCoreSuspender } = require('stremio/common/CoreSuspender');
const useSearchHistory = require('./useSearchHistory');
const useLocalSearch = require('./useLocalSearch');
const styles = require('./styles');
const useBinaryState = require('stremio/common/useBinaryState');

const SEARCH_SCOPES = new Set(['all', 'video', 'books', 'manga']);
const withSearchScope = (href, scope) => {
    if (!SEARCH_SCOPES.has(scope) || typeof href !== 'string') return href;
    const match = /^(#?\/search)(?:\?([^#]*))?(#.*)?$/.exec(href);
    if (!match) return href;
    const params = createSearchParams(match[2] || '');
    params.set('type', scope);
    return `${match[1]}?${params}${match[3] || ''}`;
};

const SearchBar = React.memo(({ className, query, active }) => {
    const { t } = useTranslation();
    const routeFocused = useRouteFocused();
    const searchHistory = useSearchHistory();
    const localSearch = useLocalSearch();
    const navigate = useNavigate();
    const { handlePlayUrl } = usePlayUrl();

    const [historyOpen, openHistory, closeHistory, ] = useBinaryState(query === null ? true : false);
    const [currentQuery, setCurrentQuery] = React.useState(query || '');
    const [previousRoute, setPreviousRoute] = React.useState({ query, active });
    const [searchParams, setSearchParams] = useSearchParams();
    const searchInputRef = React.useRef(null);
    const containerRef = React.useRef(null);
    const menuVisible = historyOpen && Boolean(searchHistory?.items?.length || localSearch?.items?.length);

    if (previousRoute.query !== query || previousRoute.active !== active) {
        setPreviousRoute({ query, active });
        setCurrentQuery(query || '');
    }

    const searchBarOnClick = React.useCallback(() => {
        if (!active) {
            navigate('/search');
        }
    }, [active, navigate]);

    const searchBarOnKeyDown = React.useCallback((event) => {
        if (!active) {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                searchBarOnClick();
            }
            return;
        }
        if (event.key !== 'Escape' || !menuVisible || event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229) return;
        event.preventDefault();
        event.stopPropagation();
        closeHistory();
        searchInputRef.current?.focus({ preventScroll: true });
    }, [active, menuVisible, searchBarOnClick, closeHistory]);

    const searchLinkOnMouseDown = React.useCallback((event) => {
        // Let the anchor receive native focus without Button's synthetic blur.
        event.nativeEvent.buttonBlurPrevented = true;
    }, []);

    const searchBarOnBlur = React.useCallback((event) => {
        if (menuVisible && (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget))) {
            closeHistory();
        }
    }, [menuVisible, closeHistory]);

    const searchHistoryOnClose = React.useCallback((event) => {
        if (historyOpen && containerRef.current && !containerRef.current.contains(event.target)) {
            closeHistory();
        }
    }, [historyOpen, closeHistory]);

    React.useEffect(() => {
        document.addEventListener('mousedown', searchHistoryOnClose);
        return () => {
            document.removeEventListener('mousedown', searchHistoryOnClose);
        };
    }, [searchHistoryOnClose]);

    const queryInputOnChange = React.useCallback(() => {
        const value = searchInputRef.current.value;
        setCurrentQuery(value);
        openHistory();
    }, [openHistory]);

    const queryInputOnKeyDown = React.useCallback((event) => {
        // Keep native caret and composition keys in this input at text boundaries.
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' ||
            event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229) {
            event.nativeEvent.spatialNavigationPrevented = true;
        }
    }, []);

    const queryInputOnPaste = React.useCallback((event) => {
        const pasted = event.clipboardData.getData('text');
        if (pasted) {
            handlePlayUrl(pasted);
        }
    }, [handlePlayUrl]);

    const queryInputOnSubmit = React.useCallback((event) => {
        if (event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229) return;
        event.preventDefault();
        const searchValue = event.currentTarget.value;
        setCurrentQuery(searchValue);
        setSearchParams((params) => {
            // Keep the chosen content scope while replacing the legacy query alias.
            const type = params.get('type');
            return { search: searchValue, ...(SEARCH_SCOPES.has(type) ? { type } : {}) };
        });
        closeHistory();
    }, [setSearchParams, closeHistory]);

    const queryInputClear = React.useCallback(() => {
        setCurrentQuery('');
        navigate('/search');
    }, [navigate]);

    const { search } = localSearch;
    const updateLocalSearchDebounced = React.useMemo(() => debounce(search, 250), [search]);

    React.useEffect(() => {
        updateLocalSearchDebounced(currentQuery);
        return () => updateLocalSearchDebounced.cancel();
    }, [currentQuery, updateLocalSearchDebounced]);

    React.useEffect(() => {
        if (routeFocused && active) {
            searchInputRef.current.focus();
        }
    }, [routeFocused, active]);

    return (
        <div className={classnames(className, styles['search-bar-container'], { 'active': active })} onClick={searchBarOnClick} ref={containerRef}
            role={active ? undefined : 'button'} tabIndex={active ? undefined : 0}
            aria-label={active ? undefined : t('SEARCH_OR_PASTE_LINK')}
            onKeyDown={searchBarOnKeyDown} onBlurCapture={searchBarOnBlur}>
            {
                active ?
                    <TextInput
                        ref={searchInputRef}
                        className={styles['search-input']}
                        type={'text'}
                        placeholder={t('SEARCH_OR_PASTE_LINK')}
                        aria-label={t('SEARCH_OR_PASTE_LINK')}
                        value={currentQuery}
                        onChange={queryInputOnChange}
                        onKeyDown={queryInputOnKeyDown}
                        onPaste={queryInputOnPaste}
                        onSubmit={queryInputOnSubmit}
                        onClick={openHistory}
                    />
                    :
                    <div className={styles['search-input']}>
                        <div className={styles['placeholder-label']}>{ t('SEARCH_OR_PASTE_LINK') }</div>
                    </div>
            }
            {
                !active ? <span className={styles['submit-button-container']} aria-hidden={true}>
                    <Icon className={styles['icon']} name={'search'} />
                </span> : currentQuery.length > 0 ?
                    <Button className={styles['submit-button-container']} aria-label={t('WORKSPACE_CLEAR_SEARCH', { defaultValue: 'Clear search' })} onClick={queryInputClear}>
                        <Icon className={styles['icon']} name={'close'} />
                    </Button>
                    :
                    <Button className={styles['submit-button-container']} aria-label={t('Search')} onClick={() => searchInputRef.current?.focus()}>
                        <Icon className={styles['icon']} name={'search'} />
                    </Button>
            }
            {
                menuVisible ?
                    <div className={styles['menu-container']} role={'region'} aria-label={t('SEARCH_SUGGESTIONS')}>
                        {
                            searchHistory?.items?.length > 0 ?
                                <div className={styles['items']}>
                                    <div className={styles['title']}>
                                        <div className={styles['label']}>{ t('STREMIO_TV_SEARCH_HISTORY_TITLE') }</div>
                                        <button className={styles['search-history-clear']} onClick={searchHistory.clear}>
                                            { t('CLEAR_HISTORY') }
                                        </button>
                                    </div>
                                    {
                                        searchHistory.items.slice(0, 8).map(({ query, deepLinks }, index) => (
                                            <Button key={index} className={styles['item']} href={withSearchScope(deepLinks.search, searchParams.get('type'))}
                                                onMouseDown={searchLinkOnMouseDown} onClick={closeHistory}>
                                                {query}
                                            </Button>
                                        ))
                                    }
                                </div>
                                :
                                null
                        }
                        {
                            localSearch?.items?.length ?
                                <div className={styles['items']}>
                                    <div className={styles['title']}>
                                        <div className={styles['label']}>{ t('SEARCH_SUGGESTIONS') }</div>
                                    </div>
                                    {
                                        localSearch.items.map(({ query, deepLinks }, index) => (
                                            <Button key={index} className={styles['item']} href={withSearchScope(deepLinks.search, searchParams.get('type'))}
                                                onMouseDown={searchLinkOnMouseDown} onClick={closeHistory}>
                                                {query}
                                            </Button>
                                        ))
                                    }
                                </div>
                                :
                                null
                        }
                    </div>
                    :
                    null
            }
        </div>
    );
});

SearchBar.displayName = 'SearchBar';

SearchBar.propTypes = {
    className: PropTypes.string,
    query: PropTypes.string,
    active: PropTypes.bool
};

const SearchBarFallback = ({ className }) => {
    const { t } = useTranslation();
    return (
        <label className={classnames(className, styles['search-bar-container'])}>
            <div className={styles['search-input']}>
                <div className={styles['placeholder-label']}>{ t('SEARCH_OR_PASTE_LINK') }</div>
            </div>
            <Button className={styles['submit-button-container']} tabIndex={-1}>
                <Icon className={styles['icon']} name={'search'} />
            </Button>
        </label>
    );
};

SearchBarFallback.propTypes = SearchBar.propTypes;

module.exports = withCoreSuspender(SearchBar, SearchBarFallback);
