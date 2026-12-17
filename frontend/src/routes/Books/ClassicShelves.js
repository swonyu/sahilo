// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const PropTypes = require('prop-types');
const { validShelves } = require('./booksClassics');
const { readBrowseJson } = require('./booksBrowse');
const { startBooksSearchRequest } = require('./booksSearch');
const copy = require('./booksClassicsCopy');
const styles = require('./Books.less');

const ClassicShelves = ({ renderBook, onSessionExpired }) => {
    const [data, setData] = React.useState(null);
    const [status, setStatus] = React.useState('loading');
    const [retry, setRetry] = React.useState(0);
    React.useEffect(() => {
        let active = true;
        setStatus('loading');
        const request = startBooksSearchRequest('/books/api/shelves', { readJson: readBrowseJson, onSessionExpired,
            onTimeout: () => { if (active) setStatus('failed'); } });
        request.promise.then((value) => {
            if (!active || !value || request.signal.aborted) return;
            if (!validShelves(value)) throw new Error('invalid_shelves');
            setData(value); setStatus('ready');
        }).catch(() => { if (active && !request.signal.aborted) setStatus('failed'); });
        return () => { active = false; request.cancel(); };
    }, [onSessionExpired, retry]);
    if (status === 'loading') return <p role={'status'}>{copy.opening}</p>;
    if (status === 'failed') return <div role={'status'}><p>{copy.shelfFailed}</p><button type={'button'} onClick={() => setRetry((value) => value + 1)}>{copy.retry}</button></div>;
    return <div className={styles['classic-shelves']}>
        {data.rows.map((row) => <section key={row.id} aria-labelledby={`books-shelf-${row.id}`} className={styles['classic-shelf']}>
            <header><h2 id={`books-shelf-${row.id}`}>{copy.shelves[row.id]}</h2>
                <small>{row.id === 'popular' ? copy.snapshot(data.fetchedAt) : copy.curated}</small></header>
            <div className={styles['classic-row']} tabIndex={0} role={'region'} aria-label={copy.shelves[row.id]}>{row.books.map(renderBook)}</div>
        </section>)}
    </div>;
};
ClassicShelves.propTypes = { renderBook: PropTypes.func.isRequired, onSessionExpired: PropTypes.func.isRequired };
module.exports = ClassicShelves;
