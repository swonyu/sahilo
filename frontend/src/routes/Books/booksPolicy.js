const MAX_PDF_BYTES = 64 * 1024 * 1024;
const MAX_REVIEWED_PDF_BYTES = 96 * 1024 * 1024;
// The authenticated gateway owns exact edition/hash admission. This only bounds
// the client transfer for its reviewed archive DTO; device files stay at 64 MiB.
const bookPdfByteLimit = (book) => {
    if (!book?.file && ['doab', 'obp'].includes(book?.providerId) &&
        Number.isSafeInteger(book.bytes) && book.bytes > MAX_PDF_BYTES && book.bytes <= MAX_REVIEWED_PDF_BYTES &&
        book.pdfSource?.name === 'Open Book Publishers · Zenodo' &&
        typeof book.pdfSource.url === 'string' && !/\s/.test(book.pdfSource.url) &&
        /^https:\/\/zenodo\.org\/records\/[1-9]\d{0,14}$/.test(book.pdfSource?.url || '')) return book.bytes;
    const source = book?.pdfDeliverySource;
    // Nested bytes preserve older catalogue validators and bookmark identities.
    // Only the gateway's exact reviewed registry can actually admit the file.
    if (book?.providerId === 'doab' && book.publisher === 'Language Science Press' &&
        book.file === undefined && book.bytes === undefined && book.pdfSource === undefined && book.pdfArchive === undefined &&
        source && typeof source === 'object' && !Array.isArray(source) && source.name === 'Language Science Press · Zenodo' &&
        Number.isSafeInteger(source.bytes) && source.bytes > MAX_PDF_BYTES && source.bytes <= MAX_REVIEWED_PDF_BYTES &&
        typeof book.doi === 'string' && book.doi === book.doi.trim() && /^10\.5281\/zenodo\.[1-9]\d{0,14}$/.test(book.doi) &&
        source.url === `https://zenodo.org/records/${book.doi.slice('10.5281/zenodo.'.length)}`) return source.bytes;
    return MAX_PDF_BYTES;
};
const MAX_PAGES = 5000;
const MAX_CANVAS_PIXELS = 4000000;
const normalize = (value) => String(value || '').normalize('NFKC').toLocaleLowerCase().replace(/[\u064B-\u065F\u0670]/g, '');
const searchBooks = (books, query) => {
    const terms = normalize(query).trim().slice(0, 100).split(/\s+/).filter(Boolean);
    return books.filter((book) => terms.every((term) => normalize([book.title, book.authors, book.description, book.language].join(' ')).includes(term)));
};
const validLocalPdf = (file) => file && file.size > 0 && file.size <= MAX_PDF_BYTES && /\.pdf$/i.test(file.name);
const canvasScale = (width, height, desired) => Math.min(desired, Math.sqrt(MAX_CANVAS_PIXELS / (width * height)));
const validOpenLibraryRating = (rating) => rating === null || (rating && Number.isFinite(rating.average) && rating.average >= 1 && rating.average <= 5 &&
    Number.isSafeInteger(rating.count) && rating.count > 0 && rating.outOf === 5 && rating.source === 'Open Library');
const validOpenLibraryBook = (book) => {
    if (!book || book.providerId !== 'openlibrary' || typeof book.providerRecordId !== 'string' || !/^OL\d+W$/.test(book.providerRecordId) ||
        book.id !== `ol-${book.providerRecordId}` || typeof book.title !== 'string' || typeof book.authors !== 'string' || book.provider !== 'Open Library' || book.description !== '' ||
        book.format !== 'Catalogue' || book.accessType !== 'metadata_only' || book.downloadUrl !== null || book.license !== null ||
        book.sourceUrl !== `https://openlibrary.org/works/${book.providerRecordId}` || book.readUrl !== book.sourceUrl ||
        typeof book.language !== 'string' || typeof book.languageCode !== 'string' || !validOpenLibraryRating(book.rating)) return false;
    if (book.coverId !== null && (!Number.isSafeInteger(book.coverId) || book.coverId <= 0)) return false;
    if (book.coverEditionId !== null && (typeof book.coverEditionId !== 'string' || !/^OL\d+M$/.test(book.coverEditionId))) return false;
    return true;
};
const validRemoteBookResults = (value, limit = 20) => Array.isArray(value) && value.length <= limit && value.every((book) =>
    book && typeof book.id === 'string' && /^[-a-z0-9_]{1,120}$/i.test(book.id) && typeof book.title === 'string' &&
    typeof book.authors === 'string' && typeof book.provider === 'string' && typeof book.sourceUrl === 'string' &&
    (book.accessType === 'verified_pdf' || book.accessType === 'official_audio_page' || book.accessType === 'metadata_only') &&
    (book.providerId !== 'openlibrary' || validOpenLibraryBook(book)));
const validOpenLibraryTrending = (payload) => payload && ['ok', 'unavailable', 'disabled'].includes(payload.status) && payload.source === 'Open Library' &&
    payload.sourceUrl === 'https://openlibrary.org/trending/daily' && payload.period === 'daily' && typeof payload.stale === 'boolean' &&
    (payload.fetchedAt === null || (typeof payload.fetchedAt === 'string' && Number.isFinite(Date.parse(payload.fetchedAt)) && payload.fetchedAt.includes('T'))) &&
    Array.isArray(payload.results) && payload.results.length <= 12 && payload.results.every(validOpenLibraryBook) &&
    (payload.status !== 'disabled' || (payload.fetchedAt === null && payload.stale === false && payload.results.length === 0));
module.exports = { MAX_PDF_BYTES, bookPdfByteLimit, MAX_PAGES, MAX_CANVAS_PIXELS, searchBooks, validLocalPdf, canvasScale, validOpenLibraryRating, validOpenLibraryBook, validOpenLibraryTrending, validRemoteBookResults };
