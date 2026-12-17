// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const { useTranslation } = require('react-i18next');
const { workspaceUiCopy } = require('stremio/common/workspaceUiCopy');
const { useGoBack } = require('stremio-router');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { Image } = require('stremio/components');
const { useFullscreen } = require('stremio/common/Fullscreen');
const { useHorizontalNavGamepadNavigation } = require('stremio/services/GamepadNavigation');
const SearchBar = require('./SearchBar');
const NavMenu = require('./NavMenu');
const styles = require('./styles');
const { default: useWorkspaceAccess } = require('stremio/common/useWorkspaceAccess');
const { Link } = require('react-router-dom');

const stopControlActivation = (event) => { if (event.key === ' ' || event.key === 'Enter') event.stopPropagation(); };
const stopControlPointer = (event) => event.stopPropagation();

const HorizontalNavBar = React.memo(({ className, route, query, title, backButton, searchBar, fullscreenButton, navMenu, originPath, onBackButtonClick, hdrInfo, actions, ...props }) => {
    const { t, i18n } = useTranslation();
    const copy = workspaceUiCopy(i18n.language);
    const goBack = useGoBack(originPath);
    const backButtonOnClick = onBackButtonClick || goBack;
    const workspace = useWorkspaceAccess();
    const [fullscreen, requestFullscreen, exitFullscreen, , supported] = useFullscreen();
    const renderNavMenuLabel = React.useCallback(({ ref, className, onClick, children, expanded }) => (
        <button type={'button'} onKeyDown={stopControlActivation} onKeyUp={stopControlActivation} onMouseDown={stopControlPointer} ref={ref} aria-label={copy.accountMenu} aria-expanded={expanded} className={classnames(className, styles['button-container'], styles['menu-button-container'])} onClick={onClick}>
            <Icon className={styles['icon']} name={'person-outline'} /><span className={styles['account-label']}>{copy.account}</span>
            {children}
        </button>
    ), [copy]);
    useHorizontalNavGamepadNavigation(route || className, backButton ? backButtonOnClick : undefined);
    return (
        <nav {...props} aria-label={searchBar ? (navMenu ? 'Search and account' : 'Search') : (navMenu ? 'Account navigation' : 'Page navigation')} dir={copy.direction} className={classnames(className, styles['horizontal-nav-bar-container'])}>
            {
                backButton ?
                    <button type={'button'} onKeyDown={stopControlActivation} onKeyUp={stopControlActivation} onMouseDown={stopControlPointer} aria-label={copy.back} className={classnames(styles['button-container'], styles['back-button-container'])} onClick={backButtonOnClick}>
                        <Icon className={styles['icon']} name={'chevron-back'} />
                    </button>
                    :
                    <Link to={'/'} aria-label={'Sahilo Home'} className={styles['logo-container']}>
                        <Image
                            className={styles['logo']}
                            src={'/branding/sahlio-opaque-20261117-c651a744/icon-128.png'}
                            alt={''}
                        />
                    </Link>
            }
            {workspace?.release?.label && !backButton ? <span className={styles['release-badge']} aria-label={copy.release}>{workspace.release.label}</span> : null}
            {
                typeof title === 'string' && title.length > 0 ?
                    <h2 className={styles['title']}>{title}</h2>
                    :
                    null
            }
            {
                searchBar && route !== 'addons' ?
                    <SearchBar className={styles['search-bar']} query={query} active={route === 'search'} />
                    :
                    null
            }
            <div className={styles['buttons-container']}>
                {actions}
                {
                    hdrInfo && (hdrInfo.gamma === 'pq' || hdrInfo.gamma === 'hlg') ?
                        <div className={styles['hdr-indicator']} title={hdrInfo.gamma === 'pq' ? 'HDR10' : 'HLG'}>
                            <Icon className={styles['icon']} name={'hdr'} />
                        </div>
                        :
                        null
                }
                {
                    supported && fullscreenButton ?
                        <button type={'button'} onKeyDown={stopControlActivation} onKeyUp={stopControlActivation} onMouseDown={stopControlPointer} className={styles['button-container']} aria-label={fullscreen ? t('EXIT_FULLSCREEN') : t('ENTER_FULLSCREEN')} title={fullscreen ? t('EXIT_FULLSCREEN') : t('ENTER_FULLSCREEN')} onClick={fullscreen ? exitFullscreen : requestFullscreen}>
                            <Icon className={styles['icon']} name={fullscreen ? 'minimize' : 'maximize'} />
                        </button>
                        :
                        null
                }
                {
                    navMenu ?
                        <NavMenu renderLabel={renderNavMenuLabel} />
                        :
                        null
                }
            </div>
        </nav>
    );
});

HorizontalNavBar.displayName = 'HorizontalNavBar';

HorizontalNavBar.propTypes = {
    className: PropTypes.string,
    route: PropTypes.string,
    query: PropTypes.string,
    title: PropTypes.string,
    backButton: PropTypes.bool,
    searchBar: PropTypes.bool,
    fullscreenButton: PropTypes.bool,
    actions: PropTypes.node,
    navMenu: PropTypes.bool,
    originPath: PropTypes.string,
    onBackButtonClick: PropTypes.func,
    hdrInfo: PropTypes.shape({
        gamma: PropTypes.string,
    }),
};

module.exports = HorizontalNavBar;
