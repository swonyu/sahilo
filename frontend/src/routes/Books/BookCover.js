// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const PropTypes = require('prop-types');
const { bookCover, illustrationFor } = require('./booksCovers');
const styles = require('./Books.less');

const BookCover = ({ book, copy }) => {
    const artwork = bookCover(book);
    const source = artwork?.src;
    const [result, setResult] = React.useState(null);
    const status = source && result?.source === source ? result.status : null;
    const unavailable = !source || status === 'failed';
    return <span className={styles['cover']} aria-hidden={'true'}>
        {!unavailable && <img key={source} src={source} alt={''} loading={'lazy'} decoding={'async'} referrerPolicy={'no-referrer'} width={320} height={480}
            onLoad={() => setResult({ source, status: 'loaded' })} onError={() => setResult({ source, status: 'failed' })} />}
        {status !== 'loaded' && <span className={styles['cover-fallback']} style={{ backgroundImage: `linear-gradient(180deg, transparent 20%, #11121a66 40%, #11121aee 100%), url("${illustrationFor(book.title, book.genre)}")` }}><strong dir={'auto'}>{book.title}</strong><small dir={'auto'}>{book.authors}</small>{unavailable && <span>{copy.coverUnavailable}</span>}<small className={styles['illustration-label']}>{copy.illustratedPlaceholder}</small></span>}
    </span>;
};

BookCover.propTypes = { book: PropTypes.object.isRequired, copy: PropTypes.object.isRequired };
module.exports = BookCover;
