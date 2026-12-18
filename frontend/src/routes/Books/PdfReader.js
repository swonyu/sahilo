const { updateRecent } = require('./booksRecent');
const React = require('react');
const PropTypes = require('prop-types');
const { booksCopy } = require('./booksCopy');
const { MAX_PDF_BYTES, bookPdfByteLimit, MAX_PAGES, canvasScale } = require('./booksPolicy');
const { localDocumentId, curatedDocumentId, createProgressStore } = require('./booksProgress');
const { peekWorkspaceAccess, getWorkspaceAccess } = require('../../common/workspaceAccessRequest');
const { preparePdf } = require('./booksAvailability');
const { createPdfLoadingTask } = require('./booksPdfTask');
const { PDFJS_ROOT } = require('./booksPdfRuntime');
const styles = require('./Books.less');
const ReadingTools = require('./ReadingCompanion');
const { passageParts } = require('./readingToolsModel');

const PdfReader = ({ book, identity, deviceOnly = false, language, onClose, onSessionExpired, onDownload, downloadDisabled, initialPassage = '' }) => {
    const copy = booksCopy(language);
    const pdfSource = book.pdfSource || book.pdfArchive || book.pdfDeliverySource;
    const [document, setDocument] = React.useState(null);
    const [page, setPage] = React.useState(1);
    const [zoom, setZoom] = React.useState(1);
    const [status, setStatus] = React.useState('loading');
    const [pageText, setPageText] = React.useState('');
    const [passage, setPassage] = React.useState(null);
    const [retry, setRetry] = React.useState(0);
    const [progress, setProgress] = React.useState({ status: 'loading' });
    const [renderRevision, setRenderRevision] = React.useState(0);
    const [retryAt, setRetryAt] = React.useState(0);
    const [busySeconds, setBusySeconds] = React.useState(0);
    const [jumpValue, setJumpValue] = React.useState('1');
    const [jumpError, setJumpError] = React.useState('');
    const jumpInputRef = React.useRef(null);
    const jumpErrorId = `pdf-page-jump-${String(book.id || 'device').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 120)}`;
    React.useEffect(() => { setJumpValue(String(page)); setJumpError(''); }, [page, document]);
    React.useEffect(() => {
        if (!retryAt) return undefined;
        const timer = setTimeout(() => setRetryAt(0), Math.max(0, retryAt - Date.now()));
        return () => clearTimeout(timer);
    }, [retryAt]);
    const sessionRef = React.useRef(null);
    // Invalidate at render time too: old promises must not outlive an owner/book change
    // while React is waiting to run effect cleanup.
    if (sessionRef.current && (sessionRef.current.book !== book || sessionRef.current.owner !== identity || sessionRef.current.deviceOnly !== deviceOnly)) sessionRef.current.active = false;
    const canvasRef = React.useRef(null);
    const backRef = React.useRef(null);
    React.useEffect(() => { backRef.current?.focus(); }, []);
    const clearForSessionChange = React.useCallback(() => {
        if (sessionRef.current) { sessionRef.current.active = false; sessionRef.current.close?.(); }
        setDocument(null); setPageText(''); setStatus('failed'); setProgress({ status: 'unavailable' });
        if (canvasRef.current) { canvasRef.current.width = 0; canvasRef.current.height = 0; }
        onSessionExpired();
    }, [onSessionExpired]);
    const checkSessionAfterReaderFailure = React.useCallback((error) => {
        if (error?.status === 401 || error?.status === 403 || /\b(?:401|403)\b/.test(String(error?.message || ''))) {
            clearForSessionChange();
            return true;
        }
        return false;
    }, [clearForSessionChange]);
    const saveProgress = React.useCallback(async (session, number, completed = false) => {
        if (!session?.active || session !== sessionRef.current || !session.tracking || !session.id) return;
        const revision = session.saveRevision = (session.saveRevision || 0) + 1;
        session.completed = completed;
        session.lastSavedPage = null;
        const current = () => session.active && session === sessionRef.current && session.tracking &&
            session.saveRevision === revision && session.stillOwned();
        try {
            // Focus/visibility refreshes briefly clear the shared verified owner.
            if (!peekWorkspaceAccess()) await getWorkspaceAccess();
            if (!current()) return;
            session.store.save(session.id, number, session.document.numPages, completed);
            updateRecent(identity, book, number, session.document.numPages, completed);
            session.lastSavedPage = number;
            setProgress({ status: completed ? 'finished' : 'saved', page: number });
        } catch { if (current()) setProgress({ status: 'unavailable' }); }
    }, [identity, book]);
    React.useEffect(() => {
        let disposed = false, loadingTask;
        const prepareController = new AbortController();
        const session = { book, owner: identity, deviceOnly, active: true, generation: 0, tracking: !deviceOnly, completed: false };
        session.close = () => { if (loadingTask) void loadingTask.destroy().catch(() => { /* The document is already closing. */ }); };
        sessionRef.current = session;
        const timeout = setTimeout(() => {
            if (disposed) return;
            setStatus('failed'); disposed = true; session.active = false;
            prepareController.abort();
            if (loadingTask) void loadingTask.destroy().catch(() => { /* Timed-out document is already closing. */ });
        }, book.file ? 30000 : 120000);
        session.stillOwned = () => {
            const cachedOwner = peekWorkspaceAccess()?.accountId;
            if (deviceOnly) {
                if (cachedOwner) { clearForSessionChange(); return false; }
                return true;
            }
            let marker;
            try { marker = localStorage.getItem('streamio-account'); } catch { /* Storage failure must not prevent reading. */ }
            if ((cachedOwner && cachedOwner !== identity) || (marker && marker !== identity)) {
                clearForSessionChange(); return false;
            }
            return true;
        };
        const current = () => !disposed && session.active && session === sessionRef.current && session.stillOwned();
        const accountChanged = (event) => {
            if (event.key !== null && event.key !== 'streamio-account') return;
            if (deviceOnly) { clearForSessionChange(); return; }
            try { if (localStorage.getItem('streamio-account') !== identity) clearForSessionChange(); }
            catch { session.tracking = false; setProgress({ status: 'unavailable' }); }
        };
        window.addEventListener('storage', accountChanged);
        setDocument(null); setStatus('loading'); setPage(1); setPageText(''); setProgress({ status: 'loading' });
        setBusySeconds(0); setRetryAt(0);
        const open = async () => {
            // Device mode accepts a fresh File only. It must never prepare a
            // remote document or restore data belonging to an unverified user.
            if (deviceOnly && (!book.file || identity)) throw new Error('device_file_required');
            const pdfjs = await import(/* webpackIgnore: true */ `${PDFJS_ROOT}pdf.mjs`);
            if (!current()) return;
            if (!book.file) {
                await preparePdf(book, { signal: prepareController.signal });
                if (!current()) return;
            }
            let input;
            if (book.file) {
                if (book.file.size < 1 || book.file.size > MAX_PDF_BYTES) throw new Error('file_limit');
                const data = new Uint8Array(await book.file.arrayBuffer());
                if (!current()) return;
                if (data.byteLength < 1 || data.byteLength > MAX_PDF_BYTES) throw new Error('file_limit');
                if (!deviceOnly) {
                    try { session.id = await localDocumentId(data); } catch { /* Reading still works without progress. */ }
                }
                input = { data };
            } else input = { url: `/books/api/pdf/${encodeURIComponent(book.id)}`, withCredentials: true, disableAutoFetch: true, disableStream: true, rangeChunkSize: 262144 };
            if (!current()) return;
            loadingTask = createPdfLoadingTask(pdfjs, { ...input, isEvalSupported: false, enableXfa: false,
                maxImageSize: 16000000, stopAtErrors: true, cMapUrl: `${PDFJS_ROOT}cmaps/`, cMapPacked: true,
                standardFontDataUrl: `${PDFJS_ROOT}standard_fonts/`, wasmUrl: `${PDFJS_ROOT}wasm/`,
            }, { WorkerType: window.Worker, onWorkerError: () => {
                if (!current()) return;
                setStatus('failed'); setDocument(null); setPageText('');
                session.active = false;
                if (canvasRef.current) { canvasRef.current.width = 0; canvasRef.current.height = 0; }
            } });
            loadingTask.onProgress = (progress) => {
                const maximum = bookPdfByteLimit(book);
                if (progress.total > maximum || progress.loaded > maximum) {
                    if (current()) setStatus('failed');
                    session.active = false;
                    void loadingTask.destroy().catch(() => { /* The rejected document is closing. */ });
                }
            };
            const loaded = await loadingTask.promise;
            if (!current()) { await loaded.destroy(); return; }
            if (!Number.isInteger(loaded.numPages) || loaded.numPages < 1 || loaded.numPages > MAX_PAGES) throw new Error('page_limit');
            session.document = loaded;
            if (deviceOnly) { setProgress({ status: 'device' }); setDocument(loaded); return; }
            try {
                if (!book.file) session.id = await curatedDocumentId(book, loaded);
                if (!peekWorkspaceAccess()) await getWorkspaceAccess();
                if (!current()) return;
                session.store = createProgressStore({ storage: localStorage, owner: identity, currentOwner: () => {
                    const cachedOwner = peekWorkspaceAccess()?.accountId;
                    const marker = localStorage.getItem('streamio-account');
                    return cachedOwner === identity && (marker === null || marker === identity) ? identity : null;
                } });
                const saved = session.store.load(session.id, loaded.numPages);
                if (saved) {
                    setPage(saved.page); session.completed = saved.completed; session.restoredPage = saved.page;
                    setProgress({ status: saved.completed ? 'finished' : 'restored', page: saved.page });
                } else setProgress({ status: 'idle' });
            } catch { if (current()) { session.tracking = false; setProgress({ status: 'unavailable' }); } }
            if (current()) setDocument(loaded);
        };
        open().catch((error) => {
            if (current() && !checkSessionAfterReaderFailure(error)) {
                if (error.retryAfterSeconds) { setBusySeconds(error.retryAfterSeconds); setRetryAt(Date.now() + error.retryAfterSeconds * 1000); }
                setStatus('failed');
            }
            session.close();
        }).finally(() => clearTimeout(timeout));
        return () => {
            clearTimeout(timeout); disposed = true; session.active = false;
            prepareController.abort();
            window.removeEventListener('storage', accountChanged);
            if (loadingTask) void loadingTask.destroy().catch(() => { /* Document destruction may already be in progress. */ });
        };
    }, [book, identity, deviceOnly, retry, checkSessionAfterReaderFailure, clearForSessionChange]);
    React.useEffect(() => {
        const session = sessionRef.current;
        if (!document || !session?.active || session.document !== document) return undefined;
        let disposed = false, renderTask, pdfPage;
        const generation = ++session.generation;
        const current = () => !disposed && session.active && session === sessionRef.current && generation === session.generation && session.stillOwned();
        let timeout, remaining = 20000, startedAt = null;
        const stopRenderTimeout = () => {
            clearTimeout(timeout);
            window.document.removeEventListener('visibilitychange', startRenderTimeout);
        };
        const startRenderTimeout = () => {
            clearTimeout(timeout);
            if (startedAt !== null) remaining = Math.max(0, remaining - (performance.now() - startedAt));
            startedAt = null;
            // PDF.js uses animation frames, which Safari pauses in hidden windows.
            if (window.document.visibilityState === 'hidden') return;
            startedAt = performance.now();
            timeout = setTimeout(() => {
                stopRenderTimeout();
                if (!current()) return;
                setStatus('failed'); disposed = true; renderTask?.cancel();
                session.close();
            }, remaining);
        };
        window.document.addEventListener('visibilitychange', startRenderTimeout);
        startRenderTimeout();
        setStatus('loading'); setPageText(''); session.renderedPage = null;
        const render = async () => {
            pdfPage = await document.getPage(page);
            if (!current()) { pdfPage.cleanup(); return; }
            const base = pdfPage.getViewport({ scale: 1 });
            const canvas = canvasRef.current;
            if (!canvas) return;
            const scale = canvasScale(base.width, base.height, 1.5 * zoom);
            const viewport = pdfPage.getViewport({ scale });
            canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
            renderTask = pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport });
            await renderTask.promise;
            if (!current()) return;
            session.renderedPage = page;
            setStatus('ready');
            // A restored or zoomed page is not a new reading action. In particular,
            // zoom must not remove Finished or recreate a just-cleared bookmark.
            if (session.restoredPage === page) {
                session.lastSavedPage = page;
                if (session.tracking && session.stillOwned()) updateRecent(session.owner, session.book, page, document.numPages, session.completed);
            }
            else if (session.lastSavedPage !== page) void saveProgress(session, page, session.completed);
        };
        render().then(() => {
            stopRenderTimeout();
            if (!current() || session.renderedPage !== page) return;
            // Text extraction is optional. An image or corrupt text layer must not hide a rendered page.
            return pdfPage.getTextContent().then((content) => {
                if (!current()) return;
                let text = '';
                for (const item of content.items) {
                    if (typeof item.str !== 'string') continue;
                    text += item.str.slice(0, 100000 - text.length) + (item.hasEOL ? '\n' : ' ');
                    if (text.length >= 100000) break;
                }
                setPageText(text.slice(0, 100000));
            }).catch((error) => { if (current()) checkSessionAfterReaderFailure(error); });
        }).catch((error) => {
            stopRenderTimeout();
            if (current() && error.name !== 'RenderingCancelledException' && !checkSessionAfterReaderFailure(error)) setStatus('failed');
        });
        return () => {
            stopRenderTimeout(); disposed = true;
            renderTask?.cancel();
            if (pdfPage) void (renderTask?.promise || Promise.resolve()).catch(() => { /* Cancellation is expected before page cleanup. */ }).then(() => pdfPage.cleanup());
        };
        // Saving reads only this effect's session; callback identity must not restart rendering.
    }, [document, page, zoom, renderRevision, checkSessionAfterReaderFailure, saveProgress]);
    const navigatePage = (next) => {
        const session = sessionRef.current;
        if (!document || !session?.active || session.document !== document || !session.stillOwned()) return;
        session.generation++; session.completed = false; session.restoredPage = null; session.renderedPage = null;
        setStatus('loading'); setPageText(''); setProgress({ status: session.tracking ? 'idle' : 'cleared' }); setRenderRevision((value) => value + 1);
        setPage(next);
    };
    const movePage = (delta) => navigatePage((value) => Math.min(document.numPages, Math.max(1, value + delta)));
    const invalidJump = (event) => {
        event.preventDefault();
        const session = sessionRef.current;
        if (!document || !session?.active || session.document !== document || !session.stillOwned()) return;
        setJumpError(copy.pageJumpInvalid(document.numPages)); jumpInputRef.current?.focus();
    };
    const jumpToPage = (event) => {
        event.preventDefault();
        const session = sessionRef.current;
        if (!document || !session?.active || session.document !== document || !session.stillOwned()) return;
        const target = Number(jumpValue);
        if (!/^\d{1,6}$/.test(jumpValue) || !Number.isSafeInteger(target) || target < 1 || target > document.numPages) {
            invalidJump(event); return;
        }
        setJumpValue(String(target)); setJumpError('');
        if (target !== page || session.renderedPage !== target) navigatePage(target);
    };
    const startOver = () => {
        const session = sessionRef.current;
        if (!session?.active) return;
        session.saveRevision = (session.saveRevision || 0) + 1;
        session.generation++; session.tracking = !deviceOnly; session.completed = false;
        session.restoredPage = null; session.lastSavedPage = null; session.renderedPage = null;
        setStatus('loading'); setPageText(''); setPage(1); setRenderRevision((value) => value + 1);
    };
    const clearProgress = () => {
        const session = sessionRef.current;
        if (!session?.active || !session.id) return;
        session.saveRevision = (session.saveRevision || 0) + 1;
        session.tracking = false; session.completed = false;
        try { session.store.clear(session.id); updateRecent(identity, book, 1, 1, true); setProgress({ status: 'cleared' }); }
        catch { setProgress({ status: 'unavailable' }); }
    };
    const markedText = passage?.page === page ? passageParts(pageText, passage.anchor) : null;
    const close = () => { if (sessionRef.current) sessionRef.current.active = false; onClose(); };
    return <section className={styles['pdf-reader']} aria-label={book.title}>
        <div className={styles['reader-header']}>
            <button ref={backRef} type={'button'} onClick={close}>{copy.back}</button>
            <h2 dir={'auto'}>{book.title}</h2>
        </div>
        {document && <nav className={`${styles['toolbar']} ${styles['pdf-toolbar']}`} aria-label={'PDF page navigation'}>
            <button type={'button'} onClick={() => movePage(-1)} disabled={page <= 1}>{copy.previous}</button>
            <span aria-live={'polite'}>{copy.page(page, document.numPages)}</span>
            <button type={'button'} onClick={() => movePage(1)} disabled={page >= document.numPages}>{copy.next}</button>
            <div className={styles['pdf-tools']}>
                <form className={styles['pdf-page-jump']} aria-label={copy.pageJumpLabel} onSubmit={jumpToPage}>
                    <label><span>{copy.pageJumpLabel}</span><input ref={jumpInputRef} type={'number'} inputMode={'numeric'} min={1} max={document.numPages} step={1} required
                        value={jumpValue} aria-invalid={Boolean(jumpError)} aria-describedby={jumpError ? jumpErrorId : undefined}
                        onInvalid={invalidJump} onChange={(event) => { setJumpValue(event.target.value); setJumpError(''); }} /></label>
                    <button type={'submit'}>{copy.pageJumpAction}</button>
                    {jumpError && <span id={jumpErrorId} className={styles['pdf-jump-error']} role={'alert'}>{jumpError}</span>}
                </form>
                <label><span>{copy.zoom}</span><select value={zoom} onChange={(event) => setZoom(Number(event.target.value))}>
                    <option value={1}>100%</option><option value={1.5}>150%</option><option value={2}>200%</option>
                </select></label>
            </div>
        </nav>}
        {status === 'loading' && <p role={'status'}>{!book.file && !document ? copy.readerPreparing : copy.readerLoading}</p>}
        {status === 'failed' && <div role={'alert'}><p>{busySeconds ? copy.readerBusy(busySeconds) : copy.readerFailed}</p><button type={'button'} disabled={retryAt > 0} onClick={() => setRetry((value) => value + 1)}>{copy.retry}</button></div>}
        <div className={styles['canvas-wrap']} tabIndex={0} role={'region'} aria-label={book.title} aria-busy={status === 'loading'}>
            <canvas dir={'ltr'} ref={canvasRef} style={{ width: `${zoom * 100}%`, visibility: status === 'ready' ? 'visible' : 'hidden' }} aria-label={document ? copy.page(page, document.numPages) : book.title} role={'img'} />
        </div>
        {document && !deviceOnly && sessionRef.current?.id && <ReadingTools key={`${identity}:${sessionRef.current.id}`}
            owner={identity} resource={`pdf:${sessionRef.current.id}`} title={book.title} bookId={book.file ? undefined : book.id} initialPassage={initialPassage}
            section={page} total={document.numPages} text={pageText} currentOwner={() => sessionRef.current?.active && sessionRef.current?.stillOwned() ? identity : null}
            onJump={(number, offset, anchor) => { setPassage(anchor ? { page: number, anchor } : null); if (number >= 1 && number <= document.numPages && sessionRef.current?.active && sessionRef.current?.stillOwned()) navigatePage(number); }}
            readSection={async (number) => {
                const session = sessionRef.current;
                if (!session?.active || !session.stillOwned()) throw new Error('Your reading session changed.');
                const target = await document.getPage(number);
                const content = await target.getTextContent();
                if (!session.active || session !== sessionRef.current || !session.stillOwned()) throw new Error('Your reading session changed.');
                return content.items.filter((item) => typeof item.str === 'string').map((item) => item.str).join(' ').slice(0, 100000);
            }} />}
        {document && deviceOnly && <p className={styles['reader-note']}>{copy.deviceProgress}</p>}
        {document && !deviceOnly && <p className={styles['pdf-progress-status']} role={'status'} aria-live={'polite'}>
            {progress.status === 'restored' ? copy.progressRestored(progress.page)
                : progress.status === 'finished' && progress.page === page ? copy.progressFinished : progress.status === 'saved' && progress.page === page ? copy.progressSaved
                    : progress.status === 'cleared' ? copy.progressCleared : progress.status === 'unavailable' ? copy.progressUnavailable : null}
        </p>}
        <details className={styles['pdf-details']}>
            <summary>{copy.readerDetails}</summary>
            {!deviceOnly && !book.file && <div className={styles['attribution']}><a href={book.sourceUrl} target={'_blank'} rel={'noopener noreferrer'}>{copy.source}</a>
                {pdfSource && <a href={pdfSource.url} target={'_blank'} rel={'noopener noreferrer'}>{`PDF: ${pdfSource.name}`}</a>}
                <a href={book.license.url} target={'_blank'} rel={'noopener noreferrer'}>{book.license.label}</a>
                <button type={'button'} disabled={downloadDisabled} onClick={(event) => void onDownload(event, book)}>{copy.download}</button></div>}
            {!deviceOnly && !book.file && book.rightsNote && <p className={styles['reader-note']}>{book.rightsNote}</p>}
            {document && !deviceOnly && <div className={styles['progress']}>
                <p className={styles['reader-note']}>{copy.progressScope}</p>
                <div className={styles['actions']}>
                    <button type={'button'} onClick={startOver}>{copy.startOver}</button>
                    <button type={'button'} disabled={status !== 'ready' || (progress.status === 'finished' && progress.page === page) || !sessionRef.current?.tracking}
                        onClick={() => { const session = sessionRef.current; if (session?.renderedPage === page) saveProgress(session, page, true); }}>{copy.markFinished}</button>
                    <button type={'button'} disabled={!sessionRef.current?.id || progress.status === 'cleared'} onClick={clearProgress}>{copy.clearProgress}</button>
                </div>
            </div>}
            <p className={styles['reader-note']}>{copy.readerNotice}</p>
        </details>
        {pageText && <details className={styles['page-text']} open={markedText ? true : undefined}><summary>{copy.pageText}</summary><p dir={'auto'}>{markedText ? <>{markedText[0]}<mark>{markedText[1]}</mark>{markedText[2]}</> : pageText}</p></details>}
    </section>;
};
PdfReader.propTypes = { book: PropTypes.object.isRequired, identity: PropTypes.string, deviceOnly: PropTypes.bool, language: PropTypes.string, onClose: PropTypes.func.isRequired, onSessionExpired: PropTypes.func.isRequired, onDownload: PropTypes.func, downloadDisabled: PropTypes.bool, initialPassage: PropTypes.string };
module.exports = PdfReader;
