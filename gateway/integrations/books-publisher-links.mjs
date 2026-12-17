// Reviewed complete publisher files, never runtime search results or user URLs.
import { readFileSync } from 'node:fs';
const reviewed = JSON.parse(readFileSync(new URL('./data/obp-pdf-links.json', import.meta.url), 'utf8'));
const links = new Map(reviewed.books.map(book => [book.id, book]));
const additionalReviewed = JSON.parse(readFileSync(new URL('./data/reviewed-pdf-archives.json', import.meta.url), 'utf8'));
const archives = new Map(additionalReviewed.books.map(book => [book.id, book]));
const excluded = new Map(additionalReviewed.excluded.map(book => [book.id, book]));
const archiveFiles = new Map([...archives.values()].map(book => [book.pdfUrl, book]));
if (archives.size > 1500 || archives.size !== additionalReviewed.books.length || archives.size !== archiveFiles.size ||
    [...excluded.keys()].some(id => archives.has(id))) throw new Error('invalid_reviewed_archive_inventory');
// The existing inventory contains 45 DOAB and 7 curated OBP editions.
if (links.size !== reviewed.books.length || links.size > 52) throw new Error('invalid_reviewed_publisher_inventory');
const doi = value => String(value || '').replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').toLowerCase();
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
export const DEFAULT_PDF_BYTES = 64 * 1024 * 1024;
export const MAX_REVIEWED_PDF_BYTES = 96 * 1024 * 1024;
export const isPdfReadingRestricted = book => Boolean(book?.readingRestriction || excluded.has(book?.id));

export const requiresReviewedPublisherPdf = book => book?.pdfArchive !== undefined || book?.pdfDeliverySource !== undefined || archives.has(book?.id) ||
  archiveFiles.has(allowedPublisherArchivePdfUrl(book?.pdfUrl)?.href);

const institutionalArchive = link => link?.delivery === 'institutional-archive' &&
  link.institution === 'Faculty of Artes Liberales, University of Warsaw' && link.publisher === '' &&
  link.catalogueLicenseUrl === 'https://creativecommons.org/licenses/by/4.0/' && link.catalogueLicenseLabel === 'CC BY 4.0' &&
  link.licenseUrl === 'https://creativecommons.org/licenses/by-nc-nd/4.0/' && link.licenseLabel === 'CC BY-NC-ND 4.0' &&
  typeof link.rightsNote === 'string' && link.rightsNote.length > 0 && link.rightsNote.length <= 4000;
const deliveryCredit = link => link.delivery === 'publisher' ? { name: link.publisher, url: link.publisherUrl }
  : { name: `${institutionalArchive(link) ? link.institution : link.publisher} · Zenodo`, url: link.archiveUrl,
    ...(link.reviewedLargePdf === true ? { bytes: link.pdfBytes } : {}) };
