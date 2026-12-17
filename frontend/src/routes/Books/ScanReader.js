// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const { updateRecent } = require('./booksRecent');
const React = require('react');
const PropTypes = require('prop-types');
const { ACO_NAME, ACO_ABOUT, ACO_ZOOMS, ACO_MANIFEST_TIMEOUT_MS, validAcoBook, parseAcoManifest, createAcoProgress } = require('./booksAco');
const { readBrowseJson } = require('./booksBrowse');
const copy = require('./booksAcoCopy');
const { startBooksSearchRequest } = require('./booksSearch');
const { peekWorkspaceAccess } = require('../../common/workspaceAccessRequest');
const styles = require('./Books.less');
const ReadingTools = require('./ReadingCompanion');

const ScanReader = ({ book, identity, onClose, onSessionExpired }) => {
    const [view, setView] = React.useState(null);
    const [status, setStatus] = React.useState('opening');
    const [retry, setRetry] = React.useState(0);
    const [pageNumber, setPageNumber] = React.useState('');
    const [zoom, setZoom] = React.useState(100);
    const [progressFailed, setProgressFailed] = React.useState(false);
    const [noteOffset, setNoteOffset] = React.useState(0);
    const sessionRef = React.useRef(null);
    const viewportRef = React.useRef(null);
    const imageRef = React.useRef(null);
    const backRef = React.useRef(null);
    const validBook = validAcoBook(book);

    React.useLayoutEffect(() => { backRef.current?.focus(); }, []);
    React.useLayoutEffect(() => {
        const session = { active: true, page: null, request: null, scrollTimer: null, pendingView: null };
        sessionRef.current = session;
        const stop = () => {
            session.active = false;
            session.request?.cancel();
            clearTimeout(session.scrollTimer);
            session.scrollTimer = null;
            session.pendingView = null;
        };
        const expire = () => {
            stop();
            setView(null);
            onSessionExpired();
        };
        const accountMatches = () => {
            const cached = peekWorkspaceAccess();
            let marker;
            try { marker = localStorage.getItem('streamio-account'); } catch { /* Storage is optional for reading. */ }
            return cached !== null && (!cached || cached.accountId === identity) && (!marker || marker === identity);
        };
        const flushPending = () => {
            if (session.scrollTimer === null) return;
            const page = session.page;
            const pendingView = session.pendingView;
            clearTimeout(session.scrollTimer);
            session.scrollTimer = null;
            session.pendingView = null;
            if (!session.active || sessionRef.current !== session || page?.status !== 'ready' ||
                page.view !== pendingView || !accountMatches()) return;
            try { session.store?.save(book.id, page.view.manifest.editionVersion, page.view.index, page.scrollTop, page.zoom); }
            catch { /* The account may have changed or storage may be unavailable. */ }
        };
        const hidden = () => { if (document.visibilityState === 'hidden') flushPending(); };
        session.owns = () => {
            if (!session.active || sessionRef.current !== session) return false;
            if (accountMatches()) return true;
            expire();
            return false;
        };
        const accountChanged = (event) => {
            if (!session.active || (event.key !== null && event.key !== 'streamio-account')) return;
            try { if (localStorage.getItem('streamio-account') === identity) return; } catch { /* Invalidate on unreadable account changes. */ }
            expire();
        };
        window.addEventListener('storage', accountChanged);
        window.addEventListener('pagehide', flushPending);
        document.addEventListener('visibilitychange', hidden);
        setView(null);
        setProgressFailed(false);
        setStatus('opening');
        if (validBook && session.owns()) {
            const request = startBooksSearchRequest(book.readUrl, {
                readJson: readBrowseJson, timeoutMs: ACO_MANIFEST_TIMEOUT_MS, onSessionExpired: () => { if (session.owns()) expire(); },
                onTimeout: () => { if (session.owns()) setStatus('manifest-failed'); },
            });
            session.request = request;
            request.promise.then((data) => {
                if (!data || !session.owns() || request.signal.aborted) return;
                const manifest = parseAcoManifest(data, book);
                if (!manifest) throw new Error('invalid_scan_manifest');
                let saved = null;
                try {
                    session.store = createAcoProgress({
                        storage: localStorage, owner: identity,
                        currentOwner: () => session.active && sessionRef.current === session && accountMatches() ? identity : null,
                    });
                    saved = session.store.load(book.id, manifest.editionVersion);
                } catch { setProgressFailed(true); }
                const position = saved && saved.index < manifest.pageCount ? saved : null;
                const nextView = { manifest, index: position?.index ?? 0 };
                const page = { view: nextView, scrollTop: position?.scrollTop ?? 0, zoom: position?.zoom ?? 100, status: 'loading' };
                session.page = page;
                setPageNumber(String(nextView.index + 1));
                setZoom(page.zoom);
                setView(nextView);
                setStatus('loading');
            }).catch(() => { if (!request.signal.aborted && session.owns()) setStatus('manifest-failed'); });
        } else if (!validBook) {
            setStatus('manifest-failed');
        }
        return () => {
            flushPending();
            stop();
            window.removeEventListener('storage', accountChanged);
            window.removeEventListener('pagehide', flushPending);
            document.removeEventListener('visibilitychange', hidden);
        };
    }, [book, identity, onSessionExpired, retry, validBook]);

    React.useEffect(() => {
        if (!view) return undefined;
        const session = sessionRef.current;
        const page = session?.page;
        const timer = setTimeout(() => {
            if (!page || page.view !== view || session.page !== page || page.status !== 'loading' || !session.owns()) return;
            page.status = 'failed';
            setStatus('image-failed');
        }, 12000);
        return () => clearTimeout(timer);
    }, [view]);

    const save = (session, currentView) => {
        const page = session?.page;
        if (page?.view !== currentView || page?.status !== 'ready' || !session.owns()) return;
        clearTimeout(session.scrollTimer);
        session.scrollTimer = null;
        session.pendingView = null;
        const scrollTop = viewportRef.current?.scrollTop;
        if (!Number.isFinite(scrollTop)) return;
        page.scrollTop = Math.max(0, scrollTop);
        setNoteOffset(page.scrollTop);
        try { session.store?.save(book.id, page.view.manifest.editionVersion, page.view.index, page.scrollTop, page.zoom); }
        catch { setProgressFailed(true); }
    };
    const changePage = (index) => {
        const session = sessionRef.current;
        const current = session?.page;
        if (!view || current?.view !== view || !session.owns() || !Number.isInteger(index) ||
            index < 0 || index >= view.manifest.pageCount || (index === view.index && current.status !== 'failed')) return;
        save(session, view);
        if (viewportRef.current) viewportRef.current.scrollTop = 0;
        const nextView = { manifest: view.manifest, index };
        session.page = { view: nextView, scrollTop: index === view.index ? current.scrollTop : 0, zoom, status: 'loading' };
        setPageNumber(String(index + 1));
        setView(nextView);
        setStatus('loading');
    };
    const onImage = (event, loaded) => {
        const session = sessionRef.current;
        const page = session?.page;
        if (!event.currentTarget || event.currentTarget !== imageRef.current || page?.view !== view || page?.status !== 'loading' || !session.owns()) return;
        const ready = loaded && event.currentTarget.naturalWidth > 0 && event.currentTarget.naturalHeight > 0;
        page.status = ready ? 'ready' : 'failed';
        if (ready && viewportRef.current) {
            viewportRef.current.scrollTop = page.scrollTop;
            save(session, view);
            updateRecent(identity, book, view.index + 1, view.manifest.pageCount);
        }
        setStatus(ready ? 'ready' : 'image-failed');
    };
    const onScroll = () => {
        const session = sessionRef.current;
        const scrollTop = viewportRef.current?.scrollTop;
        const page = session?.page;
        if (page?.view !== view || page?.status !== 'ready' || !session.owns() || !Number.isFinite(scrollTop)) return;
        page.scrollTop = Math.max(0, scrollTop);
        setNoteOffset(page.scrollTop);
        session.pendingView = view;
        clearTimeout(session.scrollTimer);
        session.scrollTimer = setTimeout(() => save(session, view), 250);
    };
    const onZoom = (event) => {
        const session = sessionRef.current;
        const value = Number(event.target.value);
        const page = session?.page;
        if (!view || page?.view !== view || !session.owns() || !ACO_ZOOMS.includes(value)) return;
        page.zoom = value;
        setZoom(value);
        onScroll();
    };
    const close = () => {
        if (!sessionRef.current?.owns()) return;
        save(sessionRef.current, view);
        onClose();
    };

    const page = view?.manifest.pages[view.index];
    const total = view?.manifest.pageCount;
    const index = view?.index;
    const imageLabel = view ? copy.pageLabel(index + 1, total) : '';
    return <section className={styles['scan-reader']} aria-label={copy.reader}>
        <header className={styles['reader-header']}>
            <button ref={backRef} type={'button'} onClick={close}>{copy.back}</button>
            <h2 dir={'auto'}>{book.title}</h2>
            {book.volumeLabel && <p dir={'auto'}>{book.volumeLabel}</p>}
            {book.authors && <p dir={'auto'}>{book.authors}</p>}
        </header>
        {status === 'opening' && <p role={'status'}>{copy.opening}</p>}
        {status === 'manifest-failed' && <div role={'alert'}>
            <p>{copy.openFailed}</p>
            <button type={'button'} onClick={() => setRetry((value) => value + 1)}>{copy.retryScan}</button>
        </div>}
        {view && <>
            <ReadingTools key={`${identity}:${view.manifest.editionVersion}`} owner={identity} resource={`scan:${book.id}:${view.manifest.editionVersion}`}
                title={book.title} section={index + 1} total={total} offset={noteOffset}
                currentOwner={() => sessionRef.current?.owns() ? identity : null}
                onJump={(number, offset) => {
                    if (!sessionRef.current?.owns()) return;
                    if (number - 1 === index) { if (viewportRef.current) viewportRef.current.scrollTop = offset; }
                    else { changePage(number - 1); if (sessionRef.current?.page) sessionRef.current.page.scrollTop = offset; }
                }} />
            <nav className={styles['toolbar']} aria-label={copy.pageNavigation} dir={'ltr'}>
                <button type={'button'} disabled={index === 0} onClick={() => changePage(index - 1)}>{copy.previous}</button>
                <button type={'button'} disabled={index + 1 === total} onClick={() => changePage(index + 1)}>{copy.next}</button>
                <form className={styles['scan-jump']} onSubmit={(event) => { event.preventDefault(); changePage(Number(pageNumber) - 1); }}>
                    <label>{copy.page}<input type={'number'} inputMode={'numeric'} min={1} max={total} required value={pageNumber} onChange={(event) => setPageNumber(event.target.value)} /></label>
                    <button type={'submit'}>{copy.go}</button>
                </form>
                <label>{copy.zoom}<select value={zoom} onChange={onZoom}>
                    {ACO_ZOOMS.map((value) => <option key={value} value={value}>{value === 100 ? copy.fit : `${value}%`}</option>)}
                </select></label>
            </nav>
            <p className={styles['reader-note']} role={'status'}>{status === 'loading' ? copy.pageLoading(index + 1, total) : copy.pagePosition(index + 1, total)}
                {status === 'ready' && page.label && <span dir={'auto'}>{` · ${page.label}`}</span>}
            </p>
            {status === 'image-failed' ? <div role={'alert'}>
                <p>{copy.pageFailed}</p>
                <button type={'button'} onClick={() => changePage(index)}>{copy.retryPage}</button>
            </div> : <div ref={viewportRef} className={styles['scan-page']} dir={view.manifest.direction} tabIndex={0}
                aria-label={imageLabel} aria-busy={status === 'loading'} onScroll={onScroll} onBlur={() => save(sessionRef.current, view)}>
                <img key={`${view.manifest.editionVersion}:${index}`} ref={imageRef} src={page.url} alt={imageLabel}
                    width={page.width || undefined} height={page.height || undefined} style={{ width: `${zoom}%` }} referrerPolicy={'no-referrer'}
                    onLoad={(event) => onImage(event, true)} onError={(event) => onImage(event, false)} />
            </div>}
        </>}
        {progressFailed && <p className={styles['reader-note']} role={'status'}>{copy.progressFailed}</p>}
        {validBook && <details className={styles['catalogue-provenance']}>
            <summary>{copy.details}</summary>
            <p>{view?.manifest.rightsNote || book.rightsNote}</p>
            <div className={styles['attribution']}>
                <a href={book.sourceUrl} target={'_blank'} rel={'noopener noreferrer'}>{copy.openAt(ACO_NAME)}</a>
                <a href={ACO_ABOUT} target={'_blank'} rel={'noopener noreferrer'}>{copy.rights}</a>
            </div>
        </details>}
    </section>;
};

ScanReader.propTypes = { book: PropTypes.object.isRequired, identity: PropTypes.string.isRequired, onClose: PropTypes.func.isRequired, onSessionExpired: PropTypes.func.isRequired };
module.exports = ScanReader;
