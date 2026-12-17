// Streamio Services additions, 2026. GPL-2.0; see frontend/LICENSE.md.

const React = require('react');
const PropTypes = require('prop-types');
const { Link, useLocation, useNavigate } = require('react-router-dom');
const { COLLECTIONS, getServicesHref, getMovieHref, getMovieArt } = require('./movieCollections');
const { SECTIONS, getUpcoming, formatReleaseDate, readDiscoveryQuery, getDiscoveryHref, getDiscovery } = require('./collectionDiscovery');
const discoveryCopy = require('./collectionDiscoveryCopy');
const useCollectionLibrary = require('./useCollectionLibrary');
const { servicesCopy } = require('./servicesCopy');
const styles = require('./styles.less');

const { collections: copy } = servicesCopy();
const years = ({ films }) => `${films[0].year}–${films[films.length - 1].year}`;
const collectionShape = PropTypes.shape({
    id: PropTypes.string.isRequired,
    title: PropTypes.string.isRequired,
    scope: PropTypes.string.isRequired,
    films: PropTypes.arrayOf(PropTypes.shape({
        id: PropTypes.string.isRequired, title: PropTypes.string.isRequired, year: PropTypes.number.isRequired,
    })).isRequired,
    phases: PropTypes.arrayOf(PropTypes.shape({ start: PropTypes.number.isRequired, title: PropTypes.string.isRequired })).isRequired,
});

const CollectionArt = ({ id, backdrop = false }) => {
    const [failed, setFailed] = React.useState(false);
    return <div className={styles[backdrop ? 'collection-backdrop' : 'collection-poster']} aria-hidden={'true'}>
        <svg viewBox={'0 0 32 32'} width={'32'} height={'32'} fill={'none'} stroke={'currentColor'} strokeWidth={'1.5'} focusable={'false'}>
            <rect x={'4'} y={'6'} width={'24'} height={'20'} rx={'3'} />
            <path d={'M10 6v20m12-20v20M4 13h6m12 0h6M4 20h6m12 0h6'} />
        </svg>
        {!failed && <img src={getMovieArt(id, backdrop)} alt={''} loading={'lazy'} decoding={'async'} referrerPolicy={'no-referrer'}
            draggable={false} onError={() => setFailed(true)} />}
    </div>;
};
CollectionArt.propTypes = { id: PropTypes.string.isRequired, backdrop: PropTypes.bool };

