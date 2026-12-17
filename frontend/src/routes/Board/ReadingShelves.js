// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const PropTypes = require('prop-types');
const { default: useWorkspaceAccess } = require('stremio/common/useWorkspaceAccess');
const { getWorkspaceAccess, peekWorkspaceAccess } = require('../../common/workspaceAccessRequest');
const { illustrationFor } = require('../../common/artworkFallback');
const { remoteSourcesAllowed } = require('../../common/remoteSources');
const { bookCover } = require('../Books/booksCovers');
const { bookEditionHref, readBrowseJson } = require('../Books/booksBrowse');
const { readRecent, recentHref, eventName } = require('../Books/booksRecent');
const previousReading = require('../Books/previousReading');
const { startBooksSearchRequest } = require('../Books/booksSearch');
const { startReadingSearch, mangaRoute } = require('../Search/unifiedSearch');
const copy = require('../../translations/readingDiscovery.en.json').readingCatalogue;
const styles = require('./DiscoveryShelves.less');

const mangaCover = (row) => /^https:\/\/cdn\.mangaupdates\.com\/image\/(?:thumb\/)?i[1-9][0-9]*\.(?:jpg|jpeg|png|webp|gif)$/.test(row.cover) ? row.cover : '';
function Card({ item }) {
    const [failed, setFailed] = React.useState('');
    const realCover = item.cover && item.cover !== failed;
    return <a className={styles.card} href={item.href}>
        <div className={styles.artwork}>{realCover ? <img loading="lazy" referrerPolicy="no-referrer" src={item.cover} alt="" onError={() => setFailed(item.cover)} /> :
            <span className={styles['illustrated-cover']} style={{ backgroundImage: `url("${illustrationFor(item.title, item.kind)}")` }}>{copy.placeholder}</span>}</div>
        <h3 dir="auto">{item.title}</h3><p dir="auto">{item.detail}</p>
    </a>;
}
Card.propTypes = { item: PropTypes.object.isRequired };

const readerId = /^[a-z0-9][a-z0-9_-]{0,127}$/i;
function mangaProgress(value) {
    if (!Array.isArray(value?.items)) return [];
    return value.items.slice(0, 8).filter((row) => row && !row.completed && readerId.test(row.id || '') && readerId.test(row.seriesId || '') &&
        typeof row.title === 'string' && row.title.length > 0 && row.title.length <= 300 && Number.isInteger(row.page) && row.page > 0 &&
        Number.isInteger(row.pageCount) && row.pageCount >= row.page && row.pageCount <= 10000)
        .map((row) => ({ title: row.title, kind: 'manga', updatedAt: Date.parse(row.updatedAt) || 0,
            href: mangaRoute('/read/' + row.id + '?series=' + row.seriesId), detail: 'Manga · Page ' + row.page + ' of ' + row.pageCount }));
}
function shelfItems(kind, data) {
    const books = kind === 'books';
    return (books ? data.books : data.items).slice(0, 6).map((row) => ({
        kind: books ? 'book' : 'manga', title: row.title, href: books ? bookEditionHref(row.id) : mangaRoute('/title/' + row.id),
        cover: books ? bookCover(row)?.src : mangaCover(row), detail: books ? row.authors || row.provider : row.kind,
    }));
}

function Shelf({ title, href, items, failed, retry }) {
    return <section className={styles.shelf} aria-label={title}>
        <div className={styles.heading}><h2>{title}</h2>{href && <a href={href}>{copy.browse}</a>}</div>
        {failed && <p role="status" className={styles.notice}>{copy.catalogueUnavailable} <button type="button" onClick={retry}>{copy.retry}</button></p>}
        {items?.length > 0 && <div className={styles.cards}>{items.map((item) => <Card key={item.href} item={item} />)}</div>}
    </section>;
}
Shelf.propTypes = { title: PropTypes.string.isRequired, href: PropTypes.string, items: PropTypes.array, failed: PropTypes.bool, retry: PropTypes.func };

