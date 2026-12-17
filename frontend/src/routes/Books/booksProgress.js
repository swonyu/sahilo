// Streamio Books additions, 2026. GPL-2.0; see frontend/LICENSE.md.

const { MAX_PDF_BYTES, bookPdfByteLimit, MAX_PAGES } = require('./booksPolicy');
const STORAGE_KEY = 'streamio-books-progress-v1';
const MAX_RECORDS = 100;
const MAX_STORAGE_CHARS = 65536;
const HEX = /^[a-f0-9]{64}$/;
const fields = ['owner', 'id', 'page', 'pageCount', 'completed', 'updatedAt'];
const validCount = (value) => Number.isInteger(value) && value >= 1 && value <= MAX_PAGES;
const validRecord = (value) => value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every((key) => Object.hasOwn(value, key)) &&
    typeof value.owner === 'string' && HEX.test(value.owner) && typeof value.id === 'string' && HEX.test(value.id) && validCount(value.pageCount) &&
    Number.isInteger(value.page) && value.page >= 1 && value.page <= value.pageCount &&
    typeof value.completed === 'boolean' && Number.isSafeInteger(value.updatedAt) && value.updatedAt >= 0;

async function digest(bytes, cryptoImpl = globalThis.crypto) {
    if (!cryptoImpl?.subtle) throw new Error('progress_unavailable');
    return Array.from(new Uint8Array(await cryptoImpl.subtle.digest('SHA-256', bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
async function localDocumentId(bytes, cryptoImpl) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > MAX_PDF_BYTES) throw new Error('invalid_pdf_size');
    // Hash before PDF.js transfers (and detaches) the input buffer. No filename or bytes are stored.
    return digest(new TextEncoder().encode(JSON.stringify(['local', await digest(bytes, cryptoImpl)])), cryptoImpl);
}
async function curatedDocumentId(book, document, cryptoImpl) {
    const fingerprint = document.fingerprints?.[0];
    if (typeof fingerprint !== 'string' || !/^[a-f0-9]{16,128}$/i.test(fingerprint) || !validCount(document.numPages)) throw new Error('progress_unavailable');
    const source = [book.providerId || book.provider, book.id, book.sourceUrl];
    if (source.some((value) => typeof value !== 'string' || !value.length || value.length > 2048)) throw new Error('progress_unavailable');
    // PDF.js IDs can be retained when a publisher replaces content. This is a bounded
    // source/edition hint, NOT a full-content checksum. Preserve range loading.
    if (book.editionVersion !== undefined && (typeof book.editionVersion !== 'string' || book.editionVersion.length > 256)) throw new Error('progress_unavailable');
    const version = book.editionVersion ?? null;
    const bytes = Number.isSafeInteger(book.bytes) && book.bytes > 0 && book.bytes <= bookPdfByteLimit(book) ? book.bytes : null;
    return digest(new TextEncoder().encode(JSON.stringify(['curated', ...source, version, bytes, fingerprint, document.numPages])), cryptoImpl);
}
function createProgressStore({ storage, owner, currentOwner, now = Date.now }) {
    function checkOwner() {
        if (!HEX.test(owner) || currentOwner() !== owner) throw new Error('progress_account_changed');
    }
    function read() {
        checkOwner();
        const raw = storage.getItem(STORAGE_KEY);
        if (raw === null) return [];
        if (raw.length > MAX_STORAGE_CHARS) throw new Error('progress_invalid');
        const value = JSON.parse(raw);
        if (!value || value.version !== 1 || Object.keys(value).length !== 2 || !Array.isArray(value.records) || value.records.length > MAX_RECORDS || !value.records.every(validRecord)) throw new Error('progress_invalid');
        const keys = new Set(value.records.map((record) => record.owner + record.id));
        if (keys.size !== value.records.length) throw new Error('progress_invalid');
        return value.records;
    }
    function write(records) {
        checkOwner();
        const raw = JSON.stringify({ version: 1, records });
        if (raw.length > MAX_STORAGE_CHARS) throw new Error('progress_invalid');
        storage.setItem(STORAGE_KEY, raw);
    }
    return {
        load(id, pageCount) {
            if (!HEX.test(id) || !validCount(pageCount)) throw new Error('progress_invalid');
            return read().find((record) => record.owner === owner && record.id === id && record.pageCount === pageCount) || null;
        },
        save(id, page, pageCount, completed) {
            const record = { owner, id, page, pageCount, completed, updatedAt: now() };
            if (!validRecord(record)) throw new Error('progress_invalid');
            // Update order, not the clock or maximum page, determines eviction and backwards reading.
            const records = read().filter((item) => item.owner !== owner || item.id !== id);
            records.push(record);
            write(records.slice(-MAX_RECORDS));
            return record;
        },
        clear(id) {
            if (!HEX.test(id)) throw new Error('progress_invalid');
            write(read().filter((record) => record.owner !== owner || record.id !== id));
        },
    };
}
module.exports = { STORAGE_KEY, MAX_RECORDS, MAX_STORAGE_CHARS, localDocumentId, curatedDocumentId, createProgressStore };
