// Streamio Books additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const PropTypes = require('prop-types');
const styles = require('./Books.less');
const { normalizeIsbn, isValidIsbn, validPage, savedPreviewPage, savePreviewPage, clearPreviewPage } = require('./publisherPreviewState');
const { publisherPreviewCopy } = require('./publisherPreviewCopy');
const copy = publisherPreviewCopy();

const PREVIEW_TIMEOUT_MS = 30000;
const PREVIEW_STATUSES = new Set(['loaded', 'invalid', 'unavailable', 'error', 'timeout']);

const PublisherPreview = ({ identity }) => {
    const [isbnInput, setIsbnInput] = React.useState('');
    const [activeIsbn, setActiveIsbn] = React.useState('');
    const [startPage, setStartPage] = React.useState(1);
    const [currentPage, setCurrentPage] = React.useState(null);
    const [previewSession, setPreviewSession] = React.useState(0);
    const [status, setStatus] = React.useState('idle');
    const [error, setError] = React.useState('');
    const iframeRef = React.useRef(null);

    const closePreview = React.useCallback(() => {
        setActiveIsbn('');
        setCurrentPage(null);
        setStatus('idle');
        setError('');
    }, []);

    const onToggle = React.useCallback((event) => {
        if (!event.currentTarget.open) closePreview();
    }, [closePreview]);

    const openPreview = (event) => {
        event.preventDefault();
        const isbn = normalizeIsbn(isbnInput);
        setError('');
        setCurrentPage(null);
        if (!isValidIsbn(isbn)) {
            setActiveIsbn('');
            setStatus('invalid');
            setError(copy.invalidIsbn);
            return;
        }
        let page = 1;
        try { page = savedPreviewPage(window.localStorage, identity, isbn); } catch { /* Storage may be blocked. */ }
        setStartPage(page);
        setPreviewSession((value) => value + 1);
        setActiveIsbn(isbn);
        setStatus('loading');
    };

    React.useEffect(() => {
        if (!activeIsbn) return undefined;
        let settled = false;
        const timeout = window.setTimeout(() => {
            if (settled) return;
            setError(copy.timeout);
            setStatus('timeout');
        }, PREVIEW_TIMEOUT_MS);
        const receiveMessage = (event) => {
            const frame = iframeRef.current;
            if (!frame || event.source !== frame.contentWindow || event.origin !== 'null') return;
            const data = event.data;
            if (!data || typeof data !== 'object' || Array.isArray(data)
                || data.type !== 'streamio-publisher-preview' || data.isbn !== activeIsbn
                || !PREVIEW_STATUSES.has(data.status)) return;
            if (data.page !== undefined && !validPage(data.page)) return;
            settled = true;
            window.clearTimeout(timeout);
            setStatus(data.status);
            setError(data.status === 'invalid' ? copy.publisherInvalid
                : data.status === 'unavailable' ? copy.unavailable
                    : data.status === 'error' ? copy.loadError
                        : data.status === 'timeout' ? copy.timeout : '');
            if (data.status === 'loaded' && validPage(data.page)) {
                setCurrentPage(data.page);
                try { savePreviewPage(window.localStorage, identity, activeIsbn, data.page); } catch { /* Storage may be blocked. */ }
            }
        };
        window.addEventListener('message', receiveMessage);
        return () => { window.clearTimeout(timeout); window.removeEventListener('message', receiveMessage); };
    }, [activeIsbn, identity, previewSession]);

    const frameUrl = activeIsbn
        ? `/publisher-preview/?isbn=${encodeURIComponent(activeIsbn)}&page=${startPage}` : '';

    return <details className={styles['publisher-preview']} onToggle={onToggle}>
        <summary>{copy.sectionTitle}</summary>
        <div className={styles['publisher-preview-body']}>
            <p>{copy.availabilityNote}</p>
            <form onSubmit={openPreview}>
                <label htmlFor={'publisher-preview-isbn'}>{copy.isbnLabel}</label>
                <input id={'publisher-preview-isbn'} type={'text'} autoComplete={'off'} maxLength={20}
                    value={isbnInput} onChange={(event) => setIsbnInput(event.target.value)} placeholder={copy.inputPlaceholder} />
                <button type={'submit'} aria-label={copy.openPreview}>
                    <img src={'/publisher-preview/preview-button.svg'} alt={copy.googlePreviewAlt} />
                </button>
            </form>
            {error && <p role={'alert'}>{error}</p>}
            {status === 'loading' && <p role={'status'} aria-live={'polite'}>{copy.loading}</p>}
            {status === 'loaded' && <p role={'status'}>{copy.loaded(currentPage)}</p>}
            {activeIsbn && <>
                <iframe key={previewSession} ref={iframeRef} className={styles['publisher-preview-frame']} src={frameUrl}
                    sandbox={'allow-scripts'} title={copy.iframeTitle} />
                <a href={`https://books.google.com/books?vid=ISBN${encodeURIComponent(activeIsbn)}`}
                    target={'_blank'} rel={'noopener noreferrer'}>{copy.googleBooksExit}</a>
                <button type={'button'} onClick={closePreview}>{copy.closePreview}</button>
                <button type={'button'} onClick={() => {
                    try { clearPreviewPage(window.localStorage, identity, activeIsbn); } catch { /* Storage may be blocked. */ }
                    closePreview();
                }}>{copy.forgetPage}</button>
            </>}
        </div>
    </details>;
};

PublisherPreview.propTypes = { identity: PropTypes.string.isRequired };

module.exports = PublisherPreview;
