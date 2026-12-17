// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const featureCopy = require('../../translations/readingDiscovery.en.json').archiveReader;
const { updateRecent } = require('../Books/booksRecent');
const React = require('react');
const PropTypes = require('prop-types');
const styles = require('./reading.less');

function ArchiveReader({ file, blob, identity, onClose }) {
    const reader = React.useRef(null);
    const positionKey = 'sahilo-reading:' + identity + ':' + file.id;
    const [page, setPage] = React.useState(() => {
        try { return Math.max(0, Number.parseInt(localStorage.getItem(positionKey), 10) || 0); } catch { return 0; }
    });
    const [archive, setArchive] = React.useState(null);
    const [content, setContent] = React.useState(null);
    const [error, setError] = React.useState('');
    const [jumpValue, setJumpValue] = React.useState(() => String(page + 1));
    const [jumpError, setJumpError] = React.useState('');
    const jumpInput = React.useRef(null);
    const jumpErrorId = React.useId();
    React.useEffect(() => {
        let opened;
        const controller = new AbortController();
        (async () => {
            const { openArchive } = await import('./archive');
            opened = await openArchive(file, blob, controller.signal);
            if (controller.signal.aborted) { await opened.close(); return; }
            setPage((p) => Math.min(p, opened.count - 1)); setArchive(opened);
        })().catch((e) => { if (!controller.signal.aborted) setError(e.message); });
        return () => { controller.abort(); opened?.close(); };
    }, [file, blob]);
    React.useEffect(() => {
        let active = true, url;
        setContent(null); setError('');
        archive?.page(page).then((data) => {
            if (!active) return;
            if (data.image) url = URL.createObjectURL(data.image);
            setContent({ url, blocks: data.blocks });
            updateRecent(identity, { id: file.id, title: file.name, kind: file.kind }, page + 1, archive.count);
            try { localStorage.setItem(positionKey, String(page)); } catch { /* Reading remains available. */ }
        }).catch((e) => { if (active) setError(e.message); });
        return () => { active = false; if (url) URL.revokeObjectURL(url); };
    }, [archive, page, positionKey, identity, file.id, file.name, file.kind]);
    React.useEffect(() => {
        reader.current?.parentElement?.scrollTo({ top: 0 });
        setJumpValue(String(page + 1)); setJumpError('');
    }, [page]);
    const label = /\.cbz$/i.test(file.name) ? 'Page' : 'Section';
    const jumpLabel = label === 'Page' ? featureCopy.goToPage : featureCopy.goToSection;
    const invalidJump = (event) => {
        event.preventDefault();
        setJumpError(featureCopy.invalidPosition.replace('{count}', String(archive.count)));
        jumpInput.current?.focus();
    };
    const jumpToPage = (event) => {
        event.preventDefault();
        const target = Number(jumpValue);
        if (!/^\d{1,6}$/.test(jumpValue) || !Number.isSafeInteger(target) || target < 1 || target > archive.count) {
            invalidJump(event); return;
        }
        setJumpValue(String(target)); setJumpError(''); setPage(target - 1);
        event.currentTarget.closest('details').open = false;
        reader.current?.focus({ preventScroll: true });
    };
    const onReaderKeyDown = (event) => {
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.defaultPrevented || event.isComposing || event.nativeEvent?.isComposing) return;
        if (event.key !== 'Home' && event.key !== 'End') return;
        const target = event.target;
        const tag = String(target?.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable || target?.closest?.('input, textarea, select, [contenteditable]')) return;
        const body = reader.current?.parentElement;
        if (!body) return;
        event.preventDefault();
        body.scrollTo({ top: event.key === 'Home' ? 0 : body.scrollHeight, behavior: 'instant' });
    };
    return <section ref={reader} className={styles.reader} tabIndex={-1} aria-label={file.name} onKeyDown={onReaderKeyDown}>
        <div className={styles.readerToolbar}>
            <div className={styles.row}><button type="button" onClick={onClose}>{featureCopy.backToDownloads}</button><strong dir="auto" title={file.name}>{file.name}</strong></div>
            {archive && <div className={styles.readerNavigation}><div className={styles.controls}>
                <button type="button" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>{featureCopy.previous}</button>
                <span aria-live="polite">{label} {page + 1}{' '}{featureCopy.of}{' '}{archive.count}</span>
                <button type="button" disabled={page + 1 === archive.count} onClick={() => setPage((p) => p + 1)}>{featureCopy.next}</button>
            </div><details className={styles.jumpControls}><summary>{jumpLabel}</summary>
                <form className={styles.pageJump} aria-label={jumpLabel} onSubmit={jumpToPage}>
                    <label><span>{jumpLabel}</span><input ref={jumpInput} type="number" inputMode="numeric" min={1} max={archive.count} step={1} required
                        value={jumpValue} aria-invalid={Boolean(jumpError)} aria-describedby={jumpError ? jumpErrorId : undefined}
                        onInvalid={invalidJump} onChange={(event) => { setJumpValue(event.target.value); setJumpError(''); }} /></label>
                    <button type="submit">{featureCopy.go}</button>
                    {jumpError && <span id={jumpErrorId} role="alert">{jumpError}</span>}
                </form></details></div>}
        </div>
        {error ? <p role="alert">{error}</p> : !content ? <p role="status">{featureCopy.opening}</p> :
            <article dir="auto" className={label === 'Page' ? styles.imagePage : undefined} key={page}>{content.url && <img src={content.url} alt={label + ' ' + (page + 1)} />}
                {content.blocks?.map((block, i) => <p key={i}>{block}</p>)}</article>}
    </section>;
}
ArchiveReader.propTypes = { file: PropTypes.object.isRequired, blob: PropTypes.object.isRequired, identity: PropTypes.string.isRequired, onClose: PropTypes.func.isRequired };
module.exports = ArchiveReader;
