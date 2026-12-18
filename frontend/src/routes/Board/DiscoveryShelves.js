const React = require('react');
const PropTypes = require('prop-types');
const { useTranslation } = require('react-i18next');
const { discoveryCopy } = require('./discoveryCopy');
const { useNavigateWithOrigin } = require('stremio-router');
const { Image } = require('stremio/components');
const { ratingOf, yearOf, keyOf, detailsHref, isAnime } = require('./discoveryPolicy');
const styles = require('./DiscoveryShelves.less');
const { illustrationFor, artworkCopy } = require('../../common/artworkFallback');

const DiscoveryShelves = ({ sections, pool, loading, failures, onRetry }) => {
    const { navigateWithOrigin } = useNavigateWithOrigin();
    const { i18n } = useTranslation();
    const copy = discoveryCopy(i18n.language);
    return <section className={styles['discovery']} aria-label={copy.discover} dir={copy.direction}>
        {loading && !pool.length ? React.createElement('p', { role: 'status' }, copy.loading) : null}
        {failures > 0 && !loading ? <div className={styles['notice']} role={'status'}>
            <span>{copy.failed}</span>
            <button type={'button'} onClick={onRetry}>{copy.retry}</button>
        </div> : null}
        {sections.filter((section) => section.items.length).map((section) => <section key={section.id} className={styles['shelf']} aria-labelledby={`shelf-${section.id}`}>
            <div className={styles['heading']}><h2 id={`shelf-${section.id}`}>{section.title}</h2><p>{section.subtitle}</p></div>
            <div className={styles['cards']}>
                {section.items.map((item) => <a key={keyOf(item)} href={detailsHref(item)} className={styles['card']}
                    aria-label={copy.card(item.name, isAnime(item) ? copy.anime : item.type === 'series' ? copy.series : copy.movie, ratingOf(item))}
                    onClick={(event) => {
                        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
                        event.preventDefault();
                        navigateWithOrigin(detailsHref(item));
                    }}>
                    <div className={styles['artwork']}>
                        <Image src={item.poster} fallbackSrc={item.background} alt={''} loading={'lazy'} decoding={'async'}
                            renderFallback={() => <div className={styles['illustrated-cover']} aria-hidden={'true'} style={{ backgroundImage: `linear-gradient(0deg, #12121ce6, transparent 65%), url("${illustrationFor(item.name, isAnime(item) ? 'anime' : item.type)}")` }}><span>{artworkCopy.illustratedPlaceholder}</span></div>} />
                        <span className={styles['rating']}>IMDb {ratingOf(item).toFixed(1)}</span>
                    </div>
                    <h3 dir={'auto'}>{item.name}</h3>
                    <p>{isAnime(item) ? copy.anime : item.type === 'series' ? copy.series : copy.movie}{yearOf(item) ? ` · ${yearOf(item)}` : ''}</p>
                </a>)}
            </div>
        </section>)}
        {sections.some((section) => section.items.length) ? <details className={styles['source-note']}>
            <summary>{copy.aboutRatings}</summary>
            <p>{copy.sourceNote}</p>
        </details> : null}
    </section>;
};
DiscoveryShelves.propTypes = {
    sections: PropTypes.arrayOf(PropTypes.shape({
        id: PropTypes.string, title: PropTypes.string, subtitle: PropTypes.string, items: PropTypes.arrayOf(PropTypes.object),
    })).isRequired,
    pool: PropTypes.arrayOf(PropTypes.object).isRequired,
    loading: PropTypes.bool,
    failures: PropTypes.number,
    onRetry: PropTypes.func.isRequired,
};
module.exports = DiscoveryShelves;
