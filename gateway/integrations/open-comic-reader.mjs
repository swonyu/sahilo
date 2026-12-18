// Curated creator-licensed chapters. Remote images use only reviewed manifest
// URLs, never a catalogue lookup, user URL, credentials, or a scraped live index.
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { comicArchive } from './comic-archive.mjs';
import { MangaReaderError, createPinnedReaderTransport, readReaderResponseBytes, isReaderRaster } from './manga-reader.mjs';
const ACCOUNT = /^[a-f0-9]{64}$/;
const PAGE_SIZE = 24;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const assets = new URL('../reader-assets/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('manifest.json', assets), 'utf8'));
const books = new Map(manifest.books.map(book => [book.id, book]));
const series = [manifest.series, ...(manifest.additionalSeries || [])].filter(Boolean);
const fail = code => { throw new MangaReaderError(code); };
function validateAccount(account) { if (typeof account !== 'string' || !ACCOUNT.test(account)) fail('reader_auth_required'); }
function known(id) { const book = books.get(id); if (!book) fail('reader_not_found'); return book; }
function pageNumber(page, maximum) { if (!Number.isInteger(page) || page < 1 || page > maximum) fail('reader_invalid_request'); return page; }
// This exact set is compiled from the reviewed source manifest at startup. A
// request supplies only a known book ID and page number, never a host or path.
const approvedRemoteUrls = new Set();
for (const entry of manifest.books) {
  for (const [index, page] of entry.pages.entries()) {
    if (page.file) {
      if (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.(?:png|gif|jpe?g)$/.test(page.file) ||
          !['image/png', 'image/jpeg', 'image/gif'].includes(page.contentType) || page.url)
        throw new TypeError('Invalid local sample image.');
      continue;
    }
    const episode = String(entry.number).padStart(2, '0');
    const number = String(index + 1).padStart(2, '0');
    const extension = page.contentType === 'image/gif' ? 'gif' : 'jpg';
    if (!['en', 'ar'].includes(entry.language) || !/^ep\d{2}_[A-Za-z0-9-]+$/.test(entry.apiDirectory || '') ||
        !entry.apiDirectory.startsWith(`ep${episode}_`) || !['image/jpeg', 'image/gif'].includes(page.contentType))
      throw new TypeError('Invalid reviewed comic page.');
    const expected = `https://www.peppercarrot.com/0_sources/${entry.apiDirectory}/low-res/${entry.language}_Pepper-and-Carrot_by-David-Revoy_E${episode}P${number}.${extension}`;
    if (page.url !== expected) throw new TypeError('Unapproved comic page URL.');
    approvedRemoteUrls.add(expected);
  }
}
function collection(items, page) {
  return { items: items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), page, hasNextPage: items.length > page * PAGE_SIZE };
}
export function createOpenComicReader({ dataDirectory, fetchImpl, timeoutMs = 8000 } = {}) {
  if (typeof dataDirectory !== 'string' || !dataDirectory) throw new TypeError('Reader storage is required.');
  if ((fetchImpl !== undefined && typeof fetchImpl !== 'function') || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 8000)
    throw new TypeError('Invalid comic transport configuration.');
  const fetcher = fetchImpl || createPinnedReaderTransport(false);
  let inFlight = 0;
  const pending = new Map();
  const filename = account => join(dataDirectory, 'manga', 'reading-progress', `${account}.json`);
  async function readProgress(account) {
    validateAccount(account);
    try {
      const text = await readFile(filename(account), 'utf8');
      if (Buffer.byteLength(text) > 8192) fail('reader_failed');
      const value = JSON.parse(text);
      if (!value || typeof value !== 'object' || Array.isArray(value)) fail('reader_failed');
      return value;
    } catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  }
  function dto(book, progress = {}) {
    const saved = progress[book.id] || {};
    return { id: book.id, seriesId: book.seriesId, title: book.title, number: book.number,
      pageCount: book.pages.length, page: Number.isInteger(saved.page) ? Math.min(book.pages.length, Math.max(1, saved.page)) : 1,
      completed: saved.completed === true, direction: book.direction,
      language: book.language,
      attribution: book.attribution, license: book.license, licenseUrl: book.licenseUrl,
      sourceUrl: book.sourceUrl, downloadable: book.downloadable !== false && book.pages.every(page => Boolean(page.file)),
      onlineOnly: book.pages.some(page => !page.file) };
  }
  const pageContentType = page => page.contentType;
  const pageExtension = page => page.contentType === 'image/png' ? 'png' : page.contentType === 'image/gif' ? 'gif' : 'jpg';
  const book = async (account, id) => { validateAccount(account); return dto(known(id), await readProgress(account)); };
  async function remotePage(page) {
    if (!approvedRemoteUrls.has(page.url)) fail('reader_not_found');
    if (inFlight >= 4) fail('reader_busy');
    inFlight++;
    const controller = new AbortController();
    let timer, response;
    try {
      return await Promise.race([
        new Promise((_resolve, reject) => {
          timer = setTimeout(() => { controller.abort(); reject(new MangaReaderError('reader_chapter_unavailable')); }, timeoutMs);
        }),
        (async () => {
          response = await fetcher(page.url, { method: 'GET',
            headers: new Headers({ accept: page.contentType }), signal: controller.signal,
            redirect: 'manual', credentials: 'omit', cache: 'no-store' });
          if (controller.signal.aborted) {
            void response.body?.cancel().catch(() => {});
            fail('reader_chapter_unavailable');
          }
          if (response.redirected || response.status !== 200) fail('reader_chapter_unavailable');
          const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
          if (type !== page.contentType) fail('reader_chapter_unavailable');
          const bytes = await readReaderResponseBytes(response, MAX_IMAGE_BYTES, controller.signal);
          if (!isReaderRaster(bytes, type)) fail('reader_chapter_unavailable');
          return { bytes, contentType: type };
        })(),
      ]);
    } catch {
      fail('reader_chapter_unavailable');
    } finally {
      clearTimeout(timer);
      controller.abort();
      if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
      inFlight--;
    }
  }
  return {
    async status(account) { validateAccount(account); return { available: books.size > 0, source: 'open-comic-library', name: 'Read in Sahilo', description: manifest.series?.description || 'No licensed chapters installed.' }; },
    async series(account, {q = '', page = 1} = {}) {
      validateAccount(account); pageNumber(page, 10000);
      if (typeof q !== 'string' || q.length > 100) fail('reader_invalid_request');
      if (/[^\x20-\x7e\x80-\uffff]/.test(q)) fail('reader_invalid_request');
      const query = q.trim().toLowerCase();
      return collection(series.filter(entry => !query || entry.title.toLowerCase().includes(query))
        .map(entry => ({ ...entry, coverBookId: manifest.books.find(book => book.seriesId === entry.id).id })), page);
    },
    async books(account, seriesId, {page = 1} = {}) {
      validateAccount(account); pageNumber(page, 10000); if (!series.some(entry => entry.id === seriesId)) fail('reader_not_found');
      const progress = await readProgress(account);
      return collection(manifest.books.filter(book => book.seriesId === seriesId).map(book => dto(book, progress)), page);
    },
    book,
    async page(account, id, page) {
      validateAccount(account); const entry = known(id); pageNumber(page, entry.pages.length);
      const image = entry.pages[page - 1];
      if (!image.file) return remotePage(image);
      const bytes = await readFile(new URL(image.file, assets));
      if (bytes.length > MAX_IMAGE_BYTES || !isReaderRaster(bytes, image.contentType)) fail('reader_chapter_unavailable');
      return { bytes, contentType: pageContentType(image) };
    },
    async neighbors(account, id) {
      validateAccount(account); const entry = known(id);
      const chapters = manifest.books.filter(book => book.seriesId === entry.seriesId && book.language === entry.language);
      const index = chapters.findIndex(book => book.id === id); const progress = await readProgress(account);
      return { previous: index > 0 ? dto(chapters[index - 1], progress) : null,
        next: index + 1 < chapters.length ? dto(chapters[index + 1], progress) : null };
    },
    async progress(account, id, value) {
      validateAccount(account); const entry=known(id);
      if (!value || typeof value.completed !== 'boolean') fail('reader_invalid_body'); pageNumber(value.page,entry.pages.length);
      const previous = pending.get(account) || Promise.resolve();
      const job = previous.catch(()=>{}).then(async()=>{
        const saved=await readProgress(account); saved[id]={page:value.page,completed:value.completed};
        const file=filename(account); await mkdir(dirname(file),{recursive:true,mode:0o700});
        const temporary=`${file}.${randomBytes(6).toString('hex')}.tmp`;
        await writeFile(temporary,JSON.stringify(saved),{mode:0o600,flag:'wx'}); await rename(temporary,file);
        return dto(entry,saved);
      });
      pending.set(account,job);
      try { return await job; } finally { if (pending.get(account)===job) pending.delete(account); }
    },
    async download(account,id) {
      validateAccount(account); const entry=known(id);
      if (entry.downloadable === false || entry.pages.some(page => !page.file)) fail('reader_not_found');
      const pages = await Promise.all(entry.pages.map(async (page,index)=>({ name:`page-${String(index+1).padStart(3,'0')}.${pageExtension(page)}`,bytes:await readFile(new URL(page.file,assets)) })));
      const credit = `${entry.title}\n\n${entry.attribution}\n\nSource: ${entry.sourceUrl}\nLicense: ${entry.license} (${entry.licenseUrl})\nOriginal images and text unchanged. This archive adds only packaging and this attribution file.\n`;
      return { bytes:comicArchive([...pages,{name:'Attribution.txt',bytes:Buffer.from(credit)}]), filename:entry.downloadFile, contentType:'application/vnd.comicbook+zip' };
    },
  };
}
