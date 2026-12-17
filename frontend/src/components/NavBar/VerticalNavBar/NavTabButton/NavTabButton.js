// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { Image } = require('stremio/components');
const styles = require('./styles');
const { Link } = require('react-router-dom');

const NavTabButton = ({ className, logo, icon, label, description, href, selected, onClick, external = false }) => {
    const renderLogoFallback = React.useCallback(() => (
        typeof icon === 'string' && icon.length > 0 ?
            <Icon className={styles['icon']} name={icon} />
            :
            null
    ), [icon]);
    const onDoubleClick = (event) => {
        if (!selected) return;
        const root = event.currentTarget.closest('[data-streamio-shell]')?.querySelector('[data-page-scroll-root]');
        // Reader panes have their own saved position; only reset the page scroller.
        if (root) root.scrollTo({ top: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    };
    const NavLink = external ? 'a' : Link;
    return (
        <NavLink className={classnames(className, styles['nav-tab-button-container'], { 'selected': selected, [styles['described']]: Boolean(description) })} title={description ? `${label} — ${description}` : label} aria-current={selected ? 'page' : undefined} {...(external ? { href } : { to: href })} onClick={onClick} onDoubleClick={onDoubleClick}>
            {
                typeof logo === 'string' && logo.length > 0 ?
                    <Image
                        className={styles['logo']}
                        src={logo}
                        alt={''}
                        renderFallback={renderLogoFallback}
                    />
                    :
                    typeof icon === 'string' && icon.length > 0 ?
                        <Icon className={styles['icon']} name={selected ? icon : `${icon}-outline`} />
                        :
                        null
            }
            {
                typeof label === 'string' && label.length > 0 ?
                    <>
                        <div className={styles['label']}>{label}</div>
                        {description && <span className={styles['description']}>{description}</span>}
                    </>
                    :
                    null
            }
        </NavLink>
    );
};

NavTabButton.propTypes = {
    className: PropTypes.string,
    logo: PropTypes.string,
    icon: PropTypes.string,
    label: PropTypes.string,
    description: PropTypes.string,
    href: PropTypes.string,
    external: PropTypes.bool,
    selected: PropTypes.bool,
    onClick: PropTypes.func
};

module.exports = NavTabButton;
