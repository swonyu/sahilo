// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const PropTypes = require('prop-types');
const { useTranslation } = require('react-i18next');
const { useNavigateWithOrigin } = require('stremio-router');
const { Image } = require('stremio/components');
const { discoveryCopy } = require('./discoveryCopy');
const { ratingOf, yearOf, keyOf, detailsHref, pickRandom, eligible, isAnime } = require('./discoveryPolicy');
const styles = require('./SurpriseMe.less');
const { illustrationFor, artworkCopy } = require('../../common/artworkFallback');

const SurpriseMe = ({ pool, loading }) => {
    const { navigateWithOrigin } = useNavigateWithOrigin();
    const { i18n } = useTranslation();
    const copy = discoveryCopy(i18n.language);
    const previous = React.useRef(null);
    const [suggestion, setSuggestion] = React.useState({ item: null, count: 0 });
    const candidates = eligible(pool);
    const selected = candidates.find((item) => keyOf(item) === keyOf(suggestion.item));
    const choose = () => {
        const item = pickRandom(pool, previous.current);
        previous.current = keyOf(item);
        setSuggestion((current) => ({ item, count: current.count + 1 }));
    };
    return <section className={styles['surprise-me']} aria-label={copy.surprise} dir={copy.direction}>
        <div className={styles['actions']}>
            <button type={'button'} tabIndex={0} onClick={choose} disabled={!candidates.length}
                aria-busy={loading && !candidates.length} aria-describedby={'surprise-help surprise-status'}
                title={!candidates.length ? (loading ? copy.loading : copy.empty) : undefined}>
                {copy.surprise}
            </button>
        </div>
        <span id={'surprise-help'} className={styles['sr-only']}>{copy.surpriseHelp}</span>
        <div id={'surprise-status'} className={styles['sr-only']} role={'status'} aria-live={'polite'} aria-atomic={'true'}>
            {selected ? <p>{copy.suggestion(suggestion.count, selected.name, isAnime(selected) ? copy.anime : selected.type === 'series' ? copy.series : copy.movie, ratingOf(selected))}</p>
                : !loading && !candidates.length ? <p>{copy.empty}</p> : null}
            {selected && candidates.length === 1 ? <p>{copy.singleSuggestion}</p> : null}
        </div>
        {selected ? <div className={styles['suggestion']}>
            <Image src={selected.poster} fallbackSrc={selected.background} alt={''} loading={'lazy'} decoding={'async'}
                renderFallback={() => <span className={styles['illustrated-cover']} aria-hidden={'true'} title={artworkCopy.illustratedPlaceholder} style={{ background: `url("${illustrationFor(selected.name, isAnime(selected) ? 'anime' : selected.type)}") center / cover` }} />} />
            <div>
                <h3 dir={'auto'}>{selected.name}</h3>
                <p>{isAnime(selected) ? copy.anime : selected.type === 'series' ? copy.series : copy.movie} · IMDb {ratingOf(selected).toFixed(1)}{yearOf(selected) ? ` · ${yearOf(selected)}` : ''}</p>
                <a tabIndex={0} href={detailsHref(selected)} className={styles['details-link']}
                    aria-label={copy.explore(selected.name)} onClick={(event) => {
                        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
                        event.preventDefault();
                        navigateWithOrigin(detailsHref(selected));
                    }}>{copy.details}</a>
            </div>
        </div> : null}
    </section>;
};
SurpriseMe.propTypes = {
    pool: PropTypes.arrayOf(PropTypes.object).isRequired,
    loading: PropTypes.bool,
};
module.exports = SurpriseMe;
