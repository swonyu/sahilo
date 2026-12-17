// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// A small index for Home. The reader still owns and validates the actual saved position.
const { catalogueId, bookEditionHref } = require('./booksBrowse');
const { peekWorkspaceAccess } = require('../../common/workspaceAccessRequest');
const validShelfId = (id) => typeof id === 'string' && /^(?:local:[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|[\da-f]{40}:\d{1,5})$/i.test(id);
const shelfKind = (name, kind) => /\.cb[zr]$/i.test(name) || kind === 'manga' ? 'manga' : 'book';
const positionUnit = (book) => book.readerMode === 'audio' ? 'Track' : book.accessType === 'verified_text' || /\.epub$/i.test(book.title || '') ? 'Section' : 'Page';
const prefix = 'streamio-reading-recent-v1:';
const eventName = 'streamio:reading-recent';
function validEntry(entry) {
    return entry && ['book', 'manga'].includes(entry.kind) && ['Track', 'Page', 'Section'].includes(entry.unit) && (entry.mode === 'file' ? validShelfId(entry.id) : ['audio', 'read'].includes(entry.mode) && catalogueId(entry.id)) &&
        typeof entry.title === 'string' && entry.title.length > 0 && entry.title.length <= 300 &&
        Number.isSafeInteger(entry.page) && entry.page >= 1 && Number.isSafeInteger(entry.total) && entry.total >= entry.page &&
        Number.isSafeInteger(entry.updatedAt) && entry.updatedAt >= 0;
}
function readRecent(identity) {
    if (!/^[a-f0-9]{64}$/.test(identity) || peekWorkspaceAccess()?.accountId !== identity) return [];
    try {
        const raw = localStorage.getItem(prefix + identity);
        if (!raw || raw.length > 50000) return [];
        const rows = JSON.parse(raw);
        return Array.isArray(rows) ? rows.slice(0, 32).filter(validEntry) : [];
    } catch { return []; }
}
function updateRecent(identity, book, page, total, remove = false) {
    if (!/^[a-f0-9]{64}$/.test(identity) || peekWorkspaceAccess()?.accountId !== identity) return;
    const mode = validShelfId(book.id) ? 'file' : book.readerMode === 'audio' ? 'audio' : 'read';
    const entry = { id: book.id, mode, title: String(book.title || '').slice(0, 300), kind: shelfKind(book.title, book.kind), unit: positionUnit(book), page, total, updatedAt: Date.now() };
    if (!validEntry(entry)) return;
    try {
        const rows = readRecent(identity);
        const matches = (row) => row.id === entry.id && row.mode === entry.mode;
        if (remove && !rows.some(matches)) return;
        if (!remove && rows[0] && matches(rows[0]) && rows[0].page === page && rows[0].total === total && entry.updatedAt - rows[0].updatedAt < 60000) return;
        const rest = rows.filter((row) => !matches(row));
        localStorage.setItem(prefix + identity, JSON.stringify((remove ? rest : [entry, ...rest]).slice(0, 32)));
        window.dispatchEvent(new Event(eventName));
    } catch { /* Existing reader progress remains available when storage is full. */ }
}
const recentHref = (row) => row.mode === 'file' ? (row.kind === 'manga' ? '#/manga?' : '#/books?') + new URLSearchParams({ file: row.id }) : bookEditionHref(row.id, row.mode);
module.exports = { shelfKind, validShelfId, readRecent, updateRecent, recentHref, eventName };
