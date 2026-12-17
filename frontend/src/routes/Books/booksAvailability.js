// Streamio Books additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const { MAX_PDF_BYTES, bookPdfByteLimit } = require('./booksPolicy');

const retrySeconds = (value, now = Date.now()) => {
    const seconds = /^\d+$/.test(value || '') ? Number(value) : Math.ceil((Date.parse(value || '') - now) / 1000);
    return Math.min(86400, Math.max(1, Number.isFinite(seconds) ? seconds : 60));
};
const pdfHttpError = (response, message) => {
    const error = new Error(message);
    error.status = response.status;
    if ([429, 503].includes(response.status)) error.retryAfterSeconds = retrySeconds(response.headers.get('retry-after'));
    return error;
};

// Prepare a source-listed PDF once before PDF.js starts concurrent page ranges.
// Only the same-origin gateway receives this request; it owns provider throttling.
async function preparePdf(book, { signal, fetchImpl = fetch } = {}) {
    if (!/^(?:obp-\d{4}|doab-[a-z0-9_.-]{1,115}|openintro-os4-screenreader)$/.test(book.id || '')) throw new Error('invalid_book');
    const response = await fetchImpl(`/books/api/pdf/${encodeURIComponent(book.id)}`, {
        method: 'HEAD', credentials: 'same-origin', cache: 'no-store', signal,
    });
    if (response.status !== 200) throw pdfHttpError(response, 'pdf_unavailable');
    const bytes = Number(response.headers.get('content-length'));
    const maximum = bookPdfByteLimit(book);
    if (!/^application\/pdf(?:\s*;|$)/i.test(response.headers.get('content-type') || '') ||
        !Number.isSafeInteger(bytes) || bytes < 5 || bytes > maximum ||
        (maximum > MAX_PDF_BYTES && bytes !== maximum)) throw new Error('invalid_pdf_response');
    return bytes;
}
module.exports = { preparePdf, retrySeconds, pdfHttpError };
