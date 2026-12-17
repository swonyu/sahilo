// Copyright (C) 2017-2023 Smart code 203358507
// Streamio Atlas: mixed movie, TV and anime hero from real catalog metadata.

const React = require('react');
const PropTypes = require('prop-types');
const { useTranslation } = require('react-i18next');
const { discoveryCopy } = require('./discoveryCopy');
const classnames = require('classnames');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { Button, Image } = require('stremio/components');
const { useMediaQuery } = require('stremio/common');
const styles = require('./BoardHero.less');
const { illustrationFor, artworkCopy } = require('../../common/artworkFallback');

const { featuredOf, detailsHref, isAnime, keyOf } = require('./discoveryPolicy');
const { canRotate, canAnimate } = require('./heroMotionPolicy');
const ROTATE_MS = 9000;

const BoardHero = ({ items: availableItems, preserveOrder = false }) => {
    const { i18n } = useTranslation();
    const copy = discoveryCopy(i18n.language);
    const [category, setCategory] = React.useState('all');
    const activeCategory = category !== 'all' && !featuredOf(availableItems, category).length ? 'all' : category;
    const items = React.useMemo(() => featuredOf(availableItems, activeCategory, { preserveOrder }), [availableItems, activeCategory, preserveOrder]);
    const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
    const [activeKey, setActiveKey] = React.useState(() => keyOf(items[0]) || null);
    const [rotationEnabled, setRotationEnabled] = React.useState(() => !reducedMotion);
    const pointerInteracting = React.useRef(false);
    const rotationAtPointerDown = React.useRef(false);
    const [hoverPaused, setHoverPaused] = React.useState(false);
    const [pageVisible, setPageVisible] = React.useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden');
    const [inViewport, setInViewport] = React.useState(true);
    const heroRef = React.useRef(null);
    const currentIndex = Math.max(0, items.findIndex((item) => keyOf(item) === activeKey));
    const current = items.length ? items[currentIndex] : null;
    const shouldRotate = canRotate({ enabled: rotationEnabled, hoverPaused, pageVisible, inViewport, itemCount: items.length });
    const shouldAnimate = canAnimate({ enabled: rotationEnabled, reducedMotion, hoverPaused, pageVisible, inViewport });

    React.useEffect(() => {
        if (reducedMotion) setRotationEnabled(false);
    }, [reducedMotion]);

    React.useEffect(() => {
        const nextKey = keyOf(items.find((item) => keyOf(item) === activeKey) || items[0]) || null;
        if (nextKey !== activeKey) setActiveKey(nextKey);
    }, [items, activeKey]);

    React.useEffect(() => {
        if (!shouldRotate) return undefined;
        const timer = setInterval(() => {
            setActiveKey((value) => {
                const index = items.findIndex((item) => keyOf(item) === value);
                return keyOf(items[(Math.max(index, 0) + 1) % items.length]);
            });
        }, ROTATE_MS);
        return () => clearInterval(timer);
    }, [items, shouldRotate]);

    React.useEffect(() => {
        const updateVisibility = () => setPageVisible(document.visibilityState !== 'hidden');
        document.addEventListener('visibilitychange', updateVisibility);
        return () => document.removeEventListener('visibilitychange', updateVisibility);
    }, []);

    React.useEffect(() => {
        if (typeof IntersectionObserver === 'undefined' || !heroRef.current) return undefined;
        const observer = new IntersectionObserver(([entry]) => setInViewport(entry.isIntersecting));
        observer.observe(heroRef.current);
        return () => observer.disconnect();
    }, []);
    if (!current) {
        return <section ref={heroRef} className={classnames(styles['hero'], styles['placeholder'])}
            data-motion-paused={!pageVisible || !inViewport || reducedMotion ? 'true' : undefined} aria-hidden={'true'} />;
    }
    const watchHref = detailsHref(current);
    const actionLabel = current.type === 'series' ? copy.episodes : current.type === 'anime' ? copy.details : copy.exploreMovie;
    const meta = [isAnime(current) ? copy.anime : current.type === 'series' ? copy.series : current.type === 'movie' ? copy.movie : null, current.releaseInfo, current.runtime]
        .filter(Boolean).join('  ·  ');
    return (
        <section ref={heroRef} className={styles['hero']} role={'group'} aria-roledescription={'carousel'} aria-label={copy.featured}
            onMouseEnter={() => setHoverPaused(true)} onMouseLeave={() => setHoverPaused(false)}
            onPointerDownCapture={() => { pointerInteracting.current = true; }}
            onPointerUpCapture={() => { pointerInteracting.current = false; }}
            onPointerCancelCapture={() => { pointerInteracting.current = false; }}
            onFocus={() => { if (!pointerInteracting.current) setRotationEnabled(false); }}>
            {items.length > 1 ? (
                <button type={'button'} className={styles['rotation-control']}
                    aria-label={rotationEnabled ? copy.pause : copy.play}
                    onPointerDown={() => { rotationAtPointerDown.current = rotationEnabled; }}
                    onClick={(event) => {
                        if (event.detail > 0 && rotationAtPointerDown.current) setRotationEnabled(false);
                        else if (event.detail > 0) setRotationEnabled(true);
                        else setRotationEnabled((value) => !value);
                        setHoverPaused(false);
                        rotationAtPointerDown.current = false;
                    }}>
                    <Icon name={rotationEnabled ? 'pause' : 'play'} />
                </button>
            ) : null}
            {items.map((item, itemIndex) => (
                <Image key={keyOf(item)} className={classnames(styles['backdrop'], { [styles['active']]: item === current })}
                    src={item.background} fallbackSrc={item.poster} alt={''} aria-hidden={'true'} decoding={'async'}
                    loading={itemIndex === 0 ? 'eager' : 'lazy'}
                    renderFallback={() => <div className={classnames(styles['backdrop'], { [styles['active']]: item === current })} aria-hidden={'true'} title={artworkCopy.illustratedPlaceholder} style={{ background: `url("${illustrationFor(item.name, isAnime(item) ? 'anime' : item.type)}") center / cover` }} />} />
            ))}
            <div className={styles['shade']} />
            <div className={classnames(styles['ambient'], { [styles['ambient-paused']]: !shouldAnimate })} aria-hidden={'true'} />
            <div className={styles['categories']} role={'group'} aria-label={copy.categories}>
                {[['all', copy.all], ['movie', copy.movies], ['series', copy.seriesPlural], ['anime', copy.anime]].map(([value, label]) =>
                    <button key={value} type={'button'} aria-pressed={activeCategory === value}
                        disabled={!featuredOf(availableItems, value).length}
                        onClick={() => { setCategory(value); setActiveKey(null); }}>{label}</button>)}
            </div>
            <div className={styles['content']} key={keyOf(current)} role={'group'} aria-roledescription={'slide'}
                aria-label={`${current.name}, ${currentIndex + 1} of ${items.length}`} aria-live={shouldRotate ? 'off' : 'polite'}>
                <h2 className={styles['sr-title']} dir={'auto'}>{current.name}</h2>
                <Image className={styles['logo']} src={current.logo} alt={''} aria-hidden={'true'} loading={'eager'}
                    renderFallback={() => <div dir={'auto'} className={styles['title']} aria-hidden={'true'}>{current.name}</div>} />
                {meta ? <div className={styles['meta']}>{meta}</div> : null}
                {current.description ? <p dir={'auto'} className={styles['description']}>{current.description}</p> : null}
                <div className={styles['actions']}>
                    {watchHref ? <Button className={styles['primary']} href={watchHref} title={copy.explore(current.name)} aria-label={`${actionLabel}: ${current.name}`}>
                        <Icon className={styles['icon']} name={'chevron-forward'} />
                        <span>{actionLabel}</span>
                    </Button> : null}
                </div>
            </div>
            {items.length > 1 ? (
                <div className={styles['dots']} role={'group'} aria-label={copy.controls}>
                    {items.map((item) => (
                        <button key={keyOf(item)} type={'button'} aria-pressed={item === current}
                            aria-label={copy.show(item.name)} className={classnames(styles['dot'], { [styles['active']]: item === current })}
                            onClick={() => { setActiveKey(keyOf(item)); setRotationEnabled(false); }} />
                    ))}
                </div>
            ) : null}
        </section>
    );
};

BoardHero.propTypes = {
    items: PropTypes.arrayOf(PropTypes.object).isRequired,
    preserveOrder: PropTypes.bool,
};

module.exports = BoardHero;
