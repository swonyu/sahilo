// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const featureCopy = require('../../translations/readingDiscovery.en.json').publicReading;
const React = require('react');
const PropTypes = require('prop-types');
const { searchPublic, preparePublic, receivePublic } = require('./publicTransfer');
const { illustrationFor } = require('../../common/artworkFallback');
const styles = require('./publicReading.less');

const size = (bytes) => (bytes / 1024 / 1024).toFixed(1) + ' MiB';
function PublicReading({ identity, busy, run, onSave, onProgress, onDownloadTorrent, savedIds, initialQuery = '', initialKind = 'books' }) {
    const [query, setQuery] = React.useState(initialQuery), [kind, setKind] = React.useState(initialKind);
    const [results, setResults] = React.useState(null), [edition, setEdition] = React.useState(null);
    const [searched, setSearched] = React.useState('');
    const search = (event) => {
        event.preventDefault();
        run('Searching the public archive…', async (signal) => {
            setEdition(null); setResults(null);
            const items = await searchPublic(query, kind, identity, signal);
            signal.throwIfAborted(); setResults(items); setSearched(query);
        });
    };
    const inspect = (item) => run('Checking torrent metadata…', async (signal) => {
        setEdition(null);
        const prepared = await preparePublic(item.id, identity, signal);
        signal.throwIfAborted(); setEdition(prepared);
    });
    const download = (file) => run('Verifying ' + file.name, async (signal, heartbeat) => {
        const blob = await receivePublic(edition, file, identity, signal, (bytes) => onProgress(bytes / file.size), heartbeat);
        await onSave(file, blob, signal, kind);
    });
    const downloadTorrent = () => run(featureCopy.preparingTorrentFile, async (signal) => {
        signal.throwIfAborted();
        onDownloadTorrent(edition.manifest.torrent, edition.torrentBlob);
    });
    return <section className={styles.publicReading} aria-labelledby="public-reading-heading">
        <div className={styles.heading}><span className={styles.eyebrow}>{featureCopy.findABookToKeep}</span><h3 id="public-reading-heading">{featureCopy.searchThePublicArchive}</h3></div>
        <p>{featureCopy.findEditionsWhoseSourceDeclaresPublic}</p>
        <form className={styles.search} onSubmit={search}>
            <label htmlFor="public-reading-query">{featureCopy.title}<input id="public-reading-query" value={query} autoComplete="off" maxLength={100} minLength={2}
                placeholder="A book or manga title" required onChange={(event) => setQuery(event.target.value)} /></label>
            <label htmlFor="public-reading-kind">{featureCopy.collection}<select id="public-reading-kind" value={kind} disabled={!!busy} onChange={(event) => { setKind(event.target.value); setEdition(null); setResults(null); }}>
                <option value="books">{featureCopy.books}</option><option value="manga">{featureCopy.mangaComics}</option></select></label>
            <button type="submit" disabled={!!busy || query.trim().length < 2}>{featureCopy.searchTitles}</button>
        </form>
        <p className={styles.note}>{featureCopy.searchRunsOnlyWhenYouAsk}</p>
        {results !== null && <div className={styles.results}><p role="status">{results.length ? results.length + ' source records for “' + searched + '”. File availability is checked separately.' : 'No matching licensed source records. Try a shorter title or another collection.'}</p>
            <ul>{results.map((item) => <li key={item.id}><img className={styles.illustration} src={illustrationFor(item.id, kind === 'manga' ? 'manga' : 'book')} alt="" width="66" height="88" loading="lazy" title="Illustrated placeholder" /><div className={styles.record}><strong dir="auto">{item.title}</strong>{item.creator && <span dir="auto">{item.creator}</span>}
                <small><a href={item.sourceUrl} target="_blank" rel="noreferrer">{featureCopy.archiveSource}</a> · <a href={item.license.url} target="_blank" rel="noreferrer">{item.license.label}</a></small></div>
            <button type="button" disabled={!!busy} onClick={() => inspect(item)}>{featureCopy.checkFiles}</button></li>)}</ul></div>}
        {edition && <div className={styles.edition}><h4 dir="auto">{edition.manifest.title}</h4>
            <p>{featureCopy.torrentMetadataVerifiedAFileBecomes}</p>
            <p><a href={edition.manifest.sourceUrl} target="_blank" rel="noreferrer">{featureCopy.viewOriginalItem}</a> · <a href={edition.manifest.license.url} target="_blank" rel="noreferrer">{edition.manifest.license.label}</a></p>
            <button type="button" disabled={!!busy} onClick={downloadTorrent}>{featureCopy.downloadTorrent}</button>
            <p className={styles.note}>{featureCopy.downloadTorrentHelp}</p>
            <ul>{edition.files.map((file) => <li key={file.id}><div><strong dir="auto">{file.name}</strong><small>{size(file.size)} · {file.reason || 'Ready to verify over HTTPS'}</small></div>
                {savedIds.includes(file.id) ? <span>{featureCopy.saved}</span> : <button type="button" disabled={!!busy || !!file.reason} onClick={() => download(file)}>{featureCopy.verifySave}</button>}</li>)}</ul>
        </div>}
    </section>;
}
PublicReading.propTypes = { identity: PropTypes.string.isRequired, busy: PropTypes.string.isRequired, run: PropTypes.func.isRequired,
    initialQuery: PropTypes.string, initialKind: PropTypes.oneOf(['books', 'manga']),
    onSave: PropTypes.func.isRequired, onDownloadTorrent: PropTypes.func.isRequired, onProgress: PropTypes.func.isRequired, savedIds: PropTypes.arrayOf(PropTypes.string).isRequired };
module.exports = PublicReading;