function AccountShelves({ identity }) {
    const [results, setResults] = React.useState({});
    const [recent, setRecent] = React.useState(() => readRecent(identity));
    const [revision, setRevision] = React.useState(0);
    const [revoked, setRevoked] = React.useState(false);
    React.useEffect(() => {
        const changed = () => {
            if (peekWorkspaceAccess()?.accountId !== identity) { setRevoked(true); setRecent([]); setResults({}); }
            else setRecent(readRecent(identity));
        };
        const storage = (event) => {
            if (event.key === null || event.key === 'streamio-account') {
                if (localStorage.getItem('streamio-account') !== identity) { setRevoked(true); setRecent([]); setResults({}); }
            } else if (event.key === 'streamio-reading-recent-v1:' + identity) changed();
        };
        window.addEventListener(eventName, changed); window.addEventListener('streamio:account-updated', changed); window.addEventListener('storage', storage);
        return () => { window.removeEventListener(eventName, changed); window.removeEventListener('streamio:account-updated', changed); window.removeEventListener('storage', storage); };
    }, [identity]);
    React.useEffect(() => {
        if (revoked) return undefined;
        let active = true;
        const controller = new AbortController();
        previousReading(identity, controller.signal).then((items) => {
            if (active && !controller.signal.aborted && peekWorkspaceAccess()?.accountId === identity) setResults((old) => ({ ...old, previous: items }));
        }).catch(() => { /* Older positions may be unavailable in this browser. */ });
        const sources = remoteSourcesAllowed('reading') ? ['books', 'manga', 'resume'] : ['books', 'resume'];
        const requests = sources.map((kind) => {
            const write = async (result) => {
                if (active && (peekWorkspaceAccess() || await getWorkspaceAccess())?.accountId === identity && active) {
                    setResults((old) => ({ ...old, [kind]: result }));
                }
            };
            const options = { onTimeout: () => write(null), onSessionExpired: () => { if (active) setRevoked(true); } };
            const request = kind === 'resume' ? startBooksSearchRequest('/manga/api/reader/continue', { ...options, readJson: readBrowseJson,
                fetchImpl: async (url, init) => {
                    const response = await fetch(url, { ...init, redirect: 'error', headers: { ...init.headers, 'X-Streamio-Account': identity } });
                    if (response.status === 409 && active) setRevoked(true);
                    return response;
                } }) :
                startReadingSearch(kind, '', options);
            request.promise.then((value) => {
                if (value && !request.signal.aborted) return write(kind === 'resume' ? mangaProgress(value) : shelfItems(kind, value));
            }).catch(() => { if (!request.signal.aborted) return write(null); });
            return request;
        });
        return () => { active = false; controller.abort(); requests.forEach((request) => request.cancel()); };
    }, [identity, revision, revoked]);
    if (revoked || peekWorkspaceAccess()?.accountId !== identity) return null;
    const seen = new Set();
    const entries = [...recent.map((row) => ({ title: row.title, kind: row.kind, updatedAt: row.updatedAt, href: recentHref(row),
        detail: (row.kind === 'manga' ? 'Manga' : 'Book') + ' · ' + (row.unit || 'Page') + ' ' + row.page + ' of ' + row.total })),
    ...(results.resume || []), ...(results.previous || [])].sort((a, b) => b.updatedAt - a.updatedAt)
        .filter((row) => !seen.has(row.href) && seen.add(row.href)).slice(0, 8);
    return <>
        {entries.length > 0 && <Shelf title={copy.resume} items={entries} />}
        {(remoteSourcesAllowed('reading') ? ['books', 'manga'] : ['books']).map((kind) => <Shelf key={kind} title={copy[kind]} href={'#/' + kind} items={results[kind]} failed={results[kind] === null}
            retry={() => setRevision((value) => value + 1)} />)}
    </>;
}
AccountShelves.propTypes = { identity: PropTypes.string.isRequired };

function ReadingShelves({ active }) {
    const workspace = useWorkspaceAccess();
    return <div className={styles.discovery}>{active && workspace?.accountId && <AccountShelves key={workspace.accountId} identity={workspace.accountId} />}</div>;
}
ReadingShelves.propTypes = { active: PropTypes.bool.isRequired };
module.exports = ReadingShelves;
