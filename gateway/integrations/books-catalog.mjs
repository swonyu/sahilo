// Curated lawful PDF metadata. No remote URL is accepted from an HTTP request.
// Source/license and byte-range evidence verified 2026-11-10; third-party credits may differ.
import { applyPublisherPdfLink } from './books-publisher-links.mjs';

// Original publisher identities are also used by the explicit maintainer audit.
export const CURATED_BOOKS = Object.freeze([
  { id: 'obp-0225', doi: '10.11647/obp.0225', title: 'B C, Before Computers: On Information Technology from Writing to the Age of Digital Data', authors: 'Stephen Robertson', language: 'English',
    description: 'A history of information technology, from writing and printing to digital data.',
    sourceUrl: 'https://www.openbookpublishers.com/books/10.11647/obp.0225', pdfUrl: 'https://books.openbookpublishers.com/10.11647/obp.0225.pdf', pdfBytes: 29302967 },
  { id: 'obp-0177', doi: '10.11647/obp.0177', title: 'Conservation Biology in Sub-Saharan Africa', authors: 'John W. Wilson; Richard B. Primack', language: 'English',
    description: 'An introduction to conservation biology with examples from Sub-Saharan Africa.',
    sourceUrl: 'https://www.openbookpublishers.com/books/10.11647/obp.0177', pdfUrl: 'https://books.openbookpublishers.com/10.11647/obp.0177.pdf', pdfBytes: 56339009 },
  { id: 'obp-0104', doi: '10.11647/obp.0104', title: 'Basic Knowledge and Conditions on Knowledge', authors: 'Mark McBride', language: 'English',
    description: 'A philosophical study of basic knowledge and conditions of knowledge.',
    sourceUrl: 'https://www.openbookpublishers.com/books/10.11647/obp.0104', pdfUrl: 'https://books.openbookpublishers.com/10.11647/obp.0104.pdf', pdfBytes: 2099532 },
  { id: 'obp-0109', doi: '10.11647/obp.0109', title: 'What Works in Conservation (2017)', authors: 'William J. Sutherland; Lynn V. Dicks; Nancy Ockendon; Rebecca K. Smith (editors)', language: 'English',
    // Complete unchanged 2017 edition, recovered from the publisher-linked project.
    // The fixed local loader never retries the historical publisher URL remotely.
    pdfSha256: '9988c2958601f31f32cc451552e0769a9fb903411b40e449a5c7137c832b2521', pageCount: 446,
    description: 'A 2017 synthesis of evidence for conservation actions; this is a historical edition.',
    sourceUrl: 'https://www.openbookpublishers.com/books/10.11647/obp.0109', pdfUrl: 'https://books.openbookpublishers.com/10.11647/obp.0109.pdf', pdfBytes: 2759958 },
  // Thoth provides the publisher records for the following editions.
  { id: 'obp-0043', doi: '10.11647/obp.0043', title: 'A Time Travel Dialogue', authors: 'John W. Carroll et al.', language: 'English',
    description: 'A philosophical dialogue about time travel, changing the past, and causation.',
    sourceUrl: 'https://www.openbookpublishers.com/books/10.11647/obp.0043', pdfUrl: 'https://books.openbookpublishers.com/10.11647/obp.0043.pdf', pdfBytes: 1642636 },
  { id: 'obp-0197', doi: '10.11647/obp.0197', title: 'Agency: Moral Identity and Free Will', authors: 'David Weissman', language: 'English',
    description: 'A philosophical study of how choice and action shape moral identity.',
    sourceUrl: 'https://www.openbookpublishers.com/books/10.11647/obp.0197', pdfUrl: 'https://books.openbookpublishers.com/10.11647/obp.0197.pdf', pdfBytes: 6385037 },
  { id: 'obp-0222', doi: '10.11647/obp.0222', title: 'A European Public Investment Outlook', authors: 'Floriana Cerniglia; Francesco Saraceno (editors)', language: 'English',
    description: 'An edited collection about public investment policy across Europe.',
    sourceUrl: 'https://www.openbookpublishers.com/books/10.11647/obp.0222', pdfUrl: 'https://books.openbookpublishers.com/10.11647/obp.0222.pdf', pdfBytes: 5855932 },
].map(book => Object.freeze({ ...book, providerId: 'obp', provider: 'Open Book Publishers', format: 'PDF', license: Object.freeze({ label: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' }),
  rightsNote: 'Credit the author and publisher, link the license, and indicate changes. Third-party material may have separate credits or permissions.' })));
export const BOOKS = Object.freeze(CURATED_BOOKS.map(book => Object.freeze(applyPublisherPdfLink(book))));
export const publicBooks = () => BOOKS.map(({ pdfBytes, ...book }) => {
  delete book.pdfUrl;
  delete book.pdfSha256;
  return { ...book, bytes: pdfBytes };
});
