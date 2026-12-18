// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: useRouteFocused } = require('stremio/common/useRouteFocused');
const Popup = require('stremio/components/Popup');
const useBinaryState = require('stremio/common/useBinaryState');
const NavMenuContent = require('./NavMenuContent');
const styles = require('./styles.less');

const NavMenu = (props) => {
    const routeFocused = useRouteFocused();
    const [menuOpen, , closeMenu, toggleMenu] = useBinaryState(false);
    const popupLabelOnClick = React.useCallback((event) => {
        if (!event.nativeEvent.togglePopupPrevented) {
            toggleMenu();
        }
    }, [toggleMenu]);
    const popupMenuOnClick = React.useCallback((event) => {
        event.nativeEvent.togglePopupPrevented = true;
    }, []);
    const accountTrigger = React.useRef(null);
    const openAccount = React.useCallback(() => {
        closeMenu();
        // Let the popup release its focus lock before the account modal takes it.
        requestAnimationFrame(() => {
            accountTrigger.current?.focus({ preventScroll: true });
            window.dispatchEvent(new Event('streamio:account-open'));
        });
    }, [closeMenu]);
    const { renderLabel: renderMenuLabel } = props;
    const renderLabel = React.useMemo(() => ({ ref, className, children }) => (
        renderMenuLabel({
            ref: (node) => { ref.current = node; accountTrigger.current = node; },
            className: classnames(className, { 'active': menuOpen }),
            onClick: popupLabelOnClick,
            expanded: menuOpen,
            children,
        })
    ), [menuOpen, popupLabelOnClick, renderMenuLabel]);
    const renderMenu = React.useCallback(() => (
        <NavMenuContent onClick={popupMenuOnClick} onAccountRequested={openAccount} />
    ), [openAccount, popupMenuOnClick]);
    React.useEffect(() => {
        if (!routeFocused) {
            closeMenu();
        }
    }, [routeFocused, closeMenu]);
    return (
        <Popup
            portal={true}
            autoFocus={true}
            open={menuOpen}
            direction={'bottom-left'}
            onCloseRequest={closeMenu}
            renderLabel={renderLabel}
            renderMenu={renderMenu}
            className={styles['nav-menu-popup-label']}
        />
    );
};

NavMenu.propTypes = {
    renderLabel: PropTypes.func
};

module.exports = NavMenu;
