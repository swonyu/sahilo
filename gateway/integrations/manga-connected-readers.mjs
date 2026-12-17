// Keep each provider's access checks, identities and resume store separate.
import { createHash } from 'node:crypto';
import { MangaReaderError } from './manga-reader.mjs';
import { createReaderProgress } from './manga-reader-progress.mjs';
import { isTaddyStoryUrl, MangaPublicFeedError, TADDY_SOURCE, TADDY_UUID } from './manga-public-feeds.mjs';

const PUBLIC_PREFIX = TADDY_SOURCE + '-';
const PRIVATE_PREFIX = 'priv-';
export const PRIVATE_READER = 'private';
const PAGE_SIZE = 24;
const fail = code => { throw new MangaReaderError(code); };
const uuid = id => id.length === 36 && TADDY_UUID.test(id);
function splitBook(id) {
  const parts = id.slice(PUBLIC_PREFIX.length).split('_');
  if (!id.startsWith(PUBLIC_PREFIX) || parts.length !== 2 || !parts.every(uuid)) fail('reader_not_found');
  return parts;
}
const bookId = (feed, issue) => `${PUBLIC_PREFIX}${feed.id}_${issue.id}`;
function collection(items, page) {
  return { items: items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), page, hasNextPage: items.length > page * PAGE_SIZE };
}
function publicAdapter(registry) {
  const seriesId = feed => PUBLIC_PREFIX + feed.id;
  const dto = (feed, issue) => ({
    id: bookId(feed, issue), seriesId: seriesId(feed), title: issue.title, pageCount: issue.pages.length,
    page: 1, completed: false, direction: feed.direction, layout: feed.layout,
    source: TADDY_SOURCE, sourceUrl: feed.sourceUrl, attribution: feed.attribution, creators: feed.creators,
    license: feed.license, licenseUrl: feed.licenseUrl, policyUrl: feed.policyUrl, downloadable: false,
    pageDelivery: 'original-url',
  });
  async function resolve(id) {
    try { return await registry.resolve(id); }
    catch (error) {
      if (!(error instanceof MangaPublicFeedError)) throw error;
      if (['source_missing', 'source_not_public', 'unsupported_feed'].includes(error.code)) fail('reader_not_found');
      fail('reader_public_unavailable');
    }
  }
  async function chapter(id) {
    const [feedId, issueId] = splitBook(id);
    const feed = await resolve(feedId);
    const index = feed.issues.findIndex(issue => issue.id === issueId);
    if (index < 0) fail('reader_not_found');
    return { feed, index, issue: feed.issues[index] };
  }
  return {
    async series(_who, { q = '', page = 1 } = {}) {
      const query = q.toLowerCase();
      const entries = await registry.list();
      return { ...collection(entries.filter(entry => entry.available && entry.title.toLowerCase().includes(query))
        .map(entry => ({
          id: entry.seriesId, title: entry.title, description: entry.description, coverUrl: entry.coverUrl,
          source: TADDY_SOURCE, attribution: entry.attribution, sourceUrl: entry.sourceUrl, licenseUrl: entry.licenseUrl,
        })), page), incomplete: entries.some(entry => !entry.available) };
    },
    async books(_who, id, { page = 1 } = {}) {
      const feedId = id.slice(PUBLIC_PREFIX.length);
      if (!id.startsWith(PUBLIC_PREFIX) || !uuid(feedId)) fail('reader_not_found');
      const feed = await resolve(feedId);
      return collection(feed.issues.map(issue => dto(feed, issue)), page);
    },
    async book(_who, id) { const { feed, issue } = await chapter(id); return dto(feed, issue); },
    async neighbors(_who, id) {
      const { feed, index } = await chapter(id);
      return { previous: index > 0 ? dto(feed, feed.issues[index - 1]) : null,
        next: index < feed.issues.length - 1 ? dto(feed, feed.issues[index + 1]) : null };
    },
    async pageSource(_who, id, number) {
      const { issue } = await chapter(id);
      const url = issue.pages[number - 1];
      if (!isTaddyStoryUrl(url, id)) fail('reader_not_found');
      return { url };
    },
  };
}
function namespacePrivate(reader) {
  const scope = reader.progressScope;
  if (typeof scope !== 'string' || !scope) throw new TypeError('Private reader requires a stable progress scope.');
  const prefix = PRIVATE_PREFIX + createHash('sha256').update(scope).digest('hex').slice(0, 32) + '-';
  const valid = /^[A-Za-z0-9][A-Za-z0-9_-]{0,89}(?![\s\S])/;
  const wrap = id => { if (typeof id !== 'string' || !valid.test(id)) fail('reader_not_found'); return prefix + id; };
  const unwrap = id => {
    if (typeof id !== 'string' || !id.startsWith(prefix) || !valid.test(id.slice(prefix.length))) fail('reader_not_found');
    return id.slice(prefix.length);
  };
  const bookDto = book => ({ ...book, id: wrap(book.id), seriesId: book.seriesId ? wrap(book.seriesId) : null, source: PRIVATE_READER });
  return {
    status: who => reader.status(who),
    async series(who, options) {
      const result = await reader.series(who, options);
      return { ...result, items: result.items.map(series => ({ ...series, id: wrap(series.id), source: PRIVATE_READER,
        ...(series.coverBookId ? { coverBookId: wrap(series.coverBookId) } : {}) })) };
    },
    async books(who, id, options) {
      const result = await reader.books(who, unwrap(id), options);
      return { ...result, items: result.items.map(bookDto) };
    },
    async book(who, id) { return bookDto(await reader.book(who, unwrap(id))); },
    ...(typeof reader.firstBook === 'function' ? { async firstBook(who, id) {
      const book = await reader.firstBook(who, unwrap(id));
      return book ? bookDto(book) : null;
    } } : {}),
    async neighbors(who, id) {
      const { previous, next } = await reader.neighbors(who, unwrap(id));
      return { previous: previous ? bookDto(previous) : null, next: next ? bookDto(next) : null };
    },
    page: (who, id, page) => reader.page(who, unwrap(id), page),
    progress: async (who, id, value) => bookDto(await reader.progress(who, unwrap(id), value)),
  };
}

