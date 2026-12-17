// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const copy = require('../../translations/readingDiscovery.en.json').readingTorrents;
const PropTypes = require('prop-types');
const { illustrationFor } = require('../../common/artworkFallback');
const { torrentRequest } = require('./transfer');
const { searchReadingSources, inspectSourceTorrent } = require('./sourceTransfer');
const styles = require('./publicReading.less');

function formatBytes(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + ' KiB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MiB';
    return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GiB';
}

function TorrentSources({ identity, busy, run, onInspect, initialQuery = '', initialKind = 'books' }) {
    const [query, setQuery] = React.useState(initialQuery);
    const [kind, setKind] = React.useState(initialKind === 'manga' ? 'manga' : 'books');
    const [page, setPage] = React.useState(1);
    const [results, setResults] = React.useState(null);
    const [searched, setSearched] = React.useState('');
    const [hasNextPage, setHasNextPage] = React.useState(false);
    const load = (nextQuery, nextKind, nextPage) => run('Searching the torrent index…', async (signal) => {
        setResults(null);
        const found = await searchReadingSources(nextQuery, nextKind, nextPage, identity, signal);
        signal.throwIfAborted();
        setResults(found.items);
        setPage(found.page);
        setHasNextPage(found.hasNextPage);
        setSearched(nextQuery);
    });
    const search = (event) => { event.preventDefault(); load(query.trim(), kind, 1); };
    const inspect = (item) => run('Checking torrent metadata…', async (signal) => {
        // onInspect is the caller's listFiles callback. It must not go through run() again.
        await inspectSourceTorrent({ item: { ...item, kind }, identity, signal, torrentRequest, onInspect });
    });
    return <section className={styles.publicReading} aria-labelledby="torrent-index-heading">
        <div className={styles.heading}><span className={styles.eyebrow}>{copy.literatureSource}</span><h3 id="torrent-index-heading">{copy.sourceHeading}</h3></div>
        <p>{copy.sourceIntroduction}</p>
        <form className={styles.search} onSubmit={search}>
            <label htmlFor="torrent-index-query">{copy.sourceTitle}<input id="torrent-index-query" value={query} autoComplete="off" maxLength={100} minLength={2} disabled={!!busy}
                placeholder="A book or manga title" required onChange={(event) => setQuery(event.target.value)} /></label>
            <label htmlFor="torrent-index-kind">{copy.saveUnder}<select id="torrent-index-kind" value={kind} disabled={!!busy} onChange={(event) => { setKind(event.target.value); setResults(null); setHasNextPage(false); setPage(1); }}>
                <option value="books">{copy.books}</option><option value="manga">{copy.manga}</option></select></label>
            <button type="submit" disabled={!!busy || query.trim().length < 2}>{copy.searchTitles}</button>
        </form>
        <p className={styles.note}>{copy.sourceAvailability}</p>
        {results !== null && <div className={styles.results}><p role="status">{results.length ? results.length + ' editions for “' + searched + '”.' : 'No editions found. Try another title or the public archive.'}</p>
            <ul>{results.map((item) => <li key={item.id}><img className={styles.illustration} src={illustrationFor(item.id, kind === 'manga' ? 'manga' : 'book')} alt="" width="66" height="88" loading="lazy" title="Illustrated placeholder" /><div className={styles.record}><strong dir="auto">{item.title}</strong>
                <small>{formatBytes(item.size)} · {item.seeders === 1 ? '1 seeder' : item.seeders + ' seeders'} · <a href={item.sourceUrl} target="_blank" rel="noreferrer">{copy.sourceRecord}</a></small></div>
            <button type="button" disabled={!!busy} onClick={() => inspect(item)}>{copy.findFiles}</button></li>)}</ul>
            {(page > 1 || hasNextPage) && <p>
                <button type="button" disabled={!!busy || page <= 1} onClick={() => load(searched, kind, page - 1)}>{copy.previousPage}</button>
                {' '}{copy.pageLabel} {page}{' '}
                <button type="button" disabled={!!busy || !hasNextPage || page >= 3} onClick={() => load(searched, kind, page + 1)}>{copy.nextPage}</button>
            </p>}
        </div>}
    </section>;
}
TorrentSources.propTypes = {
    identity: PropTypes.string.isRequired,
    busy: PropTypes.string.isRequired,
    run: PropTypes.func.isRequired,
    onInspect: PropTypes.func.isRequired,
    initialQuery: PropTypes.string,
    initialKind: PropTypes.oneOf(['books', 'manga']),
};
module.exports = TorrentSources;
