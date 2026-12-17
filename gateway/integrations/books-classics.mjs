import { readFileSync } from 'node:fs';
import { assetReady, verifiedAsset } from './book-assets.mjs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';

// Reviewed, pinned editions only. Neither an HTTP query nor a catalogue URL can
// select a filesystem path or cause a remote text/audio fetch on the server.
const snapshot = JSON.parse(readFileSync(new URL('./data/classic-books.json', import.meta.url), 'utf8'));
export const CLASSIC_METADATA = Object.freeze(snapshot.books.map(book => Object.freeze(book)));
function asset(book) {
  if (!/^pg-[1-9][0-9]{0,7}$/.test(book.id)) throw new Error('invalid_classic_id');
  return [new URL(`./data/classics/${book.id}.json.gz`, import.meta.url), book.assetBytes, book.assetSha256];
}
export const CLASSIC_BOOKS = Object.freeze(CLASSIC_METADATA.filter(book => assetReady(...asset(book))));
const byId = new Map(CLASSIC_BOOKS.map(book => [book.id, book]));
export const classicBook = id => byId.get(id);
export const safeClassicAudioUrl = value => typeof value === 'string' &&
  /^https:\/\/archive\.org\/download\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.()-]+\.mp3$/.test(value);
export function publicClassic(book) {
  return {
    id: book.id, providerId: 'gutenberg', provider: book.provider, title: book.title, authors: book.authors,
    translators: book.translators, language: book.language, languageCode: book.languageCode,
    description: book.description, genre: book.genre, format: 'Text', accessType: 'verified_text',
    availability: 'packaged_text', availabilityScore: 1, sourceUrl: book.sourceUrl, license: book.license,
    rightsNote: book.rightsNote, editionVersion: book.editionVersion, pageCount: book.pageCount,
    readUrl: `/books/api/classics/${book.id}/text`, downloadUrl: null,
    listenUrl: book.audio ? `/books/api/classics/${book.id}/audio` : null,
    audioDuration: book.audio?.duration || null, downloads: book.downloads, popularityAt: book.snapshotAt,
  };
}
export function classicShelves(books = CLASSIC_BOOKS) {
  const row = (id, books) => ({ id, books: books.slice(0, 10).map(publicClassic) });
  return { source: 'Project Gutenberg', fetchedAt: snapshot.fetchedAt, popularityBasis: snapshot.popularityBasis,
    rows: [row('popular', [...books].sort((a, b) => b.downloads - a.downloads || a.id.localeCompare(b.id))),
      row('philosophy', books.filter(book => book.genre === 'philosophy')),
      row('science-fiction', books.filter(book => book.genre === 'science-fiction')),
      row('audio', books.filter(book => book.audio))].filter(row => row.books.length) };
}
export function createClassicReader({ books = CLASSIC_BOOKS, readAsset = book => verifiedAsset(...asset(book)) } = {}) {
  const byId = new Map(books.map(book => [book.id, book]));
  const cache = new Map();
  function load(book) {
    let document = cache.get(book.id);
    if (!document) {
      const packed = readAsset(book);
      if (packed.length !== book.assetBytes || createHash('sha256').update(packed).digest('hex') !== book.assetSha256) throw new Error('classic_integrity_failed');
      const bytes = gunzipSync(packed, { maxOutputLength: 8 * 1024 * 1024 });
      if (createHash('sha256').update(bytes).digest('hex') !== book.editionVersion) throw new Error('classic_integrity_failed');
      document = JSON.parse(bytes.toString('utf8'));
      if (!Array.isArray(document.pages) || document.pages.length !== book.pageCount || document.pages.some(page => typeof page !== 'string' || page.length > 7100)) throw new Error('classic_integrity_failed');
      cache.set(book.id, document);
      if (cache.size > 2) cache.delete(cache.keys().next().value);
    }
    return document;
  }
  function text(id, page = '1') {
    const book = byId.get(id);
    if (!book || typeof page !== 'string' || !/^[1-9]\d{0,3}$/.test(page) || Number(page) > book.pageCount) throw new Error('classic_not_found');
    return { id, editionVersion: book.editionVersion, page: Number(page), pageCount: book.pageCount, text: load(book).pages[Number(page) - 1] };
  }
  function exportBook(id) {
    const book = byId.get(id);
    if (!book) throw new Error('classic_not_found');
    return { ...publicClassic(book), pages: load(book).pages };
  }
  return { text, exportBook, cachedBooks: () => cache.size };
}

export function mountBookClassics(app, { logger = console, books = CLASSIC_BOOKS, reader = createClassicReader({ books }), now = Date.now } = {}) {
  const byId = new Map(books.map(book => [book.id, book]));
  const budgets = new Map();
  const limit = (req, res, next) => {
    const owner = req.auth?.accountId || req.auth?.username;
    if (!owner) return res.status(401).json({ error: 'authentication_required' });
    const stamp = now();
    for (const [key, budget] of budgets) if (budget.until <= stamp) budgets.delete(key);
    let budget = budgets.get(owner);
    if (!budget) {
      if (budgets.size >= 512) return res.status(503).json({ error: 'books_busy' });
      budget = { until: stamp + 60000, count: 0 }; budgets.set(owner, budget);
    }
    if (++budget.count > 120) return res.set('Retry-After', String(Math.max(1, Math.ceil((budget.until - stamp) / 1000)))).status(429).json({ error: 'books_busy' });
    next();
  };
  app.use(['/books/api/shelves', '/books/api/classics'], limit);
  app.get('/books/api/shelves', (req, res) => {
    if (Object.keys(req.query).length) return res.status(400).json({ error: 'invalid_shelves' });
    res.json(classicShelves(books));
  });
  app.get('/books/api/classics/editions', (_req, res) => res.json(books.map(book => ({
    id: book.id, title: book.title, text: book.editionVersion, sections: book.pageCount,
    ...(book.audio ? { audio: book.audio.version, tracks: book.audio.tracks.length } : {}),
  }))));
  app.get('/books/api/classics/:id/export', (req, res) => {
    if (!req.auth?.accountId || req.headers['x-streamio-account'] !== req.auth.accountId) return res.status(409).json({ error: 'account_changed' });
    if (Object.keys(req.query).length) return res.status(400).json({ error: 'invalid_export' });
    try { res.json(reader.exportBook(req.params.id)); }
    catch (error) { res.status(error.message === 'classic_not_found' ? 404 : 503).json({ error: 'classic_unavailable' }); }
  });
  app.get('/books/api/classics/:id/text', (req, res) => {
    if (Object.keys(req.query).some(key => key !== 'page')) return res.status(400).json({ error: 'invalid_page' });
    const started = Date.now();
    try { res.json(reader.text(req.params.id, req.query.page)); }
    catch (error) {
      const missing = error.message === 'classic_not_found';
      logger.warn?.(JSON.stringify({ surface: 'books', event: 'classic_text', outcome: missing ? 'not_found' : 'integrity_error', latencyMs: Date.now() - started }));
      res.status(missing ? 404 : 503).json({ error: 'classic_unavailable' });
    }
  });
  app.get('/books/api/classics/:id/audio', (req, res) => {
    const book = byId.get(req.params.id);
    if (Object.keys(req.query).length || !book?.audio || !book.audio.tracks.every(track => safeClassicAudioUrl(track.url))) return res.status(404).json({ error: 'audio_unavailable' });
    res.json({ ...book.audio, id: book.id, editionVersion: book.editionVersion });
  });
}