export function createConnectedMangaReader({ local, privateReader, mangadexReaders = [], registry, dataDirectory, now }) {
  const publicReader = createReaderProgress({ reader: publicAdapter(registry), dataDirectory, source: 'public:taddy-sss:v1', now, localOnly: true });
  const privateProgress = privateReader && createReaderProgress({ reader: namespacePrivate(privateReader),
    dataDirectory, source: `private:${privateReader.progressScope}`, now,
    localOnly: privateReader.localProgressOnly === true });
  const hasPrivate = who => Boolean(privateProgress && privateReader.hasAccount?.(who));
  const privateFor = who => { if (!hasPrivate(who)) fail('reader_not_found'); return privateProgress; };
  const dexReaders = new Map(mangadexReaders.map(reader => [reader.source, createReaderProgress({
    reader, dataDirectory, source: reader.progressScope, now, localOnly: true,
  })]));
  const dexSource = id => id.startsWith('md-en-') ? 'mangadex-en' : id.startsWith('md-ar-') ? 'mangadex-ar' : null;
  const dexFor = source => { if (!dexReaders.has(source)) fail('reader_not_found'); return dexReaders.get(source); };
  const readerFor = (who, id) => id.startsWith(PUBLIC_PREFIX) ? publicReader : id.startsWith(PRIVATE_PREFIX)
    ? privateFor(who) : dexSource(id) ? dexFor(dexSource(id)) : local;
  return {
    hasPrivate,
    mangadexSources: [...dexReaders.keys()],
    status: (who, source) => {
      if (source?.startsWith('mangadex-')) return dexFor(source).status(who);
      if (source === PRIVATE_READER) return privateFor(who).status(who);
      if (source === TADDY_SOURCE) return { available: true, source, name: 'Shared public feeds' };
      return local.status(who);
    },
    series(who, { source, ...options }) {
      if (source?.startsWith('mangadex-')) return dexFor(source).series(who, options);
      const reader = source === TADDY_SOURCE ? publicReader : source === PRIVATE_READER ? privateFor(who) : local;
      return reader.series(who, options);
    },
    books: (who, id, options) => readerFor(who, id).books(who, id, options),
    book: (who, id) => readerFor(who, id).book(who, id),
    neighbors: (who, id) => readerFor(who, id).neighbors(who, id),
    resume: (who, id) => readerFor(who, id).resume(who, id),
    progress: (who, id, value) => readerFor(who, id).progress(who, id, value),
    page(who, id, number) {
      if (id.startsWith(PUBLIC_PREFIX)) fail('reader_not_found');
      return readerFor(who, id).page(who, id, number);
    },
    pageSource(who, id, number) {
      if (!id.startsWith(PUBLIC_PREFIX)) fail('reader_not_found');
      return publicReader.pageSource(who, id, number);
    },
    download(who, id) {
      if (id.startsWith(PUBLIC_PREFIX) || id.startsWith(PRIVATE_PREFIX) || dexSource(id)) fail('reader_not_found');
      if (typeof local.download !== 'function') fail('reader_not_found');
      return local.download(who, id);
    },
    async continue(who) {
      const readers = [local, publicReader, ...dexReaders.values(), ...(hasPrivate(who) ? [privateProgress] : [])];
      const results = await Promise.allSettled(readers.map(reader => reader.continue(who)));
      const items = results.flatMap(result => result.status === 'fulfilled' ? result.value.items : []);
      if (!items.length && results[0].status === 'rejected') throw results[0].reason;
      return { items: items.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')).slice(0, 8) };
    },
  };
}
