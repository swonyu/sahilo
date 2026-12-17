// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const PropTypes = require('prop-types');
const { bookEditionHref } = require('../Books/booksBrowse');
const BookCover = require('../Books/BookCover');
const { peekWorkspaceAccess, getWorkspaceAccess, clearWorkspaceAccess } = require('../../common/workspaceAccessRequest');
const { startReadingSearch, booksRoute, mangaRoute, mangaSearchRoute } = require('./unifiedSearch');
const styles = require('./styles');

const ReadingSection = ({ type, query, identity, onSessionExpired }) => {
    const [result, setResult] = React.useState({ status: 'loading' });
    const [revision, setRevision] = React.useState(0);
    React.useEffect(() => {
        let active = true;
        const applyCurrent = async (update) => {
            if (!active) return;
            const access = peekWorkspaceAccess() || await getWorkspaceAccess();
            if (active && access?.accountId === identity) update();
        };
        setResult({ status: 'loading' });
        const request = startReadingSearch(type, query, {
            onSessionExpired: () => applyCurrent(onSessionExpired),
            onTimeout: () => applyCurrent(() => setResult({ status: 'failed' })),
        });
        request.promise.then((data) => {
            if (data && !request.signal.aborted) return applyCurrent(() => {
                if (!request.signal.aborted) setResult({ status: 'ready', data });
            });
        }).catch(() => applyCurrent(() => { if (!request.signal.aborted) setResult({ status: 'failed' }); }));
        return () => { active = false; request.cancel(); };
    }, [type, query, identity, revision, onSessionExpired]);
    const books = type === 'books';
    const title = books ? 'Books' : 'Manga';
    const items = result.data?.[books ? 'books' : 'items'] || [];
    const href = books ? booksRoute(query) : mangaSearchRoute(query);
    return <section className={styles['reading-section']} aria-label={`${title} search results`}>
        <div className={styles['section-heading']}><h2>{title}</h2><a href={href}>Explore {title.toLowerCase()} <span aria-hidden={'true'}>→</span></a></div>
        <p className={styles['section-note']}>{books ? 'From the Books catalogue. Check each edition for reading and audio options.' : 'MangaUpdates catalogue. Chapters depend on your connected, authorized sources.'}</p>
        {result.status === 'loading' ? <p className={styles['reading-status']} role={'status'}>Searching {title.toLowerCase()}…</p>
            : result.status === 'failed' ? <div className={styles['reading-status']} role={'status'}><p>{title} search is unavailable right now.</p><button type={'button'} onClick={() => setRevision((value) => value + 1)}>Retry {title.toLowerCase()}</button></div>
                : items.length === 0 ? <p className={styles['reading-status']} role={'status'}>No {title.toLowerCase()} matched <bdi>{query}</bdi>. Try a title or author in the catalogue.</p>
                    : <>
                        {result.data.stale && <p role={'status'} className={styles['section-note']}>Showing recently saved catalogue results.</p>}
                        <ul className={styles['reading-results']}>{items.slice(0, 6).map((item) => <li key={item.id}>
                            <a className={styles['reading-result']} href={books ? bookEditionHref(item.id) : mangaRoute(`/title/${item.id}`)}>
                                {books ? <span className={styles['book-art']}><BookCover book={item} copy={{ coverUnavailable: 'No cover' }} /></span> : <span className={styles['manga-art']} aria-hidden={'true'}>{item.title.slice(0, 1)}</span>}
                                <span className={styles['reading-details']}><strong dir={'auto'}>{item.title}</strong><span dir={'auto'}>{books ? item.authors || item.provider : item.kind}</span><small>{books ? 'View in Books' : 'Title & reading options'}</small></span>
                            </a>
                        </li>)}</ul>
                    </>}
    </section>;
};

const ReadingResults = ({ query, identity, type }) => {
    const [expired, setExpired] = React.useState(false);
    const invalidate = React.useCallback(() => { setExpired(true); clearWorkspaceAccess(); }, []);
    React.useEffect(() => {
        const changed = () => { if (peekWorkspaceAccess()?.accountId !== identity) setExpired(true); };
        window.addEventListener('streamio:account-updated', changed);
        return () => window.removeEventListener('streamio:account-updated', changed);
    }, [identity]);
    if (expired) return <p role={'status'} className={styles['reading-status']}>Your session changed. <a href={'/login'}>Sign in</a> to search Books and Manga.</p>;
    return <div className={styles['reading-sections']}>
        {(type === 'all' || type === 'books') && <ReadingSection key={`books:${identity}:${query}`} type={'books'} query={query} identity={identity} onSessionExpired={invalidate} />}
        {(type === 'all' || type === 'manga') && <ReadingSection key={`manga:${identity}:${query}`} type={'manga'} query={query} identity={identity} onSessionExpired={invalidate} />}
    </div>;
};
ReadingSection.propTypes = { type: PropTypes.string.isRequired, query: PropTypes.string.isRequired, identity: PropTypes.string.isRequired, onSessionExpired: PropTypes.func.isRequired };
ReadingResults.propTypes = { query: PropTypes.string.isRequired, identity: PropTypes.string.isRequired, type: PropTypes.string.isRequired };
module.exports = ReadingResults;