// Expire date badges while a page stays open, and refresh after background suspension.
const useDiscoveryClock = () => {
    const [now, setNow] = React.useState(Date.now);
    React.useEffect(() => {
        const refresh = () => { if (!document.hidden) setNow(Date.now()); };
        const timer = setInterval(refresh, 60000);
        document.addEventListener('visibilitychange', refresh);
        return () => { clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
    }, []);
    return now;
};

const CollectionIndex = ({ query, missing }) => {
    const title = React.useRef(null);
    const navigate = useNavigate();
    const now = useDiscoveryClock();
    const { section, search } = readDiscoveryQuery(query);
    const { counts, groups } = getDiscovery({ section, search, now });
    React.useEffect(() => { title.current?.focus(); }, []);
    const change = (values, replace = false) => navigate(getDiscoveryHref(query, { section, search, ...values }), { replace });
    return <section aria-labelledby={'collections-heading'} className={styles['collections-panel']}>
        <header className={styles['collection-intro']}>
            <div>
                <h2 ref={title} tabIndex={-1} id={'collections-heading'}>{copy.title}</h2>
                <p>{discoveryCopy.summary(COLLECTIONS.length)}</p>
            </div>
            <label className={styles['collection-search']}>
                <span>{discoveryCopy.searchLabel}</span>
                <input type={'search'} value={search} maxLength={100} placeholder={discoveryCopy.searchPlaceholder}
                    onChange={(event) => change({ search: event.target.value }, true)} />
            </label>
        </header>
        {missing && <p className={styles['collection-notice']} role={'status'}>{copy.missing}</p>}
        <div className={styles['collection-filters']} role={'group'} aria-label={discoveryCopy.sections}>
            {SECTIONS.map(({ id, label }) => <button key={id} type={'button'} aria-pressed={section === id}
                onClick={() => change({ section: id })}>{label}<span>{counts[id]}</span></button>)}
        </div>
        <p className={styles['collection-result-count']} role={'status'} aria-live={'polite'}>
            {discoveryCopy.results(counts[section], search)}
        </p>
        {!groups.length && <div className={styles['collection-empty']}>
            <h3>{search ? discoveryCopy.noMatches : section === 'upcoming' ? discoveryCopy.noDates : discoveryCopy.noSection}</h3>
            <p>{search ? discoveryCopy.trySearch : discoveryCopy.browse}</p>
            <button className={styles['action']} type={'button'} onClick={() => change({ section: 'all', search: '' })}>{discoveryCopy.showAll}</button>
        </div>}
        {groups.map((group) => <section key={group.id} className={styles['collection-section']} aria-labelledby={`collection-section-${group.id}`}>
            <header><h3 id={`collection-section-${group.id}`}>{group.title}</h3><p>{group.description}</p></header>
            <ul className={styles['collection-grid']}>
                {group.items.map((collection) => {
                    const next = getUpcoming(collection.id, now);
                    return <li key={collection.id}>
                        <Link to={getServicesHref(query, true, collection.id)} className={styles['collection-card']}
                            data-collection={collection.id} aria-label={copy.open(collection.title, collection.films.length)}>
                            <CollectionArt id={collection.films[0].id} backdrop={true} />
                            <div className={styles['collection-card-copy']}>
                                <p className={styles['collection-card-meta']}>{copy.filmCount(collection.films.length)} · {years(collection)}</p>
                                <h4>{collection.title}<span aria-hidden={'true'}>→</span></h4>
                                {next && <p className={styles['collection-next']}><span>{discoveryCopy.next(next.title)}</span><span>{formatReleaseDate(next.date)} · {next.region}</span></p>}
                            </div>
                        </Link>
                    </li>;
                })}
            </ul>
        </section>)}
        <p className={styles['collection-access']}>{copy.indexAccess}</p>
    </section>;
};
CollectionIndex.propTypes = { query: PropTypes.object.isRequired, missing: PropTypes.bool };

const CollectionDetails = ({ collection, query, profile }) => {
    const location = useLocation();
    const now = useDiscoveryClock();
    const next = getUpcoming(collection.id, now);
    const title = React.useRef(null);
    const { saved, progress, save, cancel } = useCollectionLibrary(collection, profile);
    const pending = collection.films.filter(({ id }) => !saved?.has(id));
    const busy = progress?.busy === true;
    const groups = collection.phases.length ? collection.phases : [{ title: null, start: 0 }];
    React.useEffect(() => {
        title.current?.focus();
    }, [collection.id]);

    return <section aria-labelledby={'collection-heading'} className={styles['collections-panel']}>
        <Link to={getServicesHref(query, true)} className={styles['collection-back']}>
            <span aria-hidden={'true'}>←</span> {copy.back}
        </Link>
        <header className={styles['collection-detail-heading']}>
            <CollectionArt id={collection.films[0].id} backdrop={true} />
            <div className={styles['collection-detail-copy']}>
                <p className={styles['collection-eyebrow']}>{copy.filmCount(collection.films.length)} · {years(collection)} · {copy.order}</p>
                <h2 ref={title} tabIndex={-1} id={'collection-heading'}>{collection.title}</h2>
                <p>{collection.scope}</p>
            </div>
        </header>
        {next && <aside className={styles['collection-upcoming']} aria-label={discoveryCopy.nextFilm}>
            <div><p className={styles['collection-eyebrow']}>{discoveryCopy.catchUp}</p>
                <h3>{next.title}</h3>
                <p><time dateTime={next.date}>{formatReleaseDate(next.date)}</time> · {next.region}</p>
                <p>{next.note || discoveryCopy.revisit} {discoveryCopy.regionUnverified}</p>
            </div>
            <a href={next.source} target={'_blank'} rel={'noopener noreferrer'}>{discoveryCopy.official}</a>
            <small>{discoveryCopy.checked(formatReleaseDate(next.checkedAt))}</small>
        </aside>}
        <div className={styles['collection-save-panel']}>
            <p className={styles['collection-saved-count']}>
                {saved ? copy.savedCount(saved.size, collection.films.length) : copy.libraryUnavailable}
            </p>
            <div className={styles['collection-save-actions']}>
                <button type={'button'} className={styles['collection-primary']} aria-disabled={!saved || busy || !pending.length}
                    onClick={() => { if (saved && !busy && pending.length) save(collection.films.map(({ id }) => id)); }}>
                    {busy ? copy.saving : saved && !pending.length ? copy.allSaved : copy.addAll}
                </button>
                {busy && <button type={'button'} className={styles['action']} onClick={cancel}>{copy.stopSaving}</button>}
            </div>
            <p className={styles['collection-progress']} role={'status'} aria-live={'polite'} aria-atomic={'true'}>{progress ? copy.progress(progress) : ''}</p>
        </div>
        {groups.map(({ title: phase, start }, group) => <div className={styles['collection-film-group']} key={start}>
            {phase && <h3>{phase}</h3>}
            <ol start={start + 1} className={styles['collection-films']} aria-label={phase || copy.filmsInOrder}>
                {collection.films.slice(start, groups[group + 1]?.start).map((film, index) => {
                    const inLibrary = saved?.has(film.id);
                    const failed = progress?.failed.includes(film.id) && !inLibrary;
                    const number = start + index + 1;
                    return <li key={film.id} value={number} className={styles['collection-film']}>
                        <span className={styles['collection-number']} aria-hidden={'true'}>{String(number).padStart(2, '0')}</span>
                        <CollectionArt id={film.id} />
                        <div className={styles['collection-film-copy']}>
                            <Link to={getMovieHref(film.id)} state={{ from: location }} className={styles['collection-film-link']}>
                                <bdi>{film.title}</bdi>
                            </Link>
                            <p>{film.year}{failed ? ` · ${copy.couldNotAdd}` : ''}</p>
                        </div>
                        <button type={'button'} className={styles[inLibrary ? 'collection-in-library' : 'action']}
                            aria-disabled={inLibrary || !saved || busy} tabIndex={inLibrary ? -1 : undefined}
                            aria-label={inLibrary ? copy.savedLabel(film.title) : copy.addLabel(film.title, failed)}
                            onClick={() => { if (saved && !busy && !inLibrary) save([film.id]); }}>
                            {inLibrary ? <><span aria-hidden={'true'}>✓</span> {copy.inLibrary}</> : failed ? copy.retry : copy.add}
                        </button>
                    </li>;
                })}
            </ol>
        </div>)}
        <p className={styles['collection-access']}>{copy.access}</p>
    </section>;
};
CollectionDetails.propTypes = { collection: collectionShape.isRequired, query: PropTypes.object.isRequired, profile: PropTypes.object };

module.exports = { CollectionIndex, CollectionDetails };
