// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const ACO_NAME = 'Arabic Collections Online';
const ACO_ABOUT = 'https://aco.dlib.nyu.edu/about';
const ACO_MANIFEST_TIMEOUT_MS = 12000;
const ACO_VIEWER = 'https://sites.dlib.nyu.edu/viewer';
const ACO_MAX_PAGES = 4000;
const ACO_ZOOMS = [100, 125, 150, 200];
const ACO_PROGRESS_KEY = 'streamio-aco-progress-v1';
const ACO_LANGUAGES = Object.freeze({ ar: 'Arabic', en: 'English', fa: 'Persian', fr: 'French', ur: 'Urdu', aa: 'Afar', egy: 'Ancient Egyptian', und: 'Not specified' });
const isHash = (value) => typeof value === 'string' && value.length === 64 && /^[a-f0-9]{64}$/.test(value);
const missing = (value) => value === undefined || value === null;
const boundedText = (value, limit, required = false) => typeof value === 'string' && value.length <= limit && (!required || value.trim().length > 0);
const identifierFor = (id) => {
    if (!boundedText(id, 96, true)) return null;
    const match = /^aco-([A-Za-z0-9]+_aco\d{6})$/.exec(id);
    return match?.[0] === id ? match[1] : null;
};
const acoImageUrl = (identifier, page, size) => `${ACO_VIEWER}/api/image/books/${identifier}/${page}/full/!${size},${size}/0/default.jpg`;
const acoSourceUrl = (identifier) => `${ACO_VIEWER}/books/${identifier}/1`;
const safeAcoCover = (book) => {
    const identifier = identifierFor(book?.id);
    return Boolean(identifier && book.coverUrl === acoImageUrl(identifier, 1, 400));
};

function validAcoBook(book) {
    const identifier = identifierFor(book?.id);
    return Boolean(identifier && book.providerId === 'aco' && book.provider === ACO_NAME &&
        boundedText(book.title, 1000, true) && boundedText(book.authors, 2000) && boundedText(book.description, 12000) &&
        boundedText(book.rightsNote, 4000, true) && (missing(book.volumeLabel) || boundedText(book.volumeLabel, 160)) &&
        Object.hasOwn(ACO_LANGUAGES, book.languageCode) && book.language === ACO_LANGUAGES[book.languageCode] &&
        book.accessType === 'public_scan' && book.availability === 'source_listed_scan' && book.format === 'Scan' &&
        book.readUrl === `/books/api/aco/${book.id}/manifest` && book.downloadUrl === null &&
        book.sourceUrl === acoSourceUrl(identifier) && safeAcoCover(book) &&
        book.license?.label === 'Public domain assessment by source' && book.license?.url === ACO_ABOUT &&
        (missing(book.publisher) || boundedText(book.publisher, 1000)) &&
        (missing(book.year) || boundedText(book.year, 80) || Number.isInteger(book.year) && book.year >= 0 && book.year <= 3000) &&
        (missing(book.partner) || boundedText(book.partner, 1000)) &&
        (missing(book.alternateTitles) || Array.isArray(book.alternateTitles) && book.alternateTitles.length <= 16 &&
            book.alternateTitles.every((title) => boundedText(title, 1000))));
}

const validAcoSnapshot = (value) => Boolean(value && value.source === ACO_NAME &&
    boundedText(value.fetchedAt, 80, true) && Number.isFinite(Date.parse(value.fetchedAt)) &&
    boundedText(value.metadataNote, 2000, true) && boundedText(value.contentChecks, 500, true));

const validManifestAuthors = (value) => boundedText(value, 2000) || Array.isArray(value) &&
    value.length <= 12 && value.every((author) => boundedText(author, 240, true));

function parseAcoManifest(value, book) {
    if (!validAcoBook(book) || !value || value.id !== book.id || !isHash(value.editionVersion) ||
        !boundedText(value.title, 1000, true) || !validManifestAuthors(value.authors) ||
        !boundedText(value.language, 200, true) || !boundedText(value.rightsNote, 4000, true) ||
        value.sourceUrl !== book.sourceUrl || !['rtl', 'ltr'].includes(value.direction) ||
        !Number.isInteger(value.pageCount) || value.pageCount < 1 || value.pageCount > ACO_MAX_PAGES ||
        !Array.isArray(value.pages) || value.pages.length !== value.pageCount) return null;

    const identifier = identifierFor(book.id);
    const seen = new Set();
    const pages = [];
    for (const item of value.pages) {
        if (!item || !boundedText(item.url, 250, true) || !boundedText(item.label, 200) ||
            !(item.width === 0 && item.height === 0 ||
                [item.width, item.height].every((size) => Number.isInteger(size) && size > 0 && size <= 50000))) return null;
        const match = /\/books\/[^/]+\/([1-9]\d*)\/full\//.exec(item.url);
        if (!match) return null;
        const url = acoImageUrl(identifier, match[1], 1600);
        if (item.url !== url || seen.has(url)) return null;
        seen.add(url);
        pages.push({ url, width: item.width, height: item.height, label: item.label });
    }
    return { id: value.id, editionVersion: value.editionVersion, pageCount: value.pageCount, direction: value.direction, pages, rightsNote: value.rightsNote };
}

function createAcoProgress({ storage, owner, currentOwner }) {
    const checkOwner = () => {
        if (!isHash(owner) || currentOwner() !== owner) throw new Error('progress_account_changed');
    };
    const isValid = (item) => item && isHash(item.owner) && identifierFor(item.id) && isHash(item.edition) &&
        Number.isInteger(item.index) && item.index >= 0 && item.index < ACO_MAX_PAGES &&
        Number.isFinite(item.scrollTop) && item.scrollTop >= 0 && item.scrollTop <= 1000000 && ACO_ZOOMS.includes(item.zoom);
    const matches = (item, id, edition) => item.owner === owner && item.id === id && item.edition === edition;
    const read = () => {
        checkOwner();
        const raw = storage.getItem(ACO_PROGRESS_KEY);
        if (raw === null) return [];
        if (raw.length > 65536) throw new Error('progress_invalid');
        const records = JSON.parse(raw);
        if (!Array.isArray(records) || records.length > 100 || !records.every(isValid)) throw new Error('progress_invalid');
        return records;
    };
    return {
        list() { return read().filter((item) => item.owner === owner).reverse(); },
        load(id, edition) {
            return read().reverse().find((item) => matches(item, id, edition)) || null;
        },
        save(id, edition, index, scrollTop, zoom) {
            const item = { owner, id, edition, index, scrollTop, zoom };
            if (!isValid(item)) throw new Error('progress_invalid');
            const records = read().filter((value) => !matches(value, id, edition));
            checkOwner();
            storage.setItem(ACO_PROGRESS_KEY, JSON.stringify([...records, item].slice(-100)));
        },
    };
}
module.exports = { ACO_NAME, ACO_ABOUT, ACO_ZOOMS, ACO_PROGRESS_KEY, ACO_MANIFEST_TIMEOUT_MS, safeAcoCover, validAcoBook, validAcoSnapshot, parseAcoManifest, createAcoProgress };
