const React = require('react');
const ReadingTorrents = require('../ReadingTorrents/ReadingTorrents');
const ClassicDownload = require('./ClassicDownload');
const { CatalogEditionDownload } = ReadingTorrents;
const PropTypes = require('prop-types');
const { useTranslation } = require('react-i18next');
const { MainNavBars } = require('stremio/components');
const { booksCopy } = require('./booksCopy');
const PublisherPreview = require('./PublisherPreview');
const BookCover = require('./BookCover');
const { bookCover } = require('./booksCovers');
const adaptations = require('../StoryCompanion/adaptations.json');
const { readPassage } = require('./readingToolsModel');
const { validShelves } = require('./booksClassics');
const { validLocalPdf, bookPdfByteLimit, validOpenLibraryTrending, validRemoteBookResults } = require('./booksPolicy');
const { fetchPdfBlob } = require('./booksDownload');
const { createTimeoutAbort } = require('./booksAsync');
const { booksSearchKey, isBooksSearchCurrent, startBooksSearchRequest } = require('./booksSearch');
const { browseKey, startBrowseRequest, readBrowseJson, validBrowseBook, catalogueId, bookEditionHref, canReadEdition, isLastWish } = require('./booksBrowse');
const { ACO_NAME, ACO_ABOUT, validAcoSnapshot } = require('./booksAco');
const acoCopy = require('./booksAcoCopy');
const useWorkspaceAccess = require('../../common/useWorkspaceAccess').default;
const { getWorkspaceAccess, clearWorkspaceAccess } = require('../../common/workspaceAccessRequest');
const styles = require('./Books.less');
const { validShelfId } = require('./booksRecent');
const readingCopy = require('../../translations/readingDiscovery.en.json').readingCatalogue;
const PdfReader = React.lazy(() => import('./PdfReader'));
const ClassicReader = React.lazy(() => import('./ClassicReader'));
const ScanReader = React.lazy(() => import('./ScanReader'));
const ArabicBooksShelf = require('./ArabicBooksShelf');
const ClassicShelves = require('./ClassicShelves');
const classicsCopy = require('./booksClassicsCopy');
const { PrepareDevicePdf, DevicePdf } = require('./DevicePdf');

const JARIR_LINKS = [
    [acoCopy.shelf, 'https://www.jarir.com/arabic-books-21059.html'],
    [acoCopy.englishBooks, 'https://www.jarir.com/sa-en/english-books.html'],
    [acoCopy.audioEbooks, 'https://www.jarir.com/sa-en/audio-ebooks.html'],
    [acoCopy.shoppingGuide, 'https://www.jarir.com/shopping-guide/'],
];

const DEFAULT_WEIGHTS = { availability: 0.34, title: 0.28, author: 0.16, language: 0.09, source: 0.08, format: 0.05 };
const validWeights = (value) => value && Object.keys(DEFAULT_WEIGHTS).every((key) => Number.isFinite(value[key]) && value[key] >= 0 && value[key] <= 1) && Math.abs(Object.keys(DEFAULT_WEIGHTS).reduce((sum, key) => sum + value[key], 0) - 1) < 0.001;

