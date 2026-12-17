// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const PdfReader = require('./PdfReader');
const { validLocalPdf } = require('./booksPolicy');
const { preparePdfRuntime } = require('./booksPdfRuntime');
const { booksCopy } = require('./booksCopy');
const styles = require('./Books.less');
const copy = booksCopy('en');

const PrepareDevicePdf = () => {
    const [state, setState] = React.useState('idle');
    const [progress, setProgress] = React.useState(0);
    const pending = React.useRef(null);
    React.useEffect(() => () => pending.current?.abort(), []);
    const prepare = async () => {
        if (pending.current) return;
        const controller = new AbortController();
        pending.current = controller;
        setState('preparing'); setProgress(0);
        try {
            await preparePdfRuntime({ signal: controller.signal, onProgress: ({ complete, total }) => {
                if (!controller.signal.aborted) setProgress(Math.floor(complete * 100 / total));
            } });
            if (!controller.signal.aborted) setState('ready');
        } catch { if (!controller.signal.aborted) setState('failed'); }
        finally { if (pending.current === controller) pending.current = null; }
    };
    return <div className={styles['device']}>
        <button type={'button'} onClick={() => void prepare()} disabled={state === 'preparing'}>{state === 'preparing' ? copy.devicePreparing(progress) : copy.devicePrepare}</button>
        {state === 'ready' && <p role={'status'}>{copy.devicePrepared}</p>}
        {state === 'failed' && <p role={'alert'}>{copy.devicePreparationFailed}</p>}
        {state === 'idle' && <p>{copy.devicePreparationHelp}</p>}
    </div>;
};

// Mounted only when the account boundary is closed. Never receives the previous
// account's selected file, catalogue, identity or progress. A new verified
// account remounts BooksAuthenticated and discards this entire subtree.
const DevicePdf = () => {
    const [book, setBook] = React.useState(null);
    const [invalid, setInvalid] = React.useState(false);
    const close = React.useCallback(() => setBook(null), []);
    React.useEffect(() => {
        const changed = (event) => { if (event.key === null || event.key === 'streamio-account') close(); };
        window.addEventListener('storage', changed);
        return () => window.removeEventListener('storage', changed);
    }, [close]);
    const choose = (event) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        if (!validLocalPdf(file)) { setInvalid(true); return; }
        setInvalid(false);
        setBook({ id: 'local', title: file.name, file });
    };
    if (book) return <PdfReader book={book} deviceOnly={true} identity={null} language={'en'} onClose={close} onSessionExpired={close} />;
    return <section className={styles['device']} aria-label={'Device PDF reader'}>
        <h2>{copy.deviceTitle}</h2>
        <p>{copy.deviceHelp}</p>
        <label className={styles['file-button']}>{copy.local}<input type={'file'} accept={'.pdf,application/pdf'} onChange={choose} /></label>
        {invalid && <p role={'alert'}>{copy.invalidFile}</p>}
    </section>;
};

// Keep this module in the already loaded Books chunk, including PdfReader.
// No async component download should be needed after a connection is lost.
module.exports = { PrepareDevicePdf, DevicePdf };
