// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Publisher artwork and strictly allowlisted catalogue images only.
const { ACO_NAME, safeAcoCover } = require('./booksAco');
const { illustrationFor } = require('../../common/artworkFallback');
const covers = Object.freeze({
    'obp-0225': { credit: 'Stephen Robertson · Open Book Publishers (2020). Design: Anna Gatti. Image: Katsushika Hokusai, public domain', imageSource: 'https://commons.wikimedia.org/wiki/File:A_merchant_making_up_the_account.jpg' },
    'obp-0177': { credit: 'John W. Wilson; Richard B. Primack · Open Book Publishers (2019). Photo and design: Anna Gatti' },
    'obp-0104': { credit: 'Mark McBride · Open Book Publishers (2017). Design: Heidi Coburn. Photo: Bartosz Dworski', imageSource: 'https://commons.wikimedia.org/wiki/File:Dolina_Baryczy_1.jpg', imageLicense: 'https://creativecommons.org/licenses/by-sa/3.0/', imageLicenseLabel: 'CC BY-SA 3.0' },
    'obp-0109': { credit: 'William J. Sutherland and editors · Open Book Publishers (2017). Design: Heidi Coburn. Photo: Ben Clough', imageSource: 'https://commons.wikimedia.org/wiki/File:Dwarf_cavendish_leaf_2.jpg', imageLicense: 'https://creativecommons.org/licenses/by-sa/3.0/', imageLicenseLabel: 'CC BY-SA 3.0' },
});
const safeDoabCover = (value) => {
    if (typeof value !== 'string' || value.length > 2048 || /[%\\]/.test(value)) return false;
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.search && !url.hash &&
            ['directory.doabooks.org', 'library.oapen.org'].includes(url.hostname) &&
            /^\/bitstream\/(?:[a-z0-9_.~-]+\/)*[a-z0-9_.~-]+\.(?:jpg|png)$/i.test(url.pathname);
    } catch (_) { return false; }
};
const { remoteSourcesAllowed } = require('../../common/remoteSources');
const bookCover = (book) => {
    if (!remoteSourcesAllowed('reading') && book?.providerId !== 'obp') return null;
    if (book?.id === 'orbit-the-last-wish-stok' && book.providerId === 'orbit') {
        return { credit: 'Open Library cover catalog', src: 'https://covers.openlibrary.org/b/isbn/9780316055086-M.jpg?default=false' };
    }
    if (book?.providerId === 'gutenberg' && /^pg-[1-9]\d{0,7}$/.test(book.id) && book.sourceUrl === `https://www.gutenberg.org/ebooks/${book.id.slice(3)}`) {
        const id = book.id.slice(3);
        return { credit: 'Project Gutenberg edition image · availability varies', src: `https://www.gutenberg.org/cache/epub/${id}/pg${id}.cover.medium.jpg` };
    }
    if (book?.providerId === 'aco' && safeAcoCover(book)) return { credit: ACO_NAME, src: book.coverUrl };
    if (book?.providerId === 'doab' && safeDoabCover(book.coverUrl)) {
        return { credit: 'DOAB / OAPEN', src: book.coverUrl };
    }
    if (book?.providerId === 'openlibrary' && Number.isSafeInteger(book.coverId) && book.coverId > 0) {
        return { credit: 'Open Library cover catalog', src: `https://covers.openlibrary.org/b/id/${book.coverId}-M.jpg?default=false` };
    }
    return book?.providerId === 'obp' && Object.hasOwn(covers, book.id) ? { ...covers[book.id], src: `/books-assets/covers/${book.id}.jpg` } : null;
};
module.exports = { bookCover, safeDoabCover, illustrationFor };
