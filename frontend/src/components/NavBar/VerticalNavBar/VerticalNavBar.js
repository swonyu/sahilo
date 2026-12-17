// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { useTranslation } = require('react-i18next');
const NavTabButton = require('./NavTabButton');
const styles = require('./styles');

const VerticalNavBar = React.memo(React.forwardRef(({ className, selected, tabs }, ref) => {
    const { t } = useTranslation();
    const revealFocusedTab = React.useCallback((event) => {
        const rail = event.currentTarget;
        const tab = event.target;
        if (rail.scrollWidth <= rail.clientWidth || !tab || typeof tab.getBoundingClientRect !== 'function') return;
        const railBounds = rail.getBoundingClientRect();
        const tabBounds = tab.getBoundingClientRect();
        // Scroll this horizontal rail only. Do not move focus or any ancestor.
        const offset = tabBounds.left < railBounds.left ? tabBounds.left - railBounds.left
            : tabBounds.right > railBounds.right ? tabBounds.right - railBounds.right : 0;
        if (offset) rail.scrollLeft += offset;
    }, []);
    return (
        <nav ref={ref} aria-label={'Primary navigation'} className={classnames(className, styles['vertical-nav-bar-container'])} onFocusCapture={revealFocusedTab}>
            {
                Array.isArray(tabs) ?
                    tabs.map((tab, index) => (
                        <NavTabButton
                            key={index}
                            className={styles['nav-tab-button']}
                            selected={tab.id === selected}
                            href={tab.href}
                            external={tab.external}
                            logo={tab.logo}
                            icon={tab.icon}
                            label={t(tab.label)}
                            description={tab.description ? t(tab.description) : undefined}
                            onClick={tab.onClick}
                        />
                    ))
                    :
                    null
            }
        </nav>
    );
}));

VerticalNavBar.displayName = 'VerticalNavBar';

VerticalNavBar.propTypes = {
    className: PropTypes.string,
    selected: PropTypes.string,
    tabs: PropTypes.arrayOf(PropTypes.shape({
        id: PropTypes.string,
        label: PropTypes.string,
        description: PropTypes.string,
        logo: PropTypes.string,
        icon: PropTypes.string,
        href: PropTypes.string,
        external: PropTypes.bool,
        onClick: PropTypes.func
    }))
};

module.exports = VerticalNavBar;