export function isReviewedPublisherPdf(book) {
  const link = archives.get(book?.id);
  const field = link?.legacyPdfArchive === true ? 'pdfArchive' : 'pdfDeliverySource';
  const source = link && deliveryCredit(link);
  const file = link && allowedPublisherArchivePdfUrl(link.pdfUrl);
  const direct = link?.delivery === 'publisher';
  const large = link?.reviewedLargePdf === true && link.publisher === 'Language Science Press' && link.pdfBytes > DEFAULT_PDF_BYTES;
  const sourceMatches = direct ? link.archiveUrl === undefined && !file?.search && (
    link.publisher === 'African Minds' &&
      /^https:\/\/www\.africanminds\.co\.za\/[a-z0-9_-]+\/$/.test(link.publisherUrl || '') &&
      file?.hostname === 'www.africanminds.co.za' &&
      /^\/wp-content\/uploads\/\d{4}\/\d{2}\/[A-Za-z0-9._-]+\.pdf$/.test(file.pathname) ||
    link.publisher === 'Firenze University Press' &&
      /^https:\/\/books\.fupress\.com\/catalogue\/[a-z0-9-]+\/[1-9]\d{0,14}$/.test(link.publisherUrl || '') &&
      file?.hostname === 'media.fupress.com' && /^\/files\/pdf\/24\/[1-9]\d{0,14}\/[1-9]\d{0,14}$/.test(file.pathname) &&
      file.pathname.split('/')[4] === link.publisherUrl.split('/').at(-1))
    : link && (link.delivery === undefined && ['Language Science Press', 'African Minds'].includes(link.publisher) || institutionalArchive(link)) &&
      /^https:\/\/zenodo\.org\/records\/[1-9]\d{0,14}$/.test(link.archiveUrl || '') &&
      link.doi === `10.5281/zenodo.${link.archiveUrl.split('/').at(-1)}` && file?.hostname === 'zenodo.org' &&
      (link.legacyPdfArchive === true || isReviewedPublisherApiPdfUrl(link.pdfUrl));
  return Boolean(link && book.providerId === 'doab' && book.publisher === link.publisher &&
    doi(book.doi) === link.doi && book.sourceUrl === link.sourceUrl &&
    String(book.license?.url || '').replace(/^http:/, 'https:').replace(/\/?$/, '/') === link.licenseUrl &&
    (!institutionalArchive(link) || book.license.label === link.licenseLabel &&
      book.catalogueLicense?.url === link.catalogueLicenseUrl && book.catalogueLicense.label === link.catalogueLicenseLabel) &&
    (link.rightsNote === undefined || typeof link.rightsNote === 'string' && link.rightsNote.trim().length > 0 &&
      link.rightsNote.length <= 4000 && book.rightsNote === link.rightsNote) &&
    book.pdfUrl === link.pdfUrl && book.pdfBytes === link.pdfBytes && book.pdfSha256 === link.pdfSha256 &&
    book.pdfVerifiedAt === link.verifiedAt && book.pdfSource === undefined &&
    book[field]?.name === source.name && book[field].url === source.url &&
    book[field].bytes === (large ? link.pdfBytes : undefined) &&
    book[field === 'pdfArchive' ? 'pdfDeliverySource' : 'pdfArchive'] === undefined &&
    (link.reviewedLargePdf === undefined || large) &&
    Number.isSafeInteger(link.pdfBytes) && link.pdfBytes >= 5 && link.pdfBytes <= (large ? MAX_REVIEWED_PDF_BYTES : DEFAULT_PDF_BYTES) &&
    /^[a-f0-9]{64}$/.test(link.pdfSha256) && Number.isFinite(Date.parse(link.verifiedAt)) && sourceMatches);
}

export function bookPdfByteLimit(book) {
  if (archives.get(book?.id)?.reviewedLargePdf === true && isReviewedPublisherPdf(book)) return book.pdfBytes;
  const link = links.get(book?.id);
  return link && Number.isSafeInteger(link.pdfBytes) && link.pdfBytes <= MAX_REVIEWED_PDF_BYTES &&
    book.providerId === (link.id.startsWith('doab-') ? 'doab' : 'obp') && doi(book.doi) === link.doi &&
    book.sourceUrl === link.sourceUrl && book.pdfUrl === link.pdfUrl && book.pdfBytes === link.pdfBytes &&
    book.pdfSha256 === link.pdfSha256 && book.pdfSource?.name === 'Open Book Publishers · Zenodo' &&
    book.pdfSource.url === link.archiveUrl ? Math.max(DEFAULT_PDF_BYTES, link.pdfBytes) : DEFAULT_PDF_BYTES;
}

export function allowedPublisherArchivePdfUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash &&
      ((['zenodo.org', 'www.africanminds.co.za', 'media.fupress.com'].includes(url.hostname) && archiveFiles.has(url.href)) ||
      (url.hostname === 'zenodo.org' && !url.search && new RegExp(`^/records/[1-9]\\d{0,14}/files/${uuid}_book\\.pdf$`).test(url.pathname))) ? url : null;
  } catch { return null; }
}

// Request negotiation only; complete edition admission happens before transport.
export function isReviewedPublisherApiPdfUrl(value) {
  const url = allowedPublisherArchivePdfUrl(value);
  const match = url?.hostname === 'zenodo.org' && !url.search &&
    /^\/api\/records\/([1-9]\d{0,14})\/files\/[^/]+\.pdf\/content$/.exec(url.pathname);
  const link = url && archiveFiles.get(url.href);
  return Boolean(match && (link?.publisher === 'Language Science Press' && link.delivery === undefined || institutionalArchive(link)) &&
    link.archiveUrl === `https://zenodo.org/records/${match[1]}` && link.doi === `10.5281/zenodo.${match[1]}`);
}

