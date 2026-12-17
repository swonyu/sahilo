// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const HEX = /^[a-f0-9]{64}$/;
const text = (value, max, required = true) => typeof value === 'string' && value.length <= max && (!required || value.trim().length > 0);
const safeAudio = (value) => typeof value === 'string' && /^https:\/\/archive\.org\/download\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.()-]+\.mp3$/.test(value);
const validClassicBook = (book) => Boolean(book && /^pg-[1-9]\d{0,7}$/.test(book.id) && book.providerId === 'gutenberg' &&
    book.provider === 'Project Gutenberg' && book.accessType === 'verified_text' && book.format === 'Text' &&
    text(book.title, 1000) && text(book.authors, 2000) && text(book.description, 12000, false) && text(book.translators, 2000, false) &&
    book.language === 'English' && book.languageCode === 'en' && ['philosophy', 'science-fiction'].includes(book.genre) &&
    book.sourceUrl === `https://www.gutenberg.org/ebooks/${book.id.slice(3)}` && book.readUrl === `/books/api/classics/${book.id}/text` &&
    (book.listenUrl === null || book.listenUrl === `/books/api/classics/${book.id}/audio`) && book.downloadUrl === null &&
    HEX.test(book.editionVersion) && Number.isInteger(book.pageCount) && book.pageCount >= 1 && book.pageCount <= 9999 &&
    text(book.rightsNote, 4000) && text(book.license?.label, 500) && book.license?.url === 'https://www.gutenberg.org/policy/license.html' &&
    Number.isSafeInteger(book.downloads) && book.downloads >= 0 && Number.isFinite(Date.parse(book.popularityAt)));
const validShelves = (value) => Boolean(value && value.source === 'Project Gutenberg' && Number.isFinite(Date.parse(value.fetchedAt)) &&
    text(value.popularityBasis, 2000) && Array.isArray(value.rows) && value.rows.length <= 4 &&
    new Set(value.rows.map((row) => row.id)).size === value.rows.length && value.rows.every((row) =>
    ['popular', 'philosophy', 'science-fiction', 'audio'].includes(row.id) && Array.isArray(row.books) && row.books.length > 0 && row.books.length <= 10 &&
        new Set(row.books.map((book) => book.id)).size === row.books.length && row.books.every(validClassicBook) &&
        (row.id !== 'audio' || row.books.every((book) => book.listenUrl))));
const validClassicPage = (value, book, page) => Boolean(value && value.id === book.id && value.editionVersion === book.editionVersion &&
    value.pageCount === book.pageCount && value.page === page && text(value.text, 7100));
const validClassicAudio = (value, book) => Boolean(value && value.id === book.id && value.editionVersion === book.editionVersion &&
    HEX.test(value.version) && /^\d{1,9}$/.test(value.recordingId) && /^https:\/\/librivox\.org\/[a-z0-9_-]+\/$/.test(value.sourceUrl) &&
    text(value.duration, 30) && value.license?.url === 'https://librivox.org/pages/public-domain/' &&
    Array.isArray(value.tracks) && value.tracks.length > 0 && value.tracks.length <= 300 &&
    new Set(value.tracks.map((track) => track.id)).size === value.tracks.length && value.tracks.every((track) =>
    /^\d{1,9}$/.test(track.id) && text(track.title, 1000) && text(track.readers, 2000, false) && safeAudio(track.url) &&
        Number.isInteger(track.seconds) && track.seconds > 0 && track.seconds <= 86400));

const KEY = 'streamio-classics-progress-v1';
function createClassicProgress({ storage, owner, currentOwner }) {
    const check = () => { if (!HEX.test(owner) || currentOwner() !== owner) throw new Error('account_changed'); };
    const valid = (item) => item && HEX.test(item.owner) && HEX.test(item.edition) && ['text', 'audio'].includes(item.mode) &&
        Number.isInteger(item.index) && item.index >= 0 && item.index < 10000 && Number.isFinite(item.position) && item.position >= 0 && item.position <= 1000000;
    const read = () => {
        check(); const raw = storage.getItem(KEY);
        if (raw === null) return [];
        if (raw.length > 65536) throw new Error('invalid_progress');
        const records = JSON.parse(raw);
        if (!Array.isArray(records) || records.length > 100 || !records.every(valid)) throw new Error('invalid_progress');
        return records;
    };
    return {
        list() { return read().filter((item) => item.owner === owner).reverse(); },
        load(edition, mode) { check(); return read().find((item) => item.owner === owner && item.edition === edition && item.mode === mode) || null; },
        save(edition, mode, index, position) {
            const item = { owner, edition, mode, index, position };
            if (!valid(item)) throw new Error('invalid_progress');
            const records = read().filter((value) => value.owner !== owner || value.edition !== edition || value.mode !== mode);
            check(); storage.setItem(KEY, JSON.stringify([...records, item].slice(-100)));
        },
    };
}
module.exports = { validClassicBook, validShelves, validClassicPage, validClassicAudio, safeAudio, createClassicProgress, CLASSIC_PROGRESS_KEY: KEY };
