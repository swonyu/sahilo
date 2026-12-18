// In-memory test data only. No third-party texts, PDF files or audio are supplied.
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { CLASSIC_METADATA, publicClassic, classicShelves as shelves, createClassicReader as reader } from '../../../gateway/integrations/books-classics.mjs';
import { createBookCatalogue } from '../../../gateway/integrations/books-catalogue.mjs';
import { OPENINTRO_BOOK } from '../../../gateway/integrations/books-openintro.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
const packed = new Map();
export const CLASSIC_BOOKS = CLASSIC_METADATA.map(book => {
    const pageCount = Math.max(8, Math.min(book.pageCount, 15));
    const pages = Array.from({ length: pageCount }, (_, index) =>
        'Synthetic reader fixture ' + book.id + ', page ' + (index + 1) + '. ' +
        'This line exercises scrolling and pagination in the local test reader. '.repeat(50));
    const bytes = Buffer.from(JSON.stringify({ pages }));
    const blob = gzipSync(bytes);
    packed.set(book.id, blob);
    return { ...book, pageCount, editionVersion: digest(bytes), assetSha256: digest(blob), assetBytes: blob.length };
});
export { publicClassic };
export const createClassicReader = () => reader({ books: CLASSIC_BOOKS, readAsset: book => packed.get(book.id) });
export const classicShelves = () => shelves(CLASSIC_BOOKS);

// Simulate a client connected to an instance with optional books installed.
// The real catalogue supplies pagination and provenance. The fixture replaces
// only the results and counts for these edition-specific client contracts.
export function installedBookResponse(query, includeOpenIntro = false) {
    const data = createBookCatalogue().browse({ q: query }, { openintro: includeOpenIntro });
    const sourceCounts = { ...data.sourceCounts, gutenberg: CLASSIC_BOOKS.length };
    const books = CLASSIC_BOOKS.filter(b => b.title.toLowerCase().includes(query.toLowerCase())).map(publicClassic);
    if (includeOpenIntro) {
        const metadata = { ...OPENINTRO_BOOK };
        delete metadata.pdfUrl;
        delete metadata.pdfSha256;
        delete metadata.pdfBytes;
        const readUrl = '/books/api/pdf/' + metadata.id;
        books.push({ ...metadata, readUrl, downloadUrl: readUrl + '?download=1' });
        sourceCounts.openintro = 1;
    }
    return { ...data, books, sourceCounts, catalogTotal: Object.values(sourceCounts).reduce((sum, count) => sum + count, 0),
        total: books.length, page: 1, pages: books.length ? 1 : 0 };
}