// Keep all selected File/PDF state below a key owned by this authenticated
// boundary. A detected expiry or account switch therefore unmounts the whole
// reader subtree and runs PdfReader's cancellation/cleanup effects.
const BooksAuthenticated = ({ identity, onSessionExpired, initialQuery = '', initialPassage = '', editionId = '', editionMode = '', savedFile = '' }) => {
    const { i18n } = useTranslation();
    const copy = booksCopy(i18n.language);
    const [browseAll, setBrowseAll] = React.useState(false);
    const [catalogue, setCatalogue] = React.useState(null);
    const [page, setPage] = React.useState(1);
    const [remoteSource, setRemoteSource] = React.useState('all');
    const [status, setStatus] = React.useState('loading');
    const [catalogRevision, setCatalogRevision] = React.useState(0);
    const [query, setQuery] = React.useState(initialQuery);
    const [submittedQuery, setSubmittedQuery] = React.useState('');
    const [field, setField] = React.useState('title');
    const [languageFilter, setLanguageFilter] = React.useState('all');
    const [formatFilter, setFormatFilter] = React.useState('all');
    const [sourceFilter, setSourceFilter] = React.useState('all');
    const [remoteResults, setRemoteResults] = React.useState(null);
    const [providerStatus, setProviderStatus] = React.useState({});
    const [remoteStatus, setRemoteStatus] = React.useState('idle');
    const [remoteStatusKey, setRemoteStatusKey] = React.useState(null);
    const [searchRevision, setSearchRevision] = React.useState(0);
    const searchGeneration = React.useRef(0);
    const [rankingWeights, setRankingWeights] = React.useState(DEFAULT_WEIGHTS);
    const [trendingPayload, setTrendingPayload] = React.useState(null);
    const [trendingStatus, setTrendingStatus] = React.useState('loading');
    const [trendingRevision, setTrendingRevision] = React.useState(0);
    const [downloadStatus, setDownloadStatus] = React.useState('idle');
    const [downloadProgress, setDownloadProgress] = React.useState({ received: 0, total: 0 });
    const [downloadCooldowns, setDownloadCooldowns] = React.useState(() => new Map());
    const [lastFailedDownload, setLastFailedDownload] = React.useState(null);
    const downloadController = React.useRef(null);
    const downloadObjectUrl = React.useRef(null);
    const downloadTimer = React.useRef(null);
    React.useEffect(() => {
        if (!downloadCooldowns.size) return undefined;
        const next = Math.min(...downloadCooldowns.values());
        const timer = setTimeout(() => setDownloadCooldowns((previous) => new Map([...previous].filter(([, until]) => until > Date.now()))), Math.max(0, next - Date.now()));
        return () => clearTimeout(timer);
    }, [downloadCooldowns]);
    React.useEffect(() => () => {
        downloadController.current?.abort();
        if (downloadTimer.current) clearTimeout(downloadTimer.current);
        if (downloadObjectUrl.current) URL.revokeObjectURL(downloadObjectUrl.current);
    }, []);
    const [edition, setEdition] = React.useState(null);
    const [editionFailed, setEditionFailed] = React.useState(false);
    const [selected, setSelected] = React.useState(null);
    const [fileError, setFileError] = React.useState(false);
    const inputRef = React.useRef(null);
    const booksRef = React.useRef(null);
    const returnFocusRef = React.useRef(null);
    const paginationRef = React.useRef(null);
    const resultsRef = React.useRef(null);
    const catalogueStatusRef = React.useRef(null);
    const pageFocusRef = React.useRef(null);
    const catalogueRetryRef = React.useRef(null);
    React.useEffect(() => {
        if (selected || !returnFocusRef.current) return;
        const { target, scrollTop } = returnFocusRef.current;
        returnFocusRef.current = null;
        (target?.isConnected ? target : inputRef.current)?.focus({ preventScroll: true });
        if (booksRef.current) booksRef.current.scrollTop = scrollTop;
    }, [selected]);
    const openReader = (book, event) => {
        returnFocusRef.current = { target: event?.currentTarget, scrollTop: booksRef.current?.scrollTop || 0 };
        setSelected(book);
    };

    React.useEffect(() => {
        if (!editionId) return undefined;
        const request = startBooksSearchRequest('/books/api/edition/' + encodeURIComponent(editionId), {
            readJson: readBrowseJson, onSessionExpired, onTimeout: () => setEditionFailed(true),
        });
        setEditionFailed(false);
        request.promise.then((book) => {
            if (request.signal.aborted) return;
            if (book?.id !== editionId || !validBrowseBook(book)) throw new Error('invalid_edition');
            setEdition(book);
            if (canReadEdition(book) && (editionMode === 'read' || (editionMode === 'audio' && book.listenUrl))) {
                setSelected(editionMode === 'audio' ? { ...book, readerMode: 'audio' } : book);
            }
        }).catch(() => { if (!request.signal.aborted) setEditionFailed(true); });
        return () => request.cancel();
    }, [editionId, editionMode, onSessionExpired, catalogRevision]);
    const browseOptions = { query, field, language: languageFilter, format: formatFilter, source: sourceFilter, page };
    const currentBrowseKey = browseKey(browseOptions);
    const browseSearchKey = booksSearchKey(browseOptions);
    React.useEffect(() => {
        if (!identity || editionId || savedFile) return undefined;
        let active = true;
        const request = startBrowseRequest({ query, field, language: languageFilter, format: formatFilter, source: sourceFilter, page }, { onSessionExpired, onTimeout: () => { if (active) setStatus('failed'); } });
        setStatus('loading');
        request.promise.then((data) => {
            if (active && data && !request.signal.aborted) {
                setCatalogue({ ...data, key: currentBrowseKey, searchKey: browseSearchKey, identity }); setStatus('ready');
                if (validWeights(data.weights)) setRankingWeights(data.weights);
            }
        }).catch((error) => {
            if (active && !request.signal.aborted && error.message !== 'session_expired') setStatus('failed');
        });
        return () => { active = false; request.cancel(); };
    }, [identity, query, field, languageFilter, formatFilter, sourceFilter, page, currentBrowseKey, browseSearchKey, catalogRevision, onSessionExpired, editionId, savedFile]);

    React.useEffect(() => {
        if (!identity || editionId || savedFile) return undefined;
        const controller = new AbortController();
        const timeout = createTimeoutAbort(controller, () => setTrendingStatus('failed'), 10000);
        setTrendingStatus('loading');
        fetch('/books/api/trending', { credentials: 'same-origin', cache: 'no-store', signal: controller.signal, headers: { Accept: 'application/json' } })
            .then((response) => {
                if (controller.signal.aborted) return null;
                if (response.status === 401 || response.status === 403) { onSessionExpired(); throw new Error('session_expired'); }
                if (!response.ok) throw new Error('trending_unavailable');
                return response.json();
            })
            .then((payload) => {
                if (!controller.signal.aborted && validOpenLibraryTrending(payload)) {
                    setTrendingPayload(payload);
                    setTrendingStatus(payload.status === 'disabled' ? 'disabled' : payload.results.length ? 'ready' : payload.status === 'ok' ? 'empty' : 'failed');
                } else if (!controller.signal.aborted) throw new Error('invalid_trending');
            })
            .catch((error) => { if (error.name !== 'AbortError' && error.message !== 'session_expired' && !controller.signal.aborted) setTrendingStatus('failed'); })
            .finally(() => timeout.dispose());
        return () => { timeout.dispose(); controller.abort(); };
    }, [identity, trendingRevision, onSessionExpired, editionId, savedFile]);

    const remoteQuery = submittedQuery.trim();
    const canSearchOtherSources = formatFilter !== 'scan';
    const currentSearchKey = booksSearchKey({ query: remoteQuery, language: languageFilter, format: formatFilter, source: remoteSource, field });
    React.useEffect(() => {
        if (!identity || !canSearchOtherSources || remoteQuery.length < 2) {
            setRemoteResults(null); setRemoteStatus('idle'); setProviderStatus({});
            return undefined;
        }
        const generation = ++searchGeneration.current;
        let request = null;
        const setTimedOut = () => {
            if (generation === searchGeneration.current) setRemoteStatus('timed_out');
        };
        setRemoteResults(null); setProviderStatus({}); setRemoteStatusKey(currentSearchKey); setRemoteStatus('loading');
        const timer = setTimeout(() => {
            const params = new URLSearchParams({ q: remoteQuery, language: languageFilter, format: formatFilter, source: remoteSource, field });
            request = startBooksSearchRequest(`/books/api/search?${params}`, { onSessionExpired, onTimeout: setTimedOut, timeoutMs: 10000 });
            request.promise
                .then((data) => {
                    if (data && !request.signal.aborted && generation === searchGeneration.current && validRemoteBookResults(data.results)) {
                        setRemoteResults({ key: currentSearchKey, results: data.results }); setProviderStatus({ key: currentSearchKey, sources: data.sources || {} });
                        if (validWeights(data.weights)) setRankingWeights(data.weights);
                        setRemoteStatus('ready');
                    } else if (!request.signal.aborted && data) throw new Error('invalid_results');
                }).catch((error) => {
                    if (error.name !== 'AbortError' && error.message !== 'session_expired' && !request.signal.aborted && generation === searchGeneration.current) {
                        setRemoteResults({ key: currentSearchKey, results: [] }); setRemoteStatus('failed'); setProviderStatus({ key: currentSearchKey, sources: {} });
                    }
                });
        }, 0);
        return () => { clearTimeout(timer); request?.cancel(); };
    }, [remoteQuery, languageFilter, formatFilter, remoteSource, field, identity, onSessionExpired, searchRevision, currentSearchKey, canSearchOtherSources]);

    const downloadPdf = React.useCallback(async (event, book) => {
        event.preventDefault();
        if (!identity || downloadController.current || (downloadCooldowns.get(book.id) || 0) > Date.now()) return;
        const localFile = book.accessType === 'local_pdf' && book.file;
        if (!localFile && (!['verified_pdf', 'open_access_pdf'].includes(book.accessType) || !book.downloadUrl)) return;
        const controller = new AbortController();
        downloadController.current = controller;
        setDownloadStatus('downloading'); setDownloadProgress({ received: 0, total: 0 });
        try {
            const blob = localFile ? book.file : await fetchPdfBlob(book.downloadUrl, { signal: controller.signal, maximum: bookPdfByteLimit(book),
                onProgress: (received, total) => setDownloadProgress({ received, total }) });
            if (controller.signal.aborted) return;
            if (downloadTimer.current) clearTimeout(downloadTimer.current);
            if (downloadObjectUrl.current) URL.revokeObjectURL(downloadObjectUrl.current);
            const objectUrl = URL.createObjectURL(blob);
            downloadObjectUrl.current = objectUrl;
            const anchor = document.createElement('a');
            anchor.href = objectUrl; anchor.download = `${book.id}.pdf`; anchor.click();
            downloadTimer.current = setTimeout(() => { URL.revokeObjectURL(objectUrl); if (downloadObjectUrl.current === objectUrl) downloadObjectUrl.current = null; }, 30000);
            setDownloadStatus('done');
        } catch (error) {
            if (controller.signal.aborted || error.name === 'AbortError') return;
            if (error.status === 401 || error.status === 403) { onSessionExpired(); return; }
            if (error.retryAfterSeconds) {
                const until = Date.now() + error.retryAfterSeconds * 1000;
                setDownloadCooldowns((previous) => new Map([...previous, [book.id, until]].slice(-24)));
            }
            setLastFailedDownload(book.id);
            setDownloadStatus('failed');
        } finally { if (downloadController.current === controller) downloadController.current = null; }
    }, [identity, onSessionExpired, downloadCooldowns]);
    const downloadWait = (id) => Math.max(0, Math.ceil(((downloadCooldowns.get(id) || 0) - Date.now()) / 1000));
    const downloadDisabled = (id) => downloadStatus === 'downloading' || downloadWait(id) > 0;

    const chooseFile = (event) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file || !identity) return;
        if (!validLocalPdf(file)) { setFileError(true); return; }
        setFileError(false);
        openReader({ id: 'local', title: file.name, authors: '', language: copy.localTitle, provider: copy.localTitle, format: 'PDF', accessType: 'local_pdf', file }, event);
    };

    const currentCatalogue = catalogue?.identity === identity && catalogue.key === currentBrowseKey ? catalogue : null;
    const displayedCatalogue = catalogue?.identity === identity && catalogue.searchKey === browseSearchKey ? catalogue : null;
    const passageHandled = React.useRef(false);
    React.useEffect(() => {
        if (!initialPassage || passageHandled.current || !currentCatalogue) return undefined;
        const packet = readPassage(initialPassage);
        const match = (book) => ['verified_text', 'verified_pdf', 'open_access_pdf'].includes(book.accessType) &&
            (packet.bookId ? book.id === packet.bookId : book.title.trim().toLowerCase() === packet.title.trim().toLowerCase());
        const open = (book) => { if (book) { passageHandled.current = true; setSelected(book); } };
        const found = currentCatalogue.books.find(match);
        if (found) { open(found); return undefined; }
        if (packet.bookId && !/^pg-[1-9]\d*$/.test(packet.bookId)) return undefined;
        const controller = new AbortController();
        fetch('/books/api/shelves', { credentials: 'same-origin', redirect: 'error', signal: controller.signal })
            .then((res) => res.ok ? res.json() : null).then((data) => {
                if (!controller.signal.aborted && validShelves(data)) open(data.rows.flatMap((row) => row.books).find(match));
            }).catch(() => { /* The user can still open a matching edition manually. */ });
        return () => controller.abort();
    }, [initialPassage, currentCatalogue]);
    const pagePending = Boolean(displayedCatalogue && !currentCatalogue);
    const results = displayedCatalogue?.books || [];
    const changeCataloguePage = (next, event) => {
        if (status !== 'ready' || !currentCatalogue || next < 1 || next > currentCatalogue.pages) return;
        pageFocusRef.current = { key: browseSearchKey, page: next, target: event?.currentTarget };
        setPage(next);
    };
    React.useEffect(() => {
        const requested = pageFocusRef.current;
        if (!requested) return;
        if (requested.key !== browseSearchKey || selected) { pageFocusRef.current = null; return; }
        if (!currentCatalogue || status !== 'ready' || currentCatalogue.page !== requested.page) return;
        pageFocusRef.current = null;
        if (requested.search) {
            if (document.activeElement === requested.target && (booksRef.current?.scrollTop || 0) === requested.scrollTop) {
                const target = catalogueStatusRef.current || resultsRef.current;
                target?.focus({ preventScroll: true });
                target?.scrollIntoView({ block: 'start' });
            }
            return;
        }
        if (paginationRef.current?.contains(document.activeElement) || document.activeElement === catalogueRetryRef.current ||
            (document.activeElement === document.body && requested.target?.isConnected)) resultsRef.current?.focus();
    }, [currentCatalogue, status, browseSearchKey, selected]);
    const acoSnapshot = catalogue?.additionalSnapshots?.aco;
    const currentRemoteResults = remoteResults && isBooksSearchCurrent(remoteResults.key, currentSearchKey) ? remoteResults.results : null;
    const remoteIsCurrent = remoteQuery.length >= 2 && remoteQuery === query.trim() && remoteStatusKey === currentSearchKey && remoteStatus !== 'idle';
    const updateFilter = (setter) => (event) => { setter(event.target.value); setPage(1); setSubmittedQuery(''); };
    const readerIdentity = identity;
    const closeReader = () => setSelected(null);
    const browseArabic = () => {
        setBrowseAll(true);
        setQuery('');
        setSubmittedQuery('');
        setField('title');
        setLanguageFilter('all');
        setFormatFilter('all');
        setSourceFilter('aco');
        setPage(1);
        inputRef.current?.focus();
    };
    const externalAction = (book) => book.providerId === 'librivox' ? copy.listenSource : copy.checkSource;

    const showCatalogue = browseAll || Boolean(query.trim()) || languageFilter !== 'all' || formatFilter !== 'all' || sourceFilter !== 'all';
    const openBookDetails = (event) => {
        const details = event.currentTarget.closest('article')?.querySelector('details');
        if (details) { details.open = true; details.querySelector('summary')?.focus(); }
    };
    const renderBook = (book) => {
        const isDetail = book === edition;
        const inAppPdf = !book.readingRestriction && ['verified_pdf', 'open_access_pdf'].includes(book.accessType);
        const inAppText = book.accessType === 'verified_text';
        const inAppScan = book.accessType === 'public_scan';
        const readable = inAppPdf || inAppText || inAppScan;
        const readLabel = inAppScan ? acoCopy.read : copy.read;
        const license = book.license;
        const pdfSource = book.pdfSource || book.pdfArchive || book.pdfDeliverySource;
        const artwork = bookCover(book);
        const screenEditions = book.providerId === 'gutenberg' && adaptations[book.id]?.screen;
        return <article key={book.id} className={isDetail ? styles['edition'] : styles['book']}>
            {readable ? <button type={'button'} className={styles['cover-action']} aria-label={`${readLabel}: ${book.title}`} onClick={(event) => openReader(book, event)}>
                <BookCover book={book} copy={copy} />
            </button> : <button type={'button'} className={styles['cover-action']} onClick={openBookDetails} aria-label={`${copy.detailsSource}: ${book.title}`}>
                <BookCover book={book} copy={copy} />
            </button>}
            <h2 dir={'auto'} title={book.title}>{!isDetail && catalogueId(book.id) ? <a href={bookEditionHref(book.id)}>{book.title}</a> : book.title}</h2>
            {inAppScan && book.volumeLabel && <p dir={'auto'} className={styles['volume-label']}>{book.volumeLabel}</p>}
            <p className={styles['author']} dir={'auto'} title={book.authors}>{book.authors}</p>
            {book.providerId === 'openlibrary' && (book.rating ? <p className={styles['rating']} aria-label={copy.ratingLabel(book.rating)}><span aria-hidden={'true'}>★</span> <strong dir={'ltr'}>{book.rating.average.toFixed(1)}/5</strong> <span className={styles['rating-count']}>{`(${book.rating.count.toLocaleString(i18n.language)})`}</span></p> : <p className={styles['rating-unavailable']}>{copy.ratingUnavailable}</p>)}
            <span className={styles['badge']}>{inAppText ? (book.listenUrl ? classicsCopy.readAndListen : classicsCopy.text) : inAppPdf ? 'PDF' : inAppScan ? acoCopy.format : book.accessType === 'official_audio_page' ? copy.audio : copy.metadataLabel} · {book.language}</span>
            <div className={styles['reading-actions']}>{readable ? <button type={'button'} className={styles['read-action']} aria-label={`${readLabel}: ${book.title}`} onClick={(event) => openReader(book, event)}>{readLabel}</button>
                : <button type={'button'} className={styles['details-action']} onClick={openBookDetails}>{copy.detailsSource}</button>}
            {(isLastWish(book) || (book.providerId === 'internetarchive' && /last wish/i.test(book.title) && /sapkowski/i.test(book.title + ' ' + book.authors))) &&
                <CatalogEditionDownload key={identity + book.id} identity={identity} editionKey="the-last-wish" sourceUrl={book.providerId === 'internetarchive' ? book.sourceUrl : undefined} />}
            {inAppText && book.listenUrl && <button type={'button'} className={styles['listen-action']} aria-label={`${classicsCopy.listen}: ${book.title}`} onClick={(event) => openReader({ ...book, readerMode: 'audio' }, event)}>{classicsCopy.listen}</button>}
            {inAppText && identity && <ClassicDownload key={identity + book.id} identity={identity} book={book} />}
            <ReadingTorrents identity={identity} query={book.title} label={readingCopy.findTorrentEditions} />
            </div>
            <details className={styles['book-details']} open={isDetail || undefined}>
                <summary>{inAppPdf ? copy.details : copy.detailsSource}</summary>
                <p className={styles['provider']}>{book.provider} · {book.readingRestriction ? copy.metadataOnly : inAppText ? classicsCopy.fullText : inAppScan ? acoCopy.digitized : book.providerId === 'openintro' ? copy.localPublisherPdf : book.accessType === 'open_access_pdf' ? copy.openAccessPdf : inAppPdf ? copy.curatedPdf : book.accessType === 'official_audio_page' ? copy.officialAudio : copy.metadataOnly}</p>
                {screenEditions && <nav aria-label={classicsCopy.screenAdaptations} className={styles['adaptations']}>
                    <strong>{classicsCopy.screenAdaptations}</strong>
                    {screenEditions.map((screen) => <a key={screen.id} href={`#/detail/${screen.type}/${screen.id}`}>{screen.label}</a>)}
                </nav>}
                {book.description && <p dir={'auto'}>{book.description}</p>}
                <div className={styles['actions']}>
                    {inAppPdf ? <button type={'button'} aria-label={`${copy.download}: ${book.title}`} disabled={downloadDisabled(book.id)} onClick={(event) => void downloadPdf(event, book)}>{copy.download}</button>
                        : <a href={book.sourceUrl} target={'_blank'} rel={'noopener noreferrer'}>{externalAction(book)}</a>}
                </div>
                <div className={styles['attribution']}><a href={book.sourceUrl} target={'_blank'} rel={'noopener noreferrer'}>{copy.source}</a>
                    {pdfSource && <a href={pdfSource.url} target={'_blank'} rel={'noopener noreferrer'}>{`PDF: ${pdfSource.name}`}</a>}
                    {license?.url ? <a href={license.url} target={'_blank'} rel={'noopener noreferrer'}>{copy.license}: {license.label}</a> : <span>{copy.license}: {copy.notVerified}</span>}</div>
                <p className={styles['rights-note']}>{book.rightsNote || copy.rightsNote}</p>
                {book.publisher && <p dir={'auto'}>{book.publisher}{book.year ? ` · ${book.year}` : ''}</p>}
                {inAppScan && !book.publisher && book.year && <p dir={'auto'}>{book.year}</p>}
                {inAppScan && book.partner && <p>{acoCopy.partner}{': '}<bdi>{book.partner}</bdi></p>}
                {inAppScan && book.alternateTitles?.some((title) => title.trim()) && <p>{acoCopy.otherTitle}{': '}<bdi>{book.alternateTitles.filter((title) => title.trim()).join(' · ')}</bdi></p>}
                {artwork && <p className={styles['rights-note']}>{copy.coverCredit}: {artwork.credit}. {book.providerId === 'doab' ? copy.doabCoverCredit : book.providerId === 'openlibrary' ? copy.openLibraryCoverCredit : copy.coverResized}
                    {artwork.imageSource && <> <a href={artwork.imageSource} target={'_blank'} rel={'noopener noreferrer'}>{copy.imageSource}</a></>}
                    {artwork.imageLicense && <> <a href={artwork.imageLicense} target={'_blank'} rel={'noopener noreferrer'}>{artwork.imageLicenseLabel}</a></>}
                </p>}
            </details>
        </article>;
    };

    return <MainNavBars className={styles['books-route']} route={'books'}>
        <div ref={booksRef} data-page-scroll-root={!selected || undefined} className={styles['books']} dir={copy.direction}>
            {downloadStatus === 'downloading' && <p role={'status'} aria-live={'polite'}>{copy.downloadProgress(downloadProgress.received, downloadProgress.total)}</p>}
            {downloadStatus === 'failed' && <p role={'alert'}>{downloadWait(lastFailedDownload) ? copy.downloadBusy(downloadWait(lastFailedDownload)) : copy.downloadFailed}</p>}
            {downloadStatus === 'done' && <p role={'status'}>{copy.downloadReady}</p>}
            {selected && <React.Suspense fallback={<p role={'status'}>{classicsCopy.opening}</p>}>
                {selected.accessType === 'verified_text' ? <ClassicReader initialPassage={initialPassage} key={`${selected.id}:${selected.readerMode || 'text'}:${readerIdentity}`} book={selected} identity={readerIdentity} onSessionExpired={onSessionExpired} onClose={closeReader} />
                    : selected.accessType === 'public_scan' ? <ScanReader key={`${selected.id}:${readerIdentity}`} book={selected} identity={readerIdentity} onSessionExpired={onSessionExpired} onClose={closeReader} />
                        : <PdfReader initialPassage={initialPassage} key={`${selected.id}:${selected.file?.name || ''}:${readerIdentity || ''}`} book={selected} identity={readerIdentity} language={i18n.language}
                            onSessionExpired={onSessionExpired} onDownload={downloadPdf} downloadDisabled={downloadDisabled(selected.id)} onClose={closeReader} />}
            </React.Suspense>}
            <div hidden={Boolean(selected)}>
                {editionId ? <section className={styles['edition-page']}>
                    <a href={'#/books'}>{readingCopy.browseBooks}</a>
                    {edition ? renderBook(edition) : editionFailed ? <div role={'alert'}><p>{readingCopy.editionUnavailable}</p>
                        <button type={'button'} onClick={() => setCatalogRevision((value) => value + 1)}>{copy.retry}</button></div> : <p role={'status'}>{copy.loading}</p>}
                </section> : savedFile ? <ReadingTorrents identity={identity} savedFile={savedFile} initiallyOpen={true} onClose={() => window.location.replace('#/books')} /> : <>
                    <header className={styles['catalogue-heading']}>
                        {catalogue && <span className={styles['catalogue-count']}>{copy.catalogueTotal(catalogue.catalogTotal)}</span>}
                    </header>
                    <ReadingTorrents identity={identity} />
                    {showCatalogue && catalogue && <details className={styles['catalogue-provenance']}><summary>{copy.catalogueSources}</summary>
                        <p>{copy.catalogueSourceCounts(catalogue.sourceCounts)}
                            {catalogue.sourceCounts.aco > 0 && <> {' · '}<a href={ACO_ABOUT} target={'_blank'} rel={'noopener noreferrer'}>{ACO_NAME}</a>{`: ${catalogue.sourceCounts.aco.toLocaleString('en')}`}</>}
                        </p>
                        <p>{copy.catalogueSnapshot(catalogue.snapshot.fetchedAt)} <a href={catalogue.snapshot.metadataLicense.url} target={'_blank'} rel={'noopener noreferrer'}>{copy.metadataRights}: {catalogue.snapshot.metadataLicense.label}</a></p>
                        <p>{copy.openAccessPdf}</p>
                        {validAcoSnapshot(acoSnapshot) && <>
                            <p>{acoCopy.snapshot(ACO_NAME, acoSnapshot.fetchedAt)}</p>
                            <p>{acoSnapshot.metadataNote} {acoSnapshot.contentChecks}</p>
                        </>}
                    </details>}
                    <form className={styles['search']} role={'search'} onSubmit={(event) => {
                        event.preventDefault();
                        pageFocusRef.current = { key: browseSearchKey, page: 1, search: true, target: document.activeElement, scrollTop: booksRef.current?.scrollTop || 0 };
                        setBrowseAll(true); setPage(1); setCatalogRevision((value) => value + 1);
                    }}>
                        <label htmlFor={'books-search'}>{copy.search}</label>
                        <input ref={inputRef} id={'books-search'} type={'search'} value={query} maxLength={80} placeholder={copy.placeholder} dir={'auto'}
                            onChange={updateFilter(setQuery)} />
                        <button type={'submit'} aria-label={copy.searchCatalogue}>{copy.searchAction}</button>
                        <details className={styles['search-options']}><summary>{classicsCopy.filters}</summary>
                            <details className={styles['ranking']}><summary>{copy.rankingTitle}</summary><p>{copy.rankingExplanation(rankingWeights)}</p></details>
                            <div className={styles['filters']}>
                                <label>{copy.searchField}<select value={field} onChange={updateFilter(setField)}><option value={'title'}>{copy.titleField}</option><option value={'author'}>{copy.authorField}</option></select></label>
                                <label>{copy.languageFilter}<select value={languageFilter} onChange={updateFilter(setLanguageFilter)}><option value={'all'}>{copy.allLanguages}</option><option value={'en'}>{copy.english}</option><option value={'ar'}>{copy.arabic}</option></select></label>
                                <label>{copy.formatFilter}<select value={formatFilter} onChange={updateFilter(setFormatFilter)}><option value={'all'}>{copy.allFormats}</option><option value={'pdf'}>PDF</option><option value={'audio'}>{copy.audio}</option><option value={'html'}>{classicsCopy.text}</option><option value={'ebook'}>{copy.ebook}</option><option value={'scan'}>{acoCopy.format}</option></select></label>
                                <label>{copy.sourceFilter}<select value={sourceFilter} onChange={updateFilter(setSourceFilter)}><option value={'all'}>{copy.allSources}</option><option value={'obp'}>Open Book Publishers</option><option value={'doab'}>{copy.doabSource}</option><option value={'gutenberg'}>{classicsCopy.gutenberg}</option><option value={'aco'}>{ACO_NAME}</option>{catalogue?.sourceCounts.openintro === 1 && <option value={'openintro'}>{copy.openIntroSource}</option>}{catalogue?.sourceCounts.orbit === 1 && <option value="orbit">{readingCopy.orbitSource}</option>}</select></label>
                            </div>
                        </details>
                    </form>
                    <div className={styles['books-views']} role={'group'} aria-label={classicsCopy.title}>
                        <button type={'button'} aria-pressed={!showCatalogue} onClick={() => { setBrowseAll(false); setQuery(''); setLanguageFilter('all'); setFormatFilter('all'); setSourceFilter('all'); setPage(1); }}>{classicsCopy.discover}</button>
                        <button type={'button'} aria-pressed={showCatalogue} onClick={() => setBrowseAll(true)}>{classicsCopy.browse}</button>
                    </div>
                    {!showCatalogue && <>
                        <ArabicBooksShelf renderBook={renderBook} onBrowse={browseArabic} onSessionExpired={onSessionExpired} />
                        <ClassicShelves renderBook={renderBook} onSessionExpired={onSessionExpired} />
                        <details className={styles['jarir-links']} aria-labelledby={'books-jarir'}>
                            <summary id={'books-jarir'}>{acoCopy.jarir}</summary>
                            <div className={styles['actions']}>
                                {JARIR_LINKS.map(([label, url]) => <a key={url} href={url} target={'_blank'} rel={'noopener noreferrer'}>{label}</a>)}
                            </div>
                        </details>
                    </>}
                    {showCatalogue && <>
                        {!selected && <PublisherPreview identity={identity} />}
                        <div className={styles['device']}>
                            <label className={styles['file-button']}>{copy.local}<input type={'file'} accept={'.pdf,application/pdf'} onChange={chooseFile} /></label>
                            <p>{copy.localHelp}</p>
                            {fileError && <p role={'alert'}>{copy.invalidFile}</p>}
                            {!selected && <PrepareDevicePdf />}
                        </div>
                        {status === 'loading' && <p role={'status'}>{copy.loading}</p>}
                        {status === 'failed' && <div role={'status'}><p>{copy.failed}</p><button type={'button'} ref={catalogueRetryRef} onClick={() => setCatalogRevision((value) => value + 1)}>{copy.retry}</button></div>}
                        {status === 'ready' && currentCatalogue && <p ref={catalogueStatusRef} tabIndex={-1} role={'status'} aria-live={'polite'}>{currentCatalogue.total ? copy.catalogueRange((currentCatalogue.page - 1) * currentCatalogue.pageSize + 1, (currentCatalogue.page - 1) * currentCatalogue.pageSize + results.length, currentCatalogue.total) : copy.empty}</p>}
                        {pagePending && <p role={'status'}>{`Showing page ${displayedCatalogue.page}. ${status === 'failed' ? 'The requested page could not be loaded.' : `Loading page ${page}…`}`}</p>}
                        <div ref={resultsRef} className={styles['grid']} tabIndex={-1} role={'region'} aria-label={'Book catalogue results'} aria-busy={status === 'loading' || (pagePending && status !== 'failed')}>
                            {results.map(renderBook)}
                        </div>
                        {displayedCatalogue && displayedCatalogue.total > 0 && <nav ref={paginationRef} className={styles['pagination']} aria-label={copy.cataloguePagination}>
                            <button type={'button'} disabled={displayedCatalogue.page <= 1} aria-disabled={status !== 'ready' || pagePending || displayedCatalogue.page <= 1} onClick={(event) => changeCataloguePage(Math.max(1, page - 1), event)}>{copy.previous}</button>
                            <span aria-live={'polite'}>{copy.page(displayedCatalogue.page, displayedCatalogue.pages)}</span>
                            <button type={'button'} disabled={displayedCatalogue.page >= displayedCatalogue.pages} aria-disabled={status !== 'ready' || pagePending || displayedCatalogue.page >= displayedCatalogue.pages} onClick={(event) => changeCataloguePage(page + 1, event)}>{copy.next}</button>
                        </nav>}
                        <details className={styles['remote-search']} aria-labelledby={'books-remote-title'}>
                            <summary id={'books-remote-title'}>{copy.otherSourcesTitle}</summary><p>{canSearchOtherSources ? copy.otherSourcesIntro : acoCopy.scanSearch}</p>
                            <label>{copy.sourceFilter} <select disabled={!canSearchOtherSources} value={remoteSource} onChange={(event) => { setRemoteSource(event.target.value); setSubmittedQuery(''); }}>
                                <option value={'all'}>{copy.allSources}</option><option value={'librivox'}>LibriVox</option><option value={'internetarchive'}>Internet Archive</option>
                                <option value={'openlibrary'} disabled={trendingStatus === 'disabled'}>Open Library{trendingStatus === 'disabled' ? ` (${copy.notEnabled})` : ''}</option>
                            </select></label>
                            <button type={'button'} disabled={!canSearchOtherSources || query.trim().length < 2} onClick={() => {
                                if (!canSearchOtherSources) return;
                                setSubmittedQuery(query.trim()); setSearchRevision((value) => value + 1);
                            }}>{copy.searchOtherSources}</button>
                            {remoteIsCurrent && remoteStatus === 'loading' && <p role={'status'}>{copy.searching}</p>}
                            {remoteIsCurrent && ['failed', 'timed_out'].includes(remoteStatus) && <div role={'status'}><p>{remoteStatus === 'timed_out' ? copy.searchTimedOut : copy.sourceSearchUnavailable}</p><button type={'button'} onClick={() => setSearchRevision((value) => value + 1)}>{copy.retrySearch}</button></div>}
                            {remoteIsCurrent && remoteStatus === 'ready' && <p role={'status'} aria-live={'polite'}>{copy.sourceStatus(providerStatus.key === currentSearchKey ? providerStatus.sources : {})}</p>}
                            {canSearchOtherSources && (query.trim().length < 2 || remoteQuery !== query.trim()) && <p>{copy.searchHint}</p>}
                            {remoteIsCurrent && remoteStatus === 'ready' && <p role={'status'}>{currentRemoteResults?.length ? copy.results(currentRemoteResults.length) : copy.empty}</p>}
                            <div className={styles['grid']}>{remoteIsCurrent && (currentRemoteResults || []).map(renderBook)}</div>
                        </details>
                        {trendingStatus !== 'disabled' && <section className={styles['trending']} aria-labelledby={'books-trending-title'}>
                            <div className={styles['trending-heading']}><h2 id={'books-trending-title'}>{copy.trendingTitle}</h2></div>
                            <details className={styles['catalogue-provenance']}><summary>{copy.aboutTrending}</summary><p>{copy.trendingIntro}</p>
                                <a href={'https://openlibrary.org/trending/daily'} target={'_blank'} rel={'noopener noreferrer'}>{copy.openLibrarySource}</a></details>
                            {trendingPayload?.stale && trendingStatus === 'ready' && <p role={'status'}>{copy.trendingStale(trendingPayload.fetchedAt)}</p>}
                            {trendingStatus === 'loading' && <p role={'status'}>{copy.trendingLoading}</p>}
                            {trendingStatus === 'disabled' && <p role={'status'}>{copy.trendingDisabled}</p>}
                            {(trendingStatus === 'failed' || trendingStatus === 'empty') && <div role={'status'}><p>{trendingStatus === 'empty' ? copy.trendingEmpty : copy.trendingFailed}</p><button type={'button'} onClick={() => setTrendingRevision((value) => value + 1)}>{copy.retry}</button></div>}
                            {trendingStatus === 'ready' && <div className={styles['trending-row']} role={'region'} aria-label={copy.trendingTitle} tabIndex={0}>
                                {trendingPayload.results.map(renderBook)}
                            </div>}
                        </section>}
                    </>}
                </>}
            </div>
        </div>
    </MainNavBars>;
};

