// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const featureCopy = require('../../translations/readingDiscovery.en.json').readingTorrents;
const { updateRecent, recentHref, shelfKind } = require('../Books/booksRecent');
const React = require('react');
const PropTypes = require('prop-types');
const { listFiles, receive, MAX_FILE } = require('./transfer');
const shelf = require('./shelf');
const { checkAccount } = shelf;
const { importVerifiedEditions } = require('./verifiedEditions');
const ArchiveReader = require('./ArchiveReader');
const ShelfCover = require('./ShelfCover');
const PublicReading = require('./PublicReading');
const TorrentSources = require('./TorrentSources');
const PdfReader = React.lazy(() => import('../Books/PdfReader'));
const styles = require('./reading.less');

const mb = (bytes) => bytes < 1024 * 1024 ? Math.max(1, Math.ceil(bytes / 1024)) + ' KiB' : (bytes / 1024 / 1024).toFixed(1) + ' MiB';
const suffix = (name) => name.split('.').pop().toUpperCase();
const canRead = (file) => /\.(epub|cbz)$/i.test(file.name) || (/\.pdf$/i.test(file.name) && file.size <= 64 * 1024 * 1024);
function saveCopy(file, blob) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = file.name;
    document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}
async function savedReader(identity, item, signal) {
    const blob = await shelf.load(identity, item.id);
    if (!blob) throw new Error('This file is no longer on your shelf.');
    await checkAccount(identity, signal);
    signal.throwIfAborted();
    return { item, blob, book: { id: item.id, title: item.name, kind: item.kind, file: new File([blob], item.name), accessType: 'local_pdf' } };
}
function DownloadRoom({ identity, onExit, query, kind, savedFile }) {
    const dialog = React.useRef(null), fileInput = React.useRef(null), localInput = React.useRef(null);
    const editionsInput = React.useRef(null), filesHeading = React.useRef(null);
    const active = React.useRef(null), alive = React.useRef(true);
    const [engine, setEngine] = React.useState(null), [magnet, setMagnet] = React.useState('');
    const [files, setFiles] = React.useState([]), [saved, setSaved] = React.useState([]);
    const [busy, setBusy] = React.useState(''), [progress, setProgress] = React.useState(null);
    const [message, setMessage] = React.useState(''), [problem, setProblem] = React.useState('');
    const [verified, setVerified] = React.useState(false);
    const [shelfState, setShelfState] = React.useState('loading');
    const [reading, setReading] = React.useState(null);
    const [confirmRemove, setConfirmRemove] = React.useState(null);
    const [sourceMode, setSourceMode] = React.useState('index');
    React.useEffect(() => {
        alive.current = true;
        const controller = new AbortController();
        dialog.current.showModal();
        setShelfState('loading');
        const signal = controller.signal;
        checkAccount(identity, signal).then(() => {
            if (signal.aborted) return;
            setVerified(true);
            fetch('/site-config.json', { signal, cache: 'no-store', redirect: 'error' }).then((response) => {
                if (!response.ok) throw new Error();
                return response.json();
            }).then((config) => {
                if (!signal.aborted) setEngine(config.streamingServerUrl === window.location.origin + '/server/' ? '/server' : 'http://127.0.0.1:11470');
            }).catch(() => { if (!signal.aborted) setProblem('Could not check the torrent engine. Public archive search is available.'); });
            return shelf.list(identity).then(async (entries) => {
                if (signal.aborted) return;
                setSaved(entries);
                if (savedFile) {
                    const item = entries.find((file) => file.id === savedFile);
                    if (!item) throw new Error('This file is no longer on your shelf.');
                    setReading(await savedReader(identity, item, signal));
                }
                setShelfState('ready');
            });
        }).catch((error) => { if (!signal.aborted) { setShelfState('error'); setProblem(error.message || 'Could not load your shelf. Close downloads and try again.'); } });
        return () => { alive.current = false; controller.abort(); active.current?.abort(); };
    }, [identity, savedFile]);

    React.useEffect(() => {
        if (!files.length) return;
        filesHeading.current?.scrollIntoView({ block: 'start' });
        filesHeading.current?.focus({ preventScroll: true });
    }, [files]);

    async function run(label, callback, timeout = 120000) {
        if (active.current) return;
        const controller = new AbortController();
        active.current = controller;
        setProblem(''); setMessage(''); setBusy(label); setProgress(null);
        let expired = false;
        const arm = () => window.setTimeout(() => { expired = true; controller.abort(); }, timeout);
        let timer = arm();
        const heartbeat = () => { clearTimeout(timer); timer = arm(); };
        try {
            await checkAccount(identity, controller.signal);
            await callback(controller.signal, heartbeat);
        } catch (e) {
            if (alive.current) {
                if (expired) setProblem('The source stopped responding. Please try again later.');
                else if (controller.signal.aborted) setMessage('Cancelled.');
                else setProblem(e.name === 'QuotaExceededError' ? 'Your browser storage is full. Remove a saved file and retry.' : e.message || 'Please try again.');
            }
        } finally {
            clearTimeout(timer); active.current = null;
            if (alive.current) { setBusy(''); setProgress(null); }
        }
    }
    const inspect = (source) => run('Finding files…', async (signal) => {
        setFiles([]); const rows = await listFiles(source, signal, engine); signal.throwIfAborted(); setFiles(rows);
    });
    const inspectIndexed = async (blob, signal, item) => {
        if (!engine) throw new Error('The torrent engine is not ready. Close downloads and try again.');
        setFiles([]);
        const rows = await listFiles(blob, signal, engine);
        signal.throwIfAborted();
        // Keep each transfer object: Sahilo binds HTTPS webseeds to its identity.
        rows.forEach((file) => Object.assign(file, { kind: item.kind, sourceUrl: item.sourceUrl, sourceTitle: item.title }));
        setFiles(rows);
    };
    const saveAndOpen = async (file, blob, signal, collection) => {
        await checkAccount(identity, signal);
        const item = { ...file, kind: collection };
        await shelf.save(identity, item, blob, signal);
        const entries = await shelf.list(identity);
        signal.throwIfAborted(); setSaved(entries); setShelfState('ready'); setMessage('Saved to your shelf.');
        if (canRead(item)) {
            await checkAccount(identity, signal);
            signal.throwIfAborted();
            window.location.hash = recentHref({ mode: 'file', id: item.id, kind: shelfKind(item.name, item.kind) });
        }
    };
    const add = (file) => run('Downloading ' + file.name, async (signal, heartbeat) => {
        let viaWebseed = false;
        const blob = await receive(file, signal, (n) => { heartbeat(); setProgress(n / file.size); }, identity, (transport) => {
            viaWebseed = transport === 'webseed';
            heartbeat(); setProgress(null);
            setBusy(viaWebseed ? featureCopy.downloadingFromWebseed : featureCopy.tryingTorrentPeers);
        });
        await saveAndOpen(file, blob, signal, file.kind || kind);
        if (viaWebseed) setMessage(featureCopy.savedFromWebseed);
    });
    const savePublic = async (file, blob, signal, collection) => {
        await saveAndOpen(file, blob, signal, collection);
    };
    const connectEditions = (file) => run('Connecting catalog editions…', async (signal) => {
        if (!file.size || file.size > 128 * 1024) throw new Error('Choose a catalog edition settings file up to 128 KiB.');
        const editions = await importVerifiedEditions(await file.text(), identity, signal);
        signal.throwIfAborted();
        window.dispatchEvent(new Event('streamio:catalog-editions'));
        setMessage(`${editions.length} catalog editions connected on this device.`);
    });
    const imported = (file) => run('Adding file…', async (signal) => {
        if (!/\.(epub|pdf|cbr|cbz)$/i.test(file.name) || file.size < 1 || file.size > MAX_FILE) throw new Error('Choose a PDF, EPUB, CBZ or CBR up to 256 MiB.');
        const item = { id: 'local:' + crypto.randomUUID(), name: file.name, path: file.name, size: file.size, kind };
        await shelf.save(identity, item, file, signal);
        const entries = await shelf.list(identity); signal.throwIfAborted(); setSaved(entries); setShelfState('ready'); setMessage('Added to your shelf.');
    });
    const openSavedFile = (item, exportFile) => run(exportFile ? 'Preparing file…' : 'Opening reader…', async (signal) => {
        const reader = await savedReader(identity, item, signal);
        if (exportFile) saveCopy(item, reader.blob);
        else {
            setReading(reader);
            window.location.hash = recentHref({ mode: 'file', id: item.id, kind: shelfKind(item.name, item.kind) });
        }
    });
    const del = (item) => run('Removing file…', async (signal) => {
        await shelf.remove(identity, item.id);
        updateRecent(identity, { id: item.id, title: item.name }, 1, 1, true);
        const entries = await shelf.list(identity); signal.throwIfAborted(); setSaved(entries); setShelfState('ready'); setConfirmRemove(null);
    });
    const stopReading = React.useCallback(() => setReading(null), []);
    const accountChanged = React.useCallback(() => { setReading(null); setProblem('Sign in again to read this file.'); }, []);
    const externalMagnet = /^magnet:\?[^\s]*xt=urn(?::|%3A)btih(?::|%3A)([0-9a-f]{40}|[a-z2-7]{32})(?:&|$)/i.test(magnet.trim()) && magnet.length < 8192;
    return <dialog ref={dialog} className={`${styles.dialog} ${reading ? styles.readingDialog : ''}`} aria-labelledby="torrent-heading" onCancel={onExit}>
        <header className={styles.hero}>
            <div><h2 id="torrent-heading">{featureCopy.readingDownloads}</h2><p>{featureCopy.booksAndMangaSavedOnThis}</p></div>
            <button className={styles.close} type="button" aria-label="Close downloads" onClick={onExit}>×</button>
        </header>
        {reading ? <div className={styles.body}>{/\.pdf$/i.test(reading.item.name) ?
            <React.Suspense fallback={<p role="status">{featureCopy.openingPdf}</p>}><PdfReader book={reading.book} identity={identity} language="en"
                onClose={stopReading} onSessionExpired={accountChanged} onDownload={() => saveCopy(reading.item, reading.blob)} /></React.Suspense>
            : <ArchiveReader identity={identity} file={reading.item} blob={reading.blob} onClose={stopReading} />}</div> :
            savedFile && shelfState === 'loading' ? <div className={styles.body}><p role="status">{featureCopy.openingReader}</p></div> :
                <div className={styles.body}>
                    {busy && <div className={styles.status}><span role="status">{busy}{progress !== null && ' · ' + Math.floor(progress * 100) + '%'}</span>
                        {progress !== null && <progress max="1" value={progress} aria-label="Download progress" />}
                        <button type="button" onClick={() => active.current?.abort()}>{featureCopy.cancel}</button></div>}
                    {problem && <p className={styles.error} role="alert">{problem}</p>}
                    {message && <p role="status">{message}</p>}
                    {verified && <section>
                        <div className={styles.row}><h3>{featureCopy.findDownload}</h3><div className={styles.actions} role="group" aria-label="Download source">
                            <button type="button" className={sourceMode === 'index' ? styles.primary : undefined} aria-pressed={sourceMode === 'index'} disabled={!!busy} onClick={() => { setSourceMode('index'); setFiles([]); }}>{featureCopy.torrentIndex}</button>
                            <button type="button" className={sourceMode === 'archive' ? styles.primary : undefined} aria-pressed={sourceMode === 'archive'} disabled={!!busy} onClick={() => { setSourceMode('archive'); setFiles([]); }}>{featureCopy.publicArchive}</button>
                        </div></div>
                        {sourceMode === 'archive' ? <PublicReading initialQuery={query} initialKind={kind} identity={identity} busy={busy} run={run} onSave={savePublic} onDownloadTorrent={saveCopy} onProgress={setProgress} savedIds={saved.map((file) => file.id)} />
                            : <TorrentSources identity={identity} busy={busy} run={run} onInspect={inspectIndexed} initialQuery={query} initialKind={kind} />}
                        {engine === 'http://127.0.0.1:11470' && sourceMode === 'index' && <p className={styles.hint}>{featureCopy.deviceTorrentEngine}</p>}
                    </section>}
                    {engine !== null && <details className={styles.connectEditions}>
                        <summary>{featureCopy.addATorrent}</summary>
                        <form className={styles.form} onSubmit={(e) => { e.preventDefault(); if (engine && magnet.trim()) inspect(magnet.trim()); }}>
                            <label htmlFor="reading-magnet">{featureCopy.magnetLink}</label>
                            <div className={styles.inputRow}><input type="text" id="reading-magnet" autoComplete="off" spellCheck={false}
                                placeholder="magnet:?xt=urn:btih:…" value={magnet} onChange={(e) => setMagnet(e.target.value)} maxLength={8192} />
                            {engine ? <button className={styles.primary} type="submit" disabled={!!busy || !magnet.trim()}>{featureCopy.findFiles}</button> :
                                externalMagnet && <a className={styles.primary} href={magnet.trim()}>{featureCopy.openTorrentApp}</a>}</div>
                            {engine ? <div className={styles.choose}><span>{featureCopy.or}</span><button type="button" disabled={!!busy} onClick={() => fileInput.current.click()}>{featureCopy.chooseTorrentFile}</button>
                                <input ref={fileInput} type="file" accept=".torrent,application/x-bittorrent" hidden onChange={(e) => { const file = e.target.files[0]; e.target.value = ''; if (file) inspect(file); }} /></div> :
                                <p className={styles.hint}>{featureCopy.thisConnectionHasNoPeerTo}</p>}
                        </form>
                    </details>}
                    {!!files.length && <section><h3 ref={filesHeading} tabIndex={-1} className={styles.filesHeading}>{featureCopy.filesInThisTorrent}</h3><ul className={styles.files}>{files.map((file) => <li key={file.id}>
                        <div><strong dir="auto">{file.path}</strong><small>{suffix(file.name)} · {mb(file.size)}</small>
                            {file.sourceUrl && <small><a href={file.sourceUrl} target="_blank" rel="noopener noreferrer">{featureCopy.sourceRecord}</a></small>}</div>
                        {saved.some((s) => s.id === file.id) ? <span>{featureCopy.saved}</span> : <button type="button" disabled={!!busy || file.size > MAX_FILE} onClick={() => add(file)}>
                            {file.size > MAX_FILE ? 'Over 256 MiB' : 'Download'}</button>}</li>)}</ul></section>}
                    <section><div className={styles.row}><h3>{featureCopy.yourShelf}</h3><button type="button" disabled={!!busy} onClick={() => localInput.current.click()}>{featureCopy.addLocalFile}</button>
                        <input ref={localInput} type="file" accept=".epub,.pdf,.cbz,.cbr" hidden onChange={(e) => { const file = e.target.files[0]; e.target.value = ''; if (file) imported(file); }} /></div>
                    <details className={styles.connectEditions}><summary>{featureCopy.catalogSettings}</summary>
                        <p>{featureCopy.catalogExplanation}</p>
                        <button type="button" disabled={!!busy} onClick={() => editionsInput.current.click()}>{featureCopy.connectEditions}</button>
                        <input ref={editionsInput} type="file" accept=".json,application/json" hidden onChange={(e) => { const file = e.target.files[0]; e.target.value = ''; if (file) connectEditions(file); }} />
                    </details>
                    {shelfState === 'loading' ? <p role="status">{featureCopy.loadingShelf}</p> : shelfState === 'error' ? <p className={styles.hint}>{featureCopy.shelfUnavailable}</p> : !saved.length ? <p className={styles.empty}>{featureCopy.yourSavedBooksAndVolumesWill}</p> :
                        <ul className={`${styles.files} ${styles.shelfFiles}`}>{saved.map((file) => <li key={file.id}><ShelfCover identity={identity} file={file} /><div className={styles.shelfTitle}><strong dir="auto">{file.name}</strong><small>{suffix(file.name)} · {mb(file.size)}</small></div>
                            <div className={styles.actions}>{canRead(file) &&
                                <button className={styles.primary} type="button" disabled={!!busy} onClick={() => openSavedFile(file, false)}>{featureCopy.read}</button>}
                            <button type="button" disabled={!!busy} onClick={() => openSavedFile(file, true)}>{featureCopy.saveFile}</button>
                            {confirmRemove === file.id ? <><button type="button" onClick={() => del(file)}>{featureCopy.confirmRemoval}</button>
                                <button type="button" onClick={() => setConfirmRemove(null)}>{featureCopy.keep}</button></> :
                                <button type="button" disabled={!!busy} onClick={() => setConfirmRemove(file.id)}>{featureCopy.remove}</button>}</div></li>)}</ul>}
                    </section>
                </div>}
    </dialog>;
}
DownloadRoom.propTypes = { query: PropTypes.string.isRequired, kind: PropTypes.string.isRequired, savedFile: PropTypes.string, identity: PropTypes.string.isRequired, onExit: PropTypes.func.isRequired };
function ReadingTorrents({ identity, query = '', kind = 'books', label, initiallyOpen = false, savedFile, onClose }) {
    const [open, setOpen] = React.useState(initiallyOpen);
    const trigger = React.useRef(null);
    const close = () => { setOpen(false); onClose?.(); window.dispatchEvent(new Event('streamio:catalog-editions')); requestAnimationFrame(() => trigger.current?.focus()); };
    if (!identity) return null;
    return <div className={styles.entry}><button ref={trigger} className={styles.trigger} type="button" onClick={() => setOpen(true)}>{label || featureCopy.torrentDownloads}</button>
        {open && <DownloadRoom key={identity} identity={identity} onExit={close} query={query.trim().slice(0, 100)} kind={kind} savedFile={savedFile} />}</div>;
}
ReadingTorrents.propTypes = { identity: PropTypes.string, query: PropTypes.string, kind: PropTypes.oneOf(['books', 'manga']), label: PropTypes.string, initiallyOpen: PropTypes.bool, savedFile: PropTypes.string, onClose: PropTypes.func };
module.exports = ReadingTorrents;
module.exports.CatalogEditionDownload = require('./CatalogEditionDownload');
