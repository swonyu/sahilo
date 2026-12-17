// Factual public catalogue metadata; page images remain at the source.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const snapshot = JSON.parse(gunzipSync(readFileSync(new URL('./data/aco-books.json.gz', import.meta.url)), { maxOutputLength: 48 * 1024 * 1024 }).toString('utf8'));
const identifier = /^[A-Za-z0-9]+_aco\d{6}$/;
const languages = Object.freeze({ ar: 'Arabic', en: 'English', fa: 'Persian', fr: 'French', ur: 'Urdu', aa: 'Afar', egy: 'Ancient Egyptian', und: 'Not specified' });
const text = (value, max) => typeof value === 'string' && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>]/.test(value);
if (snapshot.source !== 'Arabic Collections Online' || !Array.isArray(snapshot.books) || !snapshot.books.length || snapshot.books.length > 50000 ||
    snapshot.books.length !== snapshot.distinctEditions || !Number.isFinite(Date.parse(snapshot.fetchedAt))) throw new Error('invalid_aco_catalogue');
const ids = new Set();
export const ACO_BOOKS = Object.freeze(snapshot.books.map(record => {
  if (!identifier.test(record.identifier) || ids.has(record.identifier) || !text(record.title, 1000) || !record.title.trim() ||
      !text(record.authors, 2000) || !text(record.publisher, 1000) || !text(record.year, 80) || !text(record.partner, 800) || !text(record.volumeLabel, 160) ||
      !Object.hasOwn(languages, record.languageCode) || !Array.isArray(record.alternateTitles) || record.alternateTitles.length > 11 ||
      !record.alternateTitles.every(value => text(value, 1000)) || !/^https:\/\/hdl\.handle\.net\/2333\.1\/[a-z0-9]+$/.test(record.handle)) throw new Error('invalid_aco_record');
  ids.add(record.identifier);
  const id = `aco-${record.identifier}`;
  return Object.freeze({ id, providerId: 'aco', provider: 'Arabic Collections Online',
    title: record.title, alternateTitles: Object.freeze(record.alternateTitles), authors: record.authors,
    description: '', publisher: record.publisher, year: record.year, partner: record.partner, volumeLabel: record.volumeLabel,
    language: languages[record.languageCode], languageCode: record.languageCode,
    languageEvidence: record.languageCode !== 'und' ? 'MARC edition record' : 'Edition language not specified in available metadata',
    format: 'Scan', accessType: 'public_scan', availability: 'source_listed_scan', availabilityScore: 0.85,
    sourceUrl: `https://sites.dlib.nyu.edu/viewer/books/${record.identifier}/1`, permanentUrl: record.handle,
    readUrl: `/books/api/aco/${id}/manifest`, downloadUrl: null,
    coverUrl: `https://sites.dlib.nyu.edu/viewer/api/image/books/${record.identifier}/1/full/!400,400/0/default.jpg`,
    license: Object.freeze({ label: 'Public domain assessment by source', url: 'https://aco.dlib.nyu.edu/about' }),
    rightsNote: 'NYU and its partner libraries assessed these editions as public domain in their countries of publication. Scans stay at the source; edition and page availability are checked when opened. No offline copy is included.',
  });
}));
const byId = new Map(ACO_BOOKS.map(book => [book.id, book]));
export const acoBook = id => byId.get(id);
export const ACO_SNAPSHOT = Object.freeze({ source: snapshot.source, fetchedAt: snapshot.fetchedAt,
  sourceRows: snapshot.sourceRows, distinctEditions: snapshot.distinctEditions,
  duplicateDescriptions: snapshot.duplicateDescriptions, rejectedRows: snapshot.rejectedRows,
  metadataNote: snapshot.metadataNote, feedUrl: snapshot.feedUrl, apiDocumentation: snapshot.apiDocumentation,
  rightsUrl: snapshot.rightsUrl, marcRepository: snapshot.marcRepository, marcRevision: snapshot.marcRevision,
  contentChecks: 'Manifest and selected page checked when opened; every remote page has not been verified.' });