export function applyPublisherPdfLink(book, link = links.get(book.id) || archives.get(book.id)) {
  const restriction = excluded.get(book.id);
  if (restriction) {
    if (book.providerId !== 'doab' || book.publisher !== restriction.publisher || doi(book.doi) !== restriction.doi ||
        book.sourceUrl !== restriction.sourceUrl || book.pdfUrl !== restriction.originalPdfUrl) throw new Error('invalid_reviewed_publisher_pdf');
    return { ...book, readingRestriction: 'rights_conflict', rightsNote: restriction.reason, coverUrl: null,
      license: { label: 'Licence requires confirmation', url: restriction.publisherUrl } };
  }
  if (!link) return book;
  const archive = archives.get(book.id);
  if (archive) {
    const field = archive.legacyPdfArchive === true ? 'pdfArchive' : 'pdfDeliverySource';
    const linked = { ...book, pdfUrl: link.pdfUrl, pdfBytes: link.pdfBytes, pdfSha256: link.pdfSha256,
      [field]: deliveryCredit(link), pdfVerifiedAt: link.verifiedAt,
      ...(institutionalArchive(link) ? { catalogueLicense: book.license,
        license: { label: link.licenseLabel, url: link.licenseUrl } } : {}),
      ...(link.rightsNote !== undefined ? { rightsNote: link.rightsNote } : {}) };
    if (institutionalArchive(link) && (book.license?.url !== link.catalogueLicenseUrl ||
        book.license.label !== link.catalogueLicenseLabel)) throw new Error('invalid_reviewed_publisher_pdf');
    if (Object.keys(link).length !== Object.keys(archive).length ||
        Object.keys(archive).some(key => link[key] !== archive[key]) || book.pdfUrl !== archive.originalPdfUrl ||
        !allowedPublisherArchivePdfUrl(link.pdfUrl) || !isReviewedPublisherPdf(linked)) throw new Error('invalid_reviewed_publisher_pdf');
    return linked;
  }
  const url = allowedPublisherArchivePdfUrl(link.pdfUrl);
  const workDoi = doi(book.doi);
  const publisher = book.providerId === 'doab' && book.publisher === 'Open Book Publishers';
  const curated = book.providerId === 'obp' && book.provider === 'Open Book Publishers' &&
    book.id === workDoi.replace('10.11647/obp.', 'obp-') &&
    book.sourceUrl === `https://www.openbookpublishers.com/books/${workDoi}` &&
    book.pdfUrl === `https://books.openbookpublishers.com/${workDoi}.pdf` && book.pdfBytes === link.pdfBytes;
  if ((!publisher && !curated) || link.id !== book.id ||
      !/^10\.11647\/obp\.\d{4}$/.test(workDoi) || link.doi !== workDoi ||
      link.sourceUrl !== book.sourceUrl || link.originalPdfUrl !== book.pdfUrl ||
      !/^https:\/\/creativecommons\.org\/licenses\/(?:by|by-sa)\/(?:3\.0|4\.0)\/$/.test(link.licenseUrl || '') ||
      link.licenseUrl !== book.license.url.replace(/^http:/, 'https:').replace(/\/?$/, '/') ||
      !url || url.pathname.split('/').at(-1) !== `${link.thothWorkId}_book.pdf` ||
      link.archiveUrl !== `${url.origin}${url.pathname.split('/files/')[0]}` ||
      !Number.isSafeInteger(link.pdfBytes) || link.pdfBytes < 5 || link.pdfBytes > MAX_REVIEWED_PDF_BYTES ||
      !/^[a-f0-9]{64}$/.test(link.pdfSha256 || '') || !Number.isFinite(Date.parse(link.verifiedAt))) {
    throw new Error('invalid_reviewed_publisher_pdf');
  }
  return { ...book, pdfUrl: link.pdfUrl, pdfBytes: link.pdfBytes, pdfSha256: link.pdfSha256,
    pdfSource: { name: 'Open Book Publishers · Zenodo', url: link.archiveUrl }, pdfVerifiedAt: link.verifiedAt };
}
