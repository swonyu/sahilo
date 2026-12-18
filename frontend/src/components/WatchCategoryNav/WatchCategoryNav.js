// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const PropTypes = require('prop-types');
const { useTranslation } = require('react-i18next');
const classnames = require('classnames');
const { useNavigate } = require('react-router-dom');
const { default: toPath } = require('stremio-router/toPath');
const styles = require('./WatchCategoryNav.less');

const COPY = {
    en: { explore: 'Explore', navigation: 'Browse movies, series and anime', browse: (label) => `Browse ${label}`,
        movie: 'Movies', series: 'Series', anime: 'Anime' },
    ar: { explore: 'استكشف', navigation: 'تصفح الأفلام والمسلسلات والأنمي', browse: (label) => `تصفح ${label}`,
        movie: 'أفلام', series: 'مسلسلات', anime: 'أنمي' },
};

const WatchCategoryNav = ({ links, active = null, compact = false, className }) => {
    const navigate = useNavigate();
    const { i18n } = useTranslation();
    const copy = i18n.language?.toLowerCase().startsWith('ar') ? COPY.ar : COPY.en;
    if (!links.length) return null;
    return <nav className={classnames(styles['categories'], { [styles['compact']]: compact }, className)} aria-label={links.some((item) => item.id === 'books') ? 'Browse by format' : copy.navigation}>
        {React.createElement('span', { className: styles['label'] }, copy.explore)}
        <div className={styles['links']}>
            {links.map((item) => <a key={item.id} href={item.href} aria-label={copy.browse(copy[item.id] || item.label)}
                aria-current={active === item.id ? 'page' : undefined}
                className={classnames(styles['category'], { [styles['active']]: active === item.id })}
                title={[item.collection, item.source].filter(Boolean).join(' · ')}
                onClick={(event) => {
                    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
                    event.preventDefault();
                    // A catalogue is a new browsing origin for its subsequent title and player journey.
                    navigate(toPath(item.href));
                }}>
                <span>{copy[item.id] || item.label}</span>
                <span className={styles['arrow']} aria-hidden={'true'}>›</span>
            </a>)}
        </div>
    </nav>;
};

WatchCategoryNav.propTypes = {
    links: PropTypes.arrayOf(PropTypes.shape({
        id: PropTypes.string.isRequired, label: PropTypes.string.isRequired, href: PropTypes.string.isRequired,
        collection: PropTypes.string, source: PropTypes.string,
    })).isRequired,
    active: PropTypes.string,
    compact: PropTypes.bool,
    className: PropTypes.string,
};

module.exports = WatchCategoryNav;