BooksAuthenticated.propTypes = { identity: PropTypes.string.isRequired, onSessionExpired: PropTypes.func.isRequired, initialQuery: PropTypes.string, initialPassage: PropTypes.string, editionId: PropTypes.string, editionMode: PropTypes.string, savedFile: PropTypes.string };

const routeHash = () => typeof window !== 'undefined' && window.location?.hash || '';
const Books = () => {
    const [hash, setHash] = React.useState(routeHash);
    React.useEffect(() => {
        const changed = () => setHash(routeHash());
        window.addEventListener?.('hashchange', changed);
        return () => window.removeEventListener?.('hashchange', changed);
    }, []);
    const params = new URLSearchParams(hash.startsWith('#/books?') ? hash.slice(8) : '');
    // eslint-disable-next-line no-control-regex -- Strip controls before querying the catalogue.
    const routeQuery = (params.get('q') || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
    const editionId = catalogueId(params.get('edition')) ? params.get('edition') : '';
    const editionMode = params.get('mode') || '';
    const savedFile = validShelfId(params.get('file')) ? params.get('file') : '';
    let passage = '';
    const raw = params.get('passage');
    if (raw && raw.length <= 6000) {
        try { passage = JSON.stringify(readPassage(raw)); } catch { /* Invalid shared passage. */ }
    }
    const access = useWorkspaceAccess();
    const { i18n } = useTranslation();
    const copy = booksCopy(i18n.language);
    const [revoked, setRevoked] = React.useState(false);
    const [sessionChecked, setSessionChecked] = React.useState(false);
    const [retryGeneration, setRetryGeneration] = React.useState(0);
    React.useEffect(() => {
        let active = true;
        getWorkspaceAccess().then(() => { if (active) setSessionChecked(true); });
        return () => { active = false; };
    }, [retryGeneration]);
    const invalidate = React.useCallback(() => {
        setRevoked(true);
        clearWorkspaceAccess();
        setSessionChecked(true);
    }, []);
    const retry = React.useCallback(() => {
        clearWorkspaceAccess();
        setSessionChecked(false);
        setRevoked(false);
        setRetryGeneration((value) => value + 1);
        window.dispatchEvent(new Event('focus'));
    }, []);
    const identity = !revoked && typeof access?.accountId === 'string' ? access.accountId : null;
    if (!identity) return <MainNavBars className={styles['books-route']} route={'books'}><div className={styles['books']} dir={copy.direction}>
        {sessionChecked || revoked ? <p role={'alert'}>{copy.sessionRequired}</p> : <p role={'status'}>{copy.sessionChecking}</p>}<button type={'button'} onClick={retry}>{copy.retry}</button>
        {(sessionChecked || revoked) && <DevicePdf />}
    </div></MainNavBars>;
    return <BooksAuthenticated key={JSON.stringify([identity, passage, routeQuery, editionId, editionMode, savedFile])} editionId={editionId} editionMode={editionMode} savedFile={savedFile} identity={identity} onSessionExpired={invalidate} initialQuery={passage ? readPassage(passage).title.slice(0, 80) : routeQuery} initialPassage={passage} />;
};
module.exports = Books;
