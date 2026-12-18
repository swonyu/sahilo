const React = require('react');
const { useTranslation } = require('react-i18next');
const { MainNavBars } = require('stremio/components');
const { booksCopy } = require('./booksCopy');
const styles = require('./Books.less');

const BooksLoading = () => {
    const { i18n } = useTranslation();
    const copy = booksCopy(i18n.language);
    return React.createElement(MainNavBars, { className: styles['books-route'], route: 'books' },
        <div className={styles['books']} dir={copy.direction} aria-busy={'true'}>
            <p role={'status'} aria-live={'polite'}>{copy.loading}</p>
        </div>
    );
};
module.exports = BooksLoading;
