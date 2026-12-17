// Streamio Books additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const STORAGE_PREFIX = 'streamio-publisher-preview:v1:';
const MAX_SAVED_PREVIEWS = 50;

function normalizeIsbn(value) {
    if (typeof value !== 'string') return '';
    return value.replace(/[\s-]/g, '').toUpperCase();
}

function isValidIsbn(value) {
    const isbn = normalizeIsbn(value);
    if (/^\d{9}[\dX]$/.test(isbn)) {
        return isbn.split('').reduce((sum, digit, index) => sum + (digit === 'X' ? 10 : Number(digit)) * (10 - index), 0) % 11 === 0;
    }
    if (!/^\d{13}$/.test(isbn)) return false;
    return isbn.split('').reduce((sum, digit, index) => sum + Number(digit) * (index % 2 ? 3 : 1), 0) % 10 === 0;
}

function validPage(value) {
    return Number.isInteger(value) && value >= 1 && value <= 9999;
}

function storageKey(identity) {
    return typeof identity === 'string' && /^[a-f0-9]{64}$/.test(identity)
        ? `${STORAGE_PREFIX}${identity}` : null;
}

function readEntries(storage, identity) {
    const key = storageKey(identity);
    if (!key || !storage || typeof storage.getItem !== 'function') return [];
    try {
        const value = JSON.parse(storage.getItem(key) || '[]');
        if (!Array.isArray(value)) return [];
        const seen = new Set();
        return value.filter((entry) => {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
            const isbn = normalizeIsbn(entry.isbn);
            if (!isValidIsbn(isbn) || !validPage(entry.page) || seen.has(isbn)) return false;
            seen.add(isbn);
            return true;
        }).slice(0, MAX_SAVED_PREVIEWS);
    } catch { return []; }
}

function savedPreviewPage(storage, identity, isbn) {
    const normalized = normalizeIsbn(isbn);
    return readEntries(storage, identity).find((entry) => entry.isbn === normalized)?.page || 1;
}

function savePreviewPage(storage, identity, isbn, page) {
    const key = storageKey(identity);
    const normalized = normalizeIsbn(isbn);
    if (!key || !storage || typeof storage.setItem !== 'function' || !isValidIsbn(normalized) || !validPage(page)) return false;
    const entries = [{ isbn: normalized, page }, ...readEntries(storage, identity).filter((entry) => entry.isbn !== normalized)]
        .slice(0, MAX_SAVED_PREVIEWS);
    try {
        storage.setItem(key, JSON.stringify(entries));
        return true;
    } catch { return false; }
}

function clearPreviewPage(storage, identity, isbn) {
    const key = storageKey(identity);
    const normalized = normalizeIsbn(isbn);
    if (!key || !storage || typeof storage.setItem !== 'function' || !isValidIsbn(normalized)) return false;
    const entries = readEntries(storage, identity).filter((entry) => entry.isbn !== normalized);
    try {
        storage.setItem(key, JSON.stringify(entries));
        return true;
    } catch { return false; }
}

module.exports = { MAX_SAVED_PREVIEWS, normalizeIsbn, isValidIsbn, validPage, storageKey, savedPreviewPage, savePreviewPage, clearPreviewPage };
