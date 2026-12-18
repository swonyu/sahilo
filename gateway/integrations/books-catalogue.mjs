import { readFileSync } from 'node:fs';
import { BOOKS } from './books-catalog.mjs';
import { CLASSIC_BOOKS, publicClassic } from './books-classics.mjs';
import { ACO_BOOKS, ACO_SNAPSHOT } from './books-aco-catalog.mjs';
import { rankBooks, DEFAULT_RANK_WEIGHTS, parseBooksSearchWeights } from './books-discovery.mjs';
import { normalizeBookSearch as normalize } from './books-normalize.mjs';
import { applyPublisherPdfLink, bookPdfByteLimit, DEFAULT_PDF_BYTES } from './books-publisher-links.mjs';
import { hasLocalPdf, isLocalPdfReady } from './books-local-pdfs.mjs';
import { OPENINTRO_BOOK } from './books-openintro.mjs';

const snapshot = JSON.parse(readFileSync(new URL('./data/doab-books.json', import.meta.url), 'utf8'));
export const OPEN_ACCESS_BOOKS = Object.freeze(snapshot.books.map(book => Object.freeze(applyPublisherPdfLink(book))));
const openAccessById = new Map(OPEN_ACCESS_BOOKS.map(book => [book.id, book]));
export const openAccessBook = id => openAccessById.get(id);
export const CATALOGUE_PAGE_SIZE = 24;
const words = value => normalize(value).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const pageDto = book => {
  const publicBook = { ...book };
  delete publicBook.pdfUrl;
  delete publicBook.pdfBytes;
  delete publicBook.pdfSha256;
  if (hasLocalPdf(book.id) && !isLocalPdfReady(book.id)) {
    delete publicBook.pdfSource;
    return { ...publicBook, accessType: 'metadata_only', availability: 'source_unverified',
      languageCode: book.languageCode || 'en', availabilityScore: 0.1, readUrl: null, downloadUrl: null };
  }
  if (book.accessType === 'metadata_only') return { ...publicBook, languageCode: book.languageCode || 'en',
    availabilityScore: 0.1, readUrl: null, downloadUrl: null };
  return { ...publicBook, ...(book.pdfSource && bookPdfByteLimit(book) > DEFAULT_PDF_BYTES ? { bytes: book.pdfBytes } : {}),
    providerId: book.providerId || 'obp', languageCode: book.languageCode || 'en',
    accessType: book.providerId === 'doab' ? 'open_access_pdf' : 'verified_pdf',
    availability: book.readingRestriction ? 'rights_unconfirmed' : book.providerId === 'doab' ? 'source_listed_pdf' : 'verified_pdf',
    availabilityScore: book.readingRestriction ? 0.1 : book.providerId === 'doab' ? 0.85 : 1,
    readUrl: `/books/api/pdf/${encodeURIComponent(book.id)}`,
    downloadUrl: `/books/api/pdf/${encodeURIComponent(book.id)}?download=1` };
};
// Give discovery a varied entry point without collapsing volumes in the catalogue.
// This is a deterministic library selection, not invented popularity/rating data.
const partnerQueues = new Map();
for (const book of ACO_BOOKS) {
  if (!partnerQueues.has(book.partner)) partnerQueues.set(book.partner, []);
  partnerQueues.get(book.partner).push(book);
}
const featured = [], featuredTitles = new Set();
while (featured.length < 12) {
  let changed = false;
  for (const queue of partnerQueues.values()) {
    while (queue.length && featuredTitles.has(normalize(queue[0].title).trim())) queue.shift();
    if (!queue.length) continue;
    const book = queue.shift(); featured.push(book); featuredTitles.add(normalize(book.title).trim()); changed = true;
    if (featured.length === 12) break;
  }
  if (!changed) break;
}
const featuredIds = new Set(featured.map(book => book.id));
const orderedAco = [...featured, ...ACO_BOOKS.filter(book => !featuredIds.has(book.id))];
const records = [...CLASSIC_BOOKS.map(publicClassic), ...[...BOOKS, ...OPEN_ACCESS_BOOKS].map(pageDto), ...orderedAco]
  .map(book => ({ book, title: words([book.title, ...(book.alternateTitles || [])].join(' ')), author: words(book.authors) }));
const openIntro = isLocalPdfReady(OPENINTRO_BOOK.id) ? pageDto(OPENINTRO_BOOK) : null;
const expandedRecords = openIntro ? [...records, { book: openIntro, title: words(openIntro.title), author: words(openIntro.authors) }] : records;
const lastWish = Object.freeze({
  id: 'orbit-the-last-wish-stok', title: 'The Last Wish', authors: 'Andrzej Sapkowski', alternateTitles: ['The Witcher: The Last Wish'],
  language: 'English', languageCode: 'en', format: 'PDF', providerId: 'orbit', provider: 'Orbit',
  description: 'A collection of Witcher stories featuring Geralt of Rivia. English translation by Danusia Stok.',
  sourceUrl: 'https://www.hachettebookgroup.com/titles/andrzej-sapkowski/the-last-wish/9780316055086/', rightsNote: 'Check the source for this edition’s publication details.',
  accessType: 'metadata_only', availability: 'source_status_unknown', availabilityScore: 0.12, readUrl: null, downloadUrl: null,
});
const catalogueEditions = [...expandedRecords, { book: lastWish, title: words([lastWish.title, ...lastWish.alternateTitles].join(' ')), author: words(lastWish.authors) }];
const editions = new Map(catalogueEditions.map(({ book }) => [book.id, book]));
const sourceCounts = Object.freeze({ obp: BOOKS.length, doab: OPEN_ACCESS_BOOKS.length, gutenberg: CLASSIC_BOOKS.length, aco: ACO_BOOKS.length });
const expandedSourceCounts = Object.freeze({ ...sourceCounts, openintro: Number(Boolean(openIntro)) });
const catalogueSourceCounts = Object.freeze({ ...expandedSourceCounts, orbit: 1 });
const metadata = Object.freeze({ source: snapshot.source, fetchedAt: snapshot.fetchedAt, feedUrl: snapshot.feedUrl, metadataLicense: snapshot.metadataLicense });

