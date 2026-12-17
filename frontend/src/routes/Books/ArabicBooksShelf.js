// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const PropTypes = require('prop-types');
const { ACO_NAME, ACO_ABOUT } = require('./booksAco');
const copy = require('./booksAcoCopy');
const { startBrowseRequest } = require('./booksBrowse');
const styles = require('./Books.less');

const ArabicBooksShelf = ({ renderBook, onBrowse, onSessionExpired }) => {
    const [books, setBooks] = React.useState([]);
    const [status, setStatus] = React.useState('loading');
    const [retry, setRetry] = React.useState(0);
    React.useEffect(() => {
        let active = true;
        setStatus('loading');
        const request = startBrowseRequest({ source: 'aco', page: 1 }, {
            onSessionExpired: () => { if (active) onSessionExpired(); },
            onTimeout: () => { if (active) setStatus('failed'); },
        });
        request.promise.then((data) => {
            if (!active || !data || request.signal.aborted) return;
            if (data.page !== 1 || data.books.some((book) => book.providerId !== 'aco')) throw new Error('invalid_arabic_shelf');
            setBooks(data.books.slice(0, 12));
            setStatus(data.books.length ? 'ready' : 'empty');
        }).catch(() => { if (active && !request.signal.aborted) setStatus('failed'); });
        return () => { active = false; request.cancel(); };
    }, [onSessionExpired, retry]);

    return <section className={styles['classic-shelf']} aria-labelledby={'books-arabic-shelf'}>
        <header className={styles['arabic-shelf-heading']}>
            <div>
                <h2 id={'books-arabic-shelf'}>{copy.shelf}</h2>
                <p><a href={ACO_ABOUT} target={'_blank'} rel={'noopener noreferrer'}>{ACO_NAME}</a></p>
            </div>
            <button type={'button'} onClick={onBrowse}>{copy.browse}</button>
        </header>
        {status === 'loading' && <p role={'status'}>{copy.shelfLoading}</p>}
        {status === 'empty' && <p role={'status'}>{copy.shelfEmpty}</p>}
        {status === 'failed' && <div role={'status'}>
            <p>{copy.shelfFailed}</p>
            <button type={'button'} onClick={() => setRetry((value) => value + 1)}>{copy.shelfRetry}</button>
        </div>}
        {status === 'ready' && <div className={styles['classic-row']} tabIndex={0} role={'region'} aria-labelledby={'books-arabic-shelf'}>
            {books.map(renderBook)}
        </div>}
    </section>;
};
ArabicBooksShelf.propTypes = { renderBook: PropTypes.func.isRequired, onBrowse: PropTypes.func.isRequired, onSessionExpired: PropTypes.func.isRequired };
module.exports = ArabicBooksShelf;
