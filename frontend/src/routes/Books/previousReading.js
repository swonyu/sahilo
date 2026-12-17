// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Older stores retain reader-specific positions. Resolve only the signed-in reader's records.
const { createClassicProgress } = require('./booksClassics');
const { createAcoProgress } = require('./booksAco');
const { bookEditionHref, validBrowseBook, readBrowseJson } = require('./booksBrowse');
const { validShelfId, shelfKind, recentHref } = require('./booksRecent');
const shelf = require('../ReadingTorrents/shelf');
const { peekWorkspaceAccess } = require('../../common/workspaceAccessRequest');
async function previousReading(identity, signal) {
    const currentOwner = () => peekWorkspaceAccess()?.accountId;
    if (!/^[a-f0-9]{64}$/.test(identity) || currentOwner() !== identity) return [];
    const opts = { storage: localStorage, owner: identity, currentOwner };
    const json = async (url) => {
        const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal });
        if (!response.ok) throw new Error();
        return readBrowseJson(response);
    };
    const classics = async () => {
        const records = createClassicProgress(opts).list().slice(0, 8);
        if (!records.length) return [];
        const editions = await json('/books/api/classics/editions');
        return records.flatMap((row) => {
            const book = editions.find((item) => item[row.mode] === row.edition && /^pg-[1-9]\d{0,7}$/.test(item.id));
            const audio = row.mode === 'audio';
            if (!book || typeof book.title !== 'string' || row.index >= (audio ? book.tracks : book.sections)) return [];
            return [{ title: book.title, kind: 'book', href: bookEditionHref(book.id, audio ? 'audio' : 'read'),
                detail: 'Book · ' + (audio ? 'Track ' : 'Section ') + (row.index + 1), updatedAt: 0 }];
        });
    };
    const scans = async () => {
        const records = createAcoProgress(opts).list().slice(0, 8);
        const items = await Promise.allSettled(records.map(async (row) => {
            const book = await json('/books/api/edition/' + encodeURIComponent(row.id));
            if (book.id !== row.id || !validBrowseBook(book)) throw new Error();
            return { title: book.title, kind: 'book', href: bookEditionHref(book.id, 'read'), updatedAt: 0, detail: 'Book · Last saved page ' + (row.index + 1) };
        }));
        return items.filter((item) => item.status === 'fulfilled').map((item) => item.value);
    };
    const files = async () => {
        const prefix = 'sahilo-reading:' + identity + ':';
        const positions = new Map();
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (!key?.startsWith(prefix) || !validShelfId(key.slice(prefix.length))) continue;
            const raw = localStorage.getItem(key);
            if (/^\d{1,5}$/.test(raw)) positions.set(key.slice(prefix.length), Number(raw) + 1);
        }
        if (!positions.size) return [];
        return (await shelf.list(identity)).filter((file) => positions.has(file.id) && /\.(cbz|epub)$/i.test(file.name)).slice(0, 8)
            .map((file) => { const kind = shelfKind(file.name, file.kind); return { title: file.name, kind,
                href: recentHref({ mode: 'file', id: file.id, kind }), updatedAt: 0,
                detail: (kind === 'manga' ? 'Manga' : 'Book') + ' · ' + (/\.epub$/i.test(file.name) ? 'Section ' : 'Page ') + positions.get(file.id) }; });
    };
    const all = await Promise.allSettled([classics(), scans(), files()]);
    return !signal.aborted && currentOwner() === identity ? all.flatMap((result) => result.status === 'fulfilled' ? result.value : []) : [];
}
module.exports = previousReading;