export function createBookCatalogue({ weights, now = Date.now } = {}) {
  const rankingWeights = parseBooksSearchWeights(weights ?? process.env.BOOKS_SEARCH_WEIGHTS) || DEFAULT_RANK_WEIGHTS;
  const cache = new Map();
  function browse(input = {}, { openintro = false, includeEditions = false } = {}) {
    const expanded = openintro === true;
    const withEditions = expanded && includeEditions === true;
    const visibleRecords = withEditions ? catalogueEditions : expanded ? expandedRecords : records;
    const allowed = ['q', 'field', 'language', 'format', 'source', 'page'];
    if (Object.keys(input).some(key => !allowed.includes(key)) || Object.values(input).some(value => typeof value !== 'string')) throw new Error('invalid_browse');
    const { q = '', field = 'title', language = 'all', format = 'all', source = 'all', page = '1' } = input;
    if (q.length > 80 || !['title', 'author'].includes(field) || !['all', 'en', 'ar'].includes(language) ||
        !['all', 'pdf', 'audio', 'html', 'ebook', 'scan'].includes(format) ||
        (!['all', 'obp', 'doab', 'gutenberg', 'aco'].includes(source) && !(expanded && source === 'openintro') && !(withEditions && source === 'orbit')) ||
        !/^[1-9]\d{0,4}$/.test(page)) throw new Error('invalid_browse');
    const key = JSON.stringify([q, field, language, format, source, expanded, withEditions]);
    let cached = cache.get(key);
    if (!cached || cached.expires <= now()) {
      // Pasting a long title can leave a short final word prefix at the input limit.
      const terms = words(q);
      const matches = visibleRecords.filter(record => (source === 'all' || record.book.providerId === source) &&
        (language === 'all' || record.book.languageCode === language) &&
        (format === 'all' || format === 'ebook' || (format === 'audio' ? Boolean(record.book.listenUrl) : format === 'pdf' ? record.book.format === 'PDF' : format === 'scan' ? record.book.format === 'Scan' : record.book.format === 'Text')) &&
        terms.every((term, index) => record[field].includes(term) ||
          (index === terms.length - 1 && (term.length >= 3 || q.length === 80) && record[field].some(word => word.startsWith(term))))).map(record => record.book);
      const books = terms.length ? rankBooks(matches, { query: q, field, language, format, source, weights: rankingWeights }) : matches;
      cached = { books, expires: now() + 60_000 };
      cache.delete(key); cache.set(key, cached);
      if (cache.size > 80) cache.delete(cache.keys().next().value);
    }
    const offset = (Number(page) - 1) * CATALOGUE_PAGE_SIZE;
    return { books: cached.books.slice(offset, offset + CATALOGUE_PAGE_SIZE), total: cached.books.length, page: Number(page),
      pageSize: CATALOGUE_PAGE_SIZE, pages: Math.ceil(cached.books.length / CATALOGUE_PAGE_SIZE), catalogTotal: visibleRecords.length,
      sourceCounts: withEditions ? catalogueSourceCounts : expanded ? expandedSourceCounts : sourceCounts, snapshot: metadata, additionalSnapshots: { aco: ACO_SNAPSHOT }, weights: rankingWeights };
  }
  return Object.freeze({ browse });
}

export function mountBookCatalogue(app, { weights, logger = console } = {}) {
  const catalogue = createBookCatalogue({ weights });
  app.get('/books/api/edition/:id', (req, res) => {
    const book = editions.get(req.params.id);
    if (!book) return res.status(404).json({ error: 'edition_not_found' });
    res.json(book);
  });
  app.get('/books/api/browse', (req, res) => {
    const started = Date.now();
    try {
      // Cached older clients validate an exact provider sum and cannot parse a
      // new provider. They retain the original catalogue until opting in.
      res.vary('X-Streamio-Book-Sources');
      res.vary('X-Streamio-Catalogue-Editions');
      const result = catalogue.browse(req.query, { openintro: req.get('X-Streamio-Book-Sources') === 'openintro', includeEditions: req.get('X-Streamio-Catalogue-Editions') === '1' });
      logger.info?.(JSON.stringify({ surface: 'books', event: 'catalogue_browse', resultCount: result.books.length, total: result.total, latencyMs: Date.now() - started }));
      res.json(result);
    } catch { res.status(400).json({ error: 'invalid_browse' }); }
  });
}
