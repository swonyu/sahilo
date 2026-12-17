// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const { booksSearchKey, startBooksSearchRequest } = require('./booksSearch');
const { safeDoabCover } = require('./booksCovers');
const { validClassicBook } = require('./booksClassics');
const { validAcoBook } = require('./booksAco');
const { bookPdfByteLimit, MAX_PDF_BYTES } = require('./booksPolicy');
const PAGE_SIZE = 24;
const lastWishId = 'orbit-the-last-wish-stok';
const isLastWish = (book) => book?.id === lastWishId && book.providerId === 'orbit' && book.sourceUrl === 'https://www.hachettebookgroup.com/titles/andrzej-sapkowski/the-last-wish/9780316055086/';
const boundedText = (value, limit, empty = true) => typeof value === 'string' && value.length <= limit && (empty || value.trim().length > 0);
const safeHttps = (value) => {
    if (!boundedText(value, 2048, false)) return false;
    try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password && !url.port; } catch (_) { return false; }
};
const validBrowseBook = (book) => {
    if (isLastWish(book)) return book.title === 'The Last Wish' && book.authors === 'Andrzej Sapkowski' &&
        book.provider === 'Orbit' && book.languageCode === 'en' && book.format === 'PDF' && book.accessType === 'metadata_only' &&
        book.readUrl === null && book.downloadUrl === null && Object.keys(book).every((key) =>
        ['id', 'title', 'authors', 'alternateTitles', 'language', 'languageCode', 'format', 'providerId', 'provider', 'description', 'sourceUrl',
            'rightsNote', 'accessType', 'availability', 'availabilityScore', 'readUrl', 'downloadUrl'].includes(key));
    const deliverySource = book?.pdfDeliverySource;
    if (deliverySource !== undefined) {
        if (book.providerId !== 'doab' || book.pdfSource !== undefined || book.pdfArchive !== undefined ||
            !deliverySource || typeof deliverySource !== 'object' || Array.isArray(deliverySource) ||
            !boundedText(deliverySource.url, 2048, false) || deliverySource.url !== deliverySource.url.trim()) return false;
        // Display provenance only: the gateway registry binds each actual file,
        // edition and checksum. Do not freeze future reviewed IDs into clients.
        const africanMinds = book.publisher === 'African Minds' && deliverySource.name === 'African Minds' &&
            /^https:\/\/www\.africanminds\.co\.za\/[a-z0-9_-]+\/$/.test(deliverySource.url);
        const firenze = book.publisher === 'Firenze University Press' && deliverySource.name === 'Firenze University Press' &&
            typeof book.doi === 'string' && book.doi === book.doi.trim() && /^10\.36253\/[0-9][0-9.-]{0,80}$/.test(book.doi) &&
            /^https:\/\/books\.fupress\.com\/catalogue\/[a-z0-9-]+\/[1-9]\d{0,14}$/.test(deliverySource.url);
        const languageSciencePress = book.publisher === 'Language Science Press' && deliverySource.name === 'Language Science Press · Zenodo' &&
            typeof book.doi === 'string' && book.doi === book.doi.trim() && /^10\.5281\/zenodo\.[1-9]\d{0,14}$/.test(book.doi) &&
            deliverySource.url === `https://zenodo.org/records/${book.doi.slice('10.5281/zenodo.'.length)}`;
        const institutional = book.publisher === '' && deliverySource.name === 'Faculty of Artes Liberales, University of Warsaw · Zenodo' &&
            typeof book.doi === 'string' && /^10\.5281\/zenodo\.[1-9]\d{0,14}$/.test(book.doi) &&
            deliverySource.url === `https://zenodo.org/records/${book.doi.slice('10.5281/zenodo.'.length)}` &&
            book.license?.label === 'CC BY-NC-ND 4.0' && book.license.url === 'https://creativecommons.org/licenses/by-nc-nd/4.0/' &&
            book.catalogueLicense?.label === 'CC BY 4.0' && book.catalogueLicense.url === 'https://creativecommons.org/licenses/by/4.0/';
        if (!africanMinds && !firenze && !languageSciencePress && !institutional) return false;
        if (deliverySource.bytes !== undefined && (!languageSciencePress ||
            !Number.isSafeInteger(deliverySource.bytes) || deliverySource.bytes <= MAX_PDF_BYTES ||
            bookPdfByteLimit(book) !== deliverySource.bytes)) return false;
    }
    // The gateway owns edition-specific rights decisions; validate the unavailable DTO shape.
    if (book?.readingRestriction !== undefined && (book.providerId !== 'doab' || book.readingRestriction !== 'rights_conflict' ||
        book.license?.label !== 'Licence requires confirmation' || book.coverUrl !== null || !boundedText(book.rightsNote, 4000, false))) return false;
    if (book?.pdfArchive !== undefined && (book.providerId !== 'doab' ||
        book.pdfSource !== undefined || !book.pdfArchive || typeof book.pdfArchive !== 'object' || Array.isArray(book.pdfArchive) ||
        !(book.id === 'doab-20.500.12854-183630' && book.pdfArchive.name === 'Language Science Press · Zenodo' &&
            book.pdfArchive.url === 'https://zenodo.org/records/19091196' ||
            book.id === 'doab-20.500.12854-34020' && book.pdfArchive.name === 'African Minds · Zenodo' &&
            book.pdfArchive.url === 'https://zenodo.org/records/2668475'))) return false;
    if (book?.providerId === 'gutenberg') return validClassicBook(book);
    if (book?.providerId === 'aco') return validAcoBook(book);
    if (book?.bytes !== undefined && (!Number.isSafeInteger(book.bytes) || book.bytes < 5 || book.bytes > bookPdfByteLimit(book))) return false;
    if (book?.pdfSource !== undefined && (!['doab', 'obp'].includes(book.providerId) ||
        book.pdfSource?.name !== 'Open Book Publishers · Zenodo' ||
        !/^https:\/\/zenodo\.org\/records\/[1-9]\d{0,14}$/.test(book.pdfSource?.url || ''))) return false;
    if (!book || !boundedText(book.id, 120, false) || !/^(?:(obp|doab)-[a-z0-9_.-]+|openintro-os4-screenreader)$/i.test(book.id) ||
        !boundedText(book.title, 1000, false) || !boundedText(book.authors, 2000) || !boundedText(book.description, 12000) ||
        !boundedText(book.language, 200) || !boundedText(book.languageCode, 40) || !boundedText(book.provider, 200, false) ||
        !boundedText(book.rightsNote, 4000) || book.format !== 'PDF' || !safeHttps(book.sourceUrl) ||
        !boundedText(book.license?.label, 500, false) || !safeHttps(book.license?.url)) return false;
    if (book.providerId === 'obp' && book.accessType === 'metadata_only') return book.id === 'obp-0109' &&
        book.availability === 'source_unverified' && book.readUrl === null && book.downloadUrl === null && book.pdfSource === undefined &&
        book.sourceUrl === 'https://www.openbookpublishers.com/books/10.11647/obp.0109';
    if (book.readUrl !== `/books/api/pdf/${book.id}` || book.downloadUrl !== `${book.readUrl}?download=1`) return false;
    if (book.providerId === 'openintro') return book.id === 'openintro-os4-screenreader' &&
        book.provider === 'OpenIntro' && book.sourceUrl === 'https://www.openintro.org/book/os/' &&
        book.accessType === 'verified_pdf' && book.availability === 'verified_pdf' && book.languageCode === 'en' &&
        book.editionVersion === 'fourth-edition-screenreader-2022-10-21' && book.bytes === 20947445 && book.pageCount === 465 &&
        book.license.label === 'CC BY-SA 3.0 Unported' && book.license.url === 'https://creativecommons.org/licenses/by-sa/3.0/';
    if (book.providerId === 'obp') return book.id.startsWith('obp-') && book.accessType === 'verified_pdf' &&
        new URL(book.sourceUrl).hostname === 'www.openbookpublishers.com';
    if (book.providerId !== 'doab' || !book.id.startsWith('doab-') || book.accessType !== 'open_access_pdf' ||
        book.provider !== 'Directory of Open Access Books' || !boundedText(book.publisher, 1000) ||
        !(book.year === null || boundedText(book.year, 20) || (Number.isInteger(book.year) && book.year >= 0 && book.year <= 3000)) ||
        !(book.coverUrl === null || safeDoabCover(book.coverUrl))) return false;
    const url = new URL(book.sourceUrl);
    return url.hostname === 'directory.doabooks.org' && /^\/handle\/[^/?#]+\/[^/?#]+$/.test(url.pathname) && !url.search && !url.hash;
};
const validBrowsePayload = (data) => data && Array.isArray(data.books) && data.books.length <= PAGE_SIZE && data.books.every(validBrowseBook) &&
    new Set(data.books.map((book) => book.id)).size === data.books.length &&
    Number.isSafeInteger(data.total) && data.total >= 0 && data.total <= 1000000 && Number.isSafeInteger(data.catalogTotal) && data.catalogTotal >= data.total && data.catalogTotal <= 1000000 &&
    data.pageSize === PAGE_SIZE && Number.isSafeInteger(data.page) && data.page >= 1 && Number.isSafeInteger(data.pages) && data.pages === Math.ceil(data.total / PAGE_SIZE) &&
    data.page <= Math.max(1, data.pages) && data.books.length === Math.min(PAGE_SIZE, Math.max(0, data.total - (data.page - 1) * PAGE_SIZE)) &&
    ['obp', 'doab'].every((source) => Number.isSafeInteger(data.sourceCounts?.[source]) && data.sourceCounts[source] >= 0) &&
    ['gutenberg', 'aco'].every((source) => Number.isSafeInteger(data.sourceCounts[source] ?? 0) && (data.sourceCounts[source] ?? 0) >= 0) &&
    [0, 1].includes(data.sourceCounts.openintro ?? 0) && [0, 1].includes(data.sourceCounts.orbit ?? 0) &&
    data.sourceCounts.obp + data.sourceCounts.doab + (data.sourceCounts.gutenberg ?? 0) + (data.sourceCounts.aco ?? 0) + (data.sourceCounts.openintro ?? 0) + (data.sourceCounts.orbit ?? 0) === data.catalogTotal && data.snapshot?.source === 'DOAB' &&
    boundedText(data.snapshot.fetchedAt, 80, false) && Number.isFinite(Date.parse(data.snapshot.fetchedAt)) &&
    boundedText(data.snapshot.metadataLicense?.label, 200, false) && safeHttps(data.snapshot.metadataLicense?.url);
const browseKey = (options) => `${booksSearchKey(options)}:${options.page || 1}`;
const browseUrl = ({ query = '', field = 'title', language = 'all', format = 'all', source = 'all', page = 1 }) =>
    `/books/api/browse?${new URLSearchParams({ q: query.trim().slice(0, 80), field, language, format, source, page: String(page) })}`;
const MAX_BROWSE_BYTES = 768 * 1024;
const readBrowseJson = async (response) => {
    if (Number(response.headers.get('content-length')) > MAX_BROWSE_BYTES) throw new Error('catalog_oversized');
    if (!response.body?.getReader) throw new Error('catalog_body_unavailable');
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let size = 0, text = '';
    try {
        for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            size += chunk.value.byteLength;
            if (size > MAX_BROWSE_BYTES) { await reader.cancel(); throw new Error('catalog_oversized'); }
            text += decoder.decode(chunk.value, { stream: true });
        }
        return JSON.parse(text + decoder.decode());
    } finally { reader.releaseLock(); }
};
const startBrowseRequest = (options, requestOptions) => {
    const fetcher = requestOptions?.fetchImpl || fetch;
    const request = startBooksSearchRequest(browseUrl(options), { ...requestOptions, readJson: readBrowseJson,
        fetchImpl: (url, init) => fetcher(url, { ...init, headers: { ...init.headers, 'X-Streamio-Book-Sources': 'openintro', 'X-Streamio-Catalogue-Editions': '1' } }),
    });
    return { ...request, promise: request.promise.then((data) => {
        if (data === null) return null;
        if (!validBrowsePayload(data)) throw new Error('catalog_invalid');
        return data;
    }) };
};
const bookEditionHref = (id, mode) => '#/books?' + new URLSearchParams({ edition: id, ...(mode ? { mode } : {}) });
const catalogueId = (id) => id === lastWishId || (typeof id === 'string' && /^(?:obp-|doab-|aco-|pg-|openintro-)[a-z0-9_.-]{1,113}$/i.test(id));
const canReadEdition = (book) => !book.readingRestriction && ['verified_text', 'public_scan', 'verified_pdf', 'open_access_pdf'].includes(book.accessType);
module.exports = { bookEditionHref, catalogueId, canReadEdition, isLastWish, PAGE_SIZE, browseKey, browseUrl, validBrowseBook, validBrowsePayload, startBrowseRequest, readBrowseJson, MAX_BROWSE_BYTES };
