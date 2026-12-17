// Additive resume overlay. The configured reader remains the authority for access and page progress.
// Account files contain bounded positions only; legacy reader stores are never migrated or overwritten.
import { open, mkdir, rename, unlink, lstat, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { MangaReaderError, readerProgressDto } from './manga-reader.mjs';

// Shared by wrappers in this process; filesystem locks protect other processes.
const pendingAccounts = new Map();
const ACCOUNT = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const MAX_ENTRIES = 500;
const MAX_BYTES = 256 * 1024;
const MAX_LOOKUPS = 8;
const MAX_LEGACY_PAGES = 8;
const MAX_CHAPTERS_PER_PAGE = 24;
const fail = (code = 'reader_failed') => { throw new MangaReaderError(code); };
function identity(who) { if (typeof who !== 'string' || !ACCOUNT.test(who)) fail('reader_auth_required'); }
function identifier(value) { if (typeof value !== 'string' || !ID.test(value)) fail('reader_invalid_request'); }
const unavailable = error => error instanceof MangaReaderError && ['reader_not_found', 'reader_forbidden', 'reader_public_unavailable'].includes(error.code);

export function createReaderProgress({ reader, dataDirectory, source = reader?.progressScope || 'injected-reader-v1', now = Date.now, localOnly = false } = {}) {
  if (!reader || typeof reader.book !== 'function' || typeof dataDirectory !== 'string' || !dataDirectory || typeof source !== 'string' || !source)
    throw new TypeError('A configured reader and resume storage are required.');
  const scope = createHash('sha256').update(source).digest('hex');
  const filename = who => join(dataDirectory, 'manga', 'reader-resume-v1', scope, `${who}.json`);
  const owner = process.getuid?.();
  const owned = info => owner === undefined || info.uid === owner;
  async function directory(parts, create = false) {
    // The configured root is trusted; every app-owned descendant must be a real directory.
    let current = await realpath(dataDirectory);
    for (const part of ['manga', ...parts]) {
      current = join(current, part);
      if (create) await mkdir(current, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
      const info = await lstat(current);
      if (!info.isDirectory() || info.isSymbolicLink() || !owned(info) || (info.mode & (part === 'manga' ? 0o022 : 0o077))) fail();
    }
    return current;
  }
  async function checkedFile(file, missing = false) {
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || !owned(info) || (info.mode & 0o077)) fail();
      return info;
    } catch (error) { if (missing && error.code === 'ENOENT') return null; throw error; }
  }
  async function locked(who, work) {
    await directory(['reader-resume-v1', scope], true);
    await checkedFile(filename(who), true);
    const locks = await directory(['reader-resume-locks-v1', scope], true);
    const lock = join(locks, `${who}.lock`);
    let handle;
    try { handle = await open(lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); }
    catch (error) { if (error.code === 'EEXIST') fail('reader_busy'); throw error; }
    const created = await handle.stat();
    try { return await work(); }
    finally {
      await handle.close();
      // Never steal an old lock or remove a replacement owned by another operation.
      const current = await lstat(lock).catch(() => null);
      if (current?.isFile() && current.dev === created.dev && current.ino === created.ino && current.nlink === 1 && owned(current)) await unlink(lock).catch(() => { /* Retain the lock on cleanup failure; never misreport an already committed save. */ });
    }
  }
  // Serialize account work, including upstream saves. Bound both queued work and active accounts.
  function serial(who, work) {
    identity(who);
    const key = resolve(filename(who));
    let state = pendingAccounts.get(key);
    if (!state) {
      if (pendingAccounts.size >= 64) return Promise.reject(new MangaReaderError('reader_busy'));
      state = { tail: Promise.resolve(), count: 0 };
      pendingAccounts.set(key, state);
    }
    if (state.count >= 32) return Promise.reject(new MangaReaderError('reader_busy'));
    state.count++;
    const job = state.tail.then(work);
    state.tail = job.catch(() => undefined);
    return job.finally(() => { if (--state.count === 0) pendingAccounts.delete(key); });
  }
  async function read(who) {
    let file;
    try {
      await directory(['reader-resume-v1', scope]);
      await checkedFile(filename(who));
      file = await open(filename(who), constants.O_RDONLY | constants.O_NOFOLLOW);
      const info = await file.stat();
      if (!info.isFile() || !owned(info) || info.nlink !== 1 || (info.mode & 0o077) || info.size > MAX_BYTES) fail();
      const bytes = Buffer.alloc(MAX_BYTES + 1);
      let length = 0;
      while (length <= MAX_BYTES) {
        const result = await file.read(bytes, length, bytes.length - length, null);
        if (!result.bytesRead) break;
        length += result.bytesRead;
      }
      if (length > MAX_BYTES) fail();
      const value = JSON.parse(bytes.subarray(0, length).toString('utf8'));
      if (!value || value.version !== 1 || !Array.isArray(value.items) || value.items.length > MAX_ENTRIES) fail();
      const ids = new Set();
      for (const entry of value.items) {
        if (Object.keys(entry || {}).some(key => !['id', 'seriesId', 'page', 'completed', 'updatedAt', 'position', 'pending'].includes(key)) || ids.has(entry?.id)) fail();
        ids.add(entry?.id);
        if (!entry || typeof entry.id !== 'string' || !ID.test(entry.id) ||
            typeof entry.seriesId !== 'string' || !ID.test(entry.seriesId) ||
            !Number.isSafeInteger(entry.updatedAt) || entry.updatedAt < 0 || entry.updatedAt > 8640000000000000) fail();
        readerProgressDto({ page: entry.page, completed: entry.completed, ...(entry.position ? { position: entry.position } : {}) });
        if (Object.hasOwn(entry, 'pending')) readerProgressDto(entry.pending);
      }
      return value.items;
    } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    finally { await file?.close(); }
  }
  async function write(who, items) {
    const file = filename(who);
    const content = JSON.stringify({ version: 1, items });
    if (Buffer.byteLength(content) > MAX_BYTES) fail('reader_busy');
    await directory(['reader-resume-v1', scope]);
    await checkedFile(file, true);
    const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { await handle.writeFile(content); await handle.sync(); } finally { await handle.close(); }
      await directory(['reader-resume-v1', scope]);
      await checkedFile(file, true);
      await rename(temporary, file);
    } finally {
      await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  }
  function checked(book, expectedId, seriesId) {
    if (!book || typeof book.id !== 'string' || book.id !== expectedId || !ID.test(book.id) || !Number.isInteger(book.pageCount) || book.pageCount < 1 || book.pageCount > 10000 || !Number.isInteger(book.page) || book.page < 1 || book.page > book.pageCount || typeof book.completed !== 'boolean')
      fail();
    if (seriesId && book.seriesId !== seriesId) fail('reader_not_found');
    return book;
  }
  function overlay(book, items) {
    const entry = items.find(item => item.id === book.id && item.seriesId === book.seriesId);
    // No timestamps/revisions establish ordering across clients. Never guess which changed state is newer.
    if (entry && localOnly && entry.page <= book.pageCount) return { ...book, page: entry.page, completed: entry.completed,
      started: true, updatedAt: new Date(entry.updatedAt).toISOString(), ...(entry.position ? { position: { ...entry.position } } : {}) };
    if (localOnly) return book;
    const agreed = entry && !entry.pending && entry.page === book.page && entry.completed === book.completed;
    const candidate = entry?.pending || entry;
    const conflict = candidate && (!agreed || candidate.page > book.pageCount);
    return { ...book,
      started: Boolean(entry) || book.started === true || book.page > 1 || book.completed === true,
      ...(entry ? { updatedAt: new Date(entry.updatedAt).toISOString() } : {}),
      ...(agreed && entry.position ? { position: { ...entry.position } } : {}),
      ...(conflict ? { resumeConflict: {
        reason: entry.pending ? 'save_uncertain' : 'different_progress',
        ...(candidate.page <= book.pageCount ? { local: readerProgressDto({ page: candidate.page, completed: candidate.completed, ...(candidate.position ? { position: candidate.position } : {}) }) } : {}),
        source: { page: book.page, completed: book.completed === true },
      } } : {}),
    };
  }
  function updated(items, book, value) {
    const updatedAt = Math.max(now(), (items[0]?.updatedAt || 0) + 1);
    const records = [{ id: book.id, seriesId: book.seriesId, ...value, updatedAt },
      ...items.filter(item => item.id !== book.id)];
    while (records.length > MAX_ENTRIES) {
      // Unresolved outcomes are evidence, not disposable reading history.
      const index = records.findLastIndex((item, index) => index > 0 && !item.pending);
      if (index < 0) fail('reader_busy');
      records.splice(index, 1);
    }
    return records;
  }

  return {
    ...reader,
    async book(who, bookId) {
      identifier(bookId);
      return serial(who, async () => {
        const book = checked(await reader.book(who, bookId), bookId);
        return overlay(book, await read(who));
      });
    },
    async series(who, options) {
      return serial(who, async () => {
        const result = await reader.series(who, options);
        const items = await read(who);
        // Only annotate currently authorized series. Do not disclose saved chapter IDs here.
        return { ...result, items: result.items.map(series => ({ ...series, hasResume: items.some(item => item.seriesId === series.id) })) };
      });
    },
    async books(who, seriesId, options) {
      identifier(seriesId);
      return serial(who, async () => {
        const result = await reader.books(who, seriesId, options);
        const items = await read(who);
        return { ...result, items: result.items.map(book => overlay(checked(book, book.id, seriesId), items)) };
      });
    },
    async progress(who, bookId, value) {
      identifier(bookId);
      const progress = readerProgressDto(value);
      return serial(who, () => locked(who, async () => {
        const items = await read(who);
        // Reauthorize and validate before writing any intent or contacting the upstream mutation.
        const current = checked(await reader.book(who, bookId), bookId);
        if (typeof current.seriesId !== 'string' || !ID.test(current.seriesId) || progress.page > current.pageCount) fail('reader_invalid_request');
        const previous = items.find(item => item.id === bookId && item.seriesId === current.seriesId);
        const samePage = previous?.page === progress.page && !previous.pending;
        const position = progress.position || (samePage ? previous.position : undefined);
        const request = { page: progress.page, completed: progress.completed, ...(position ? { position } : {}) };
        if (localOnly) {
          const committed = updated(items, current, request);
          await write(who, committed);
          return overlay(current, committed);
        }
        // Write-ahead intent preserves both the earlier position and an uncertain newer attempt.
        const before = previous || { page: current.page, completed: current.completed === true };
        const pending = updated(items, current, { page: before.page, completed: before.completed,
          ...(before.position ? { position: before.position } : {}), pending: request });
        await write(who, pending);
        try {
          const book = checked(await reader.progress(who, bookId, { page: progress.page, completed: progress.completed }), bookId, current.seriesId);
          if (progress.page > book.pageCount) fail('reader_invalid_request');
          const committed = updated(pending, book, request);
          await write(who, committed);
          // The response acknowledges this request. Later mismatching reads still require a choice.
          return overlay({ ...book, page: progress.page, completed: progress.completed }, committed);
        } catch { fail('reader_save_uncertain'); }
      }));
    },

    async resume(who, seriesId) {
      identifier(seriesId);
      return serial(who, async () => {
        const items = await read(who);
        for (const entry of items.filter(item => item.seriesId === seriesId).slice(0, MAX_LOOKUPS)) {
          try {
            const book = checked(await reader.book(who, entry.id), entry.id, seriesId);
            return { book: overlay(book, items) };
          } catch (error) { if (!unavailable(error)) throw error; }
        }
        // Old readers have page/completion state without an exact overlay or recency timestamp.
        // Prefer unfinished reading across a bounded scan before falling back to completed/unread.
        // A local-only provider has no upstream reading history to scan. Its optional
        // firstBook resolves one chapter without preparing an entire long series.
        if (localOnly && typeof reader.firstBook === 'function') {
          const first = await reader.firstBook(who, seriesId);
          return { book: first ? overlay(checked(first, first.id, seriesId), items) : null };
        }
        let first = null, completed = null;
        for (let page = 1; page <= MAX_LEGACY_PAGES; page++) {
          const result = await reader.books(who, seriesId, { page });
          if (!result || result.page !== page || typeof result.hasNextPage !== 'boolean' ||
              !Array.isArray(result.items) || result.items.length > MAX_CHAPTERS_PER_PAGE) fail();
          for (const value of result.items) {
            const book = checked(value, value?.id, seriesId);
            first ||= book;
            if (book.completed !== true && (book.page > 1 || book.started === true))
              return { book: overlay(book, items) };
            if (book.completed === true) completed ||= book;
          }
          if (!result.hasNextPage) break;
        }
        const fallback = completed || first;
        return { book: fallback ? overlay(fallback, items) : null };
      });
    },
    async continue(who) {
      return serial(who, async () => {
        const items = await read(who);
        const result = [];
        // One newest chapter per manga before probing access. Keep the complete history on disk.
        const seenSeries = new Set();
        const candidates = items.filter(entry => {
          if (seenSeries.has(entry.seriesId)) return false;
          seenSeries.add(entry.seriesId);
          return true;
        }).slice(0, MAX_LOOKUPS);
        for (const entry of candidates) {
          try {
            const book = checked(await reader.book(who, entry.id), entry.id, entry.seriesId);
            result.push(overlay(book, items));
            if (result.length === 8) break;
          } catch (error) { if (!unavailable(error)) throw error; }
        }
        return { items: result };
      });
    },
  };
}
