// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const PropTypes = require('prop-types');
const { listAvailableEditions, getVerifiedEdition, downloadVerifiedEdition } = require('./verifiedEditions');
const shelf = require('./shelf');
const copy = require('../../translations/readingDiscovery.en.json').readingTorrents;
const { recentHref } = require('../Books/booksRecent');
const styles = require('./reading.less');

function CatalogEditionDownload({ editionKey, identity, sourceUrl }) {
    const [edition, setEdition] = React.useState(null);
    const [saved, setSaved] = React.useState(false);
    const [percent, setPercent] = React.useState(null);
    const [error, setError] = React.useState('');
    const transfer = React.useRef(null);
    const provenanceId = React.useId();
    const cancel = React.useCallback(() => {
        transfer.current?.abort();
        transfer.current = null;
        setPercent(null);
    }, []);
    React.useLayoutEffect(() => {
        const controller = new AbortController();
        let generation = 0;
        setEdition(null); setSaved(false); setPercent(null); setError('');
        async function refresh() {
            const request = ++generation;
            try {
                const entries = await listAvailableEditions(controller.signal, identity);
                const candidate = getVerifiedEdition(editionKey, entries);
                const match = candidate && (!sourceUrl || sourceUrl === 'https://archive.org/details/' + candidate.archiveId) ? candidate : null;
                const exists = match && await shelf.get(identity, match.id);
                if (controller.signal.aborted || request !== generation) return;
                if (!match) {
                    const downloading = Boolean(transfer.current);
                    cancel();
                    if (downloading) setError(copy.editionDisconnected);
                }
                setEdition(match); setSaved(Boolean(exists && exists.name === match.name && exists.size === match.size));
            } catch {
                if (!controller.signal.aborted && request === generation && !transfer.current) setEdition(null);
            }
        }
        refresh();
        window.addEventListener('streamio:catalog-editions', refresh);
        window.addEventListener('focus', refresh);
        const onStorage = (event) => { if (!event.key || event.key === 'reading-editions:v1:' + identity) refresh(); };
        window.addEventListener('storage', onStorage);
        return () => {
            controller.abort(); transfer.current?.abort();
            transfer.current = null;
            window.removeEventListener('streamio:catalog-editions', refresh);
            window.removeEventListener('focus', refresh);
            window.removeEventListener('storage', onStorage);
        };
    }, [editionKey, identity, sourceUrl, cancel]);
    if (!edition) return error ? <span className={styles.catalogDownload} role="status">{error}</span> : null;
    const manga = edition.kind === 'manga';
    const href = recentHref({ mode: 'file', kind: manga ? 'manga' : 'book', id: edition.id });
    async function download() {
        if (transfer.current) return;
        const controller = new AbortController();
        transfer.current = controller; setPercent(0); setError('');
        try {
            const { file, blob } = await downloadVerifiedEdition(editionKey, identity, controller.signal, (bytes) => {
                if (transfer.current === controller && !controller.signal.aborted) setPercent(Math.floor(bytes * 100 / edition.size));
            });
            controller.signal.throwIfAborted();
            await shelf.checkAccount(identity, controller.signal);
            await shelf.save(identity, file, blob, controller.signal);
            controller.signal.throwIfAborted();
            setSaved(true);
            window.location.hash = href;
        } catch (err) {
            if (transfer.current === controller && !controller.signal.aborted) setError(err.name === 'QuotaExceededError' ? 'Your browser storage is full.' : err.message || 'Download failed. Try again.');
        } finally {
            if (transfer.current === controller) { transfer.current = null; setPercent(null); }
        }
    }
    return <div className={styles.catalogDownload}>
        {percent !== null && <span role="status">{percent === 100 ? copy.verifyingPdf : `Downloading · ${percent}%`}</span>}
        {saved && percent === null ? <a className={styles.trigger} href={href} aria-describedby={provenanceId}>{manga ? copy.readVolume : copy.readSavedBook}</a> :
            <button type="button" className={styles.trigger} aria-describedby={provenanceId} onClick={percent === null ? download : cancel}>
                {percent !== null ? copy.cancel : manga ? copy.downloadVolume : copy.downloadBook}
            </button>}
        <small id={provenanceId} className={styles.editionSource}>{copy.connectedEditionSource}</small>
        {error && <span role="alert">{error}</span>}
    </div>;
}
CatalogEditionDownload.propTypes = { identity: PropTypes.string.isRequired, editionKey: PropTypes.string.isRequired, sourceUrl: PropTypes.string };
module.exports = CatalogEditionDownload;
