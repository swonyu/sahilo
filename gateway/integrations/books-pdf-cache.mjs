import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { createWriteStream } from 'node:fs';
import { mkdir, open, lstat, readdir, realpath, rename, rm, utimes } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isOpenIntroPdf } from './books-openintro.mjs';
import { bookPdfByteLimit, MAX_REVIEWED_PDF_BYTES } from './books-publisher-links.mjs';

export const BOOK_PDF_CACHE_FILE_LIMIT = MAX_REVIEWED_PDF_BYTES;
export const BOOK_PDF_CACHE_TOTAL_LIMIT = 256 * 1024 * 1024;
export const BOOK_PDF_CACHE_COUNT_LIMIT = 4;
export const BOOK_PDF_CACHE_TIMEOUT_MS = 90_000;

const idPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const pdfNamePattern = /^([a-f0-9]{64})\.pdf$/;
const tempNamePattern = /^\.([a-f0-9]{64})\.([a-f0-9]{16})\.tmp$/;
const abortError = () => Object.assign(new Error('books_cache_cancelled'), { code: 'books_cache_cancelled' });

function cacheError(code) { return Object.assign(new Error(code), { code }); }
function ownedByCurrentUser(info) { return typeof process.getuid !== 'function' || Number(info.uid) === process.getuid(); }
const fileIdentity = info => `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
const safePinnedFile = info => info.isFile() && !info.isSymbolicLink() && ownedByCurrentUser(info) && !(info.mode & 0o077n);

function bookKey(book) {
  if (!book || (!['doab', 'obp'].includes(book.providerId) && !isOpenIntroPdf(book)) || !idPattern.test(book.id || '') ||
      typeof book.pdfUrl !== 'string' || !/^https:\/\//i.test(book.pdfUrl)) throw cacheError('invalid_book');
  if (book.pdfSha256 !== undefined && !/^[a-f0-9]{64}$/.test(book.pdfSha256)) throw cacheError('invalid_book');
  const key = createHash('sha256').update(book.id).update('\0').update(book.pdfUrl);
  // A changed publisher revision must never reuse a prior edition's disk copy.
  if (book.pdfSha256) key.update('\0').update(book.pdfSha256);
  return key.digest('hex');
}

function privateDirectory(path, { allowCreate = false } = {}) {
  return (async () => {
    const absolute = resolve(path);
    const parentPath = dirname(absolute);
    let parent;
    try { parent = await lstat(parentPath); }
    catch (error) { if (error.code !== 'ENOENT' || !allowCreate) throw error; await mkdir(parentPath, { recursive: true, mode: 0o700 }); parent = await lstat(parentPath); }
    if (!parent.isDirectory() || parent.isSymbolicLink() || (parent.mode & 0o022) || !ownedByCurrentUser(parent)) throw cacheError('unsafe_cache_parent');
    const resolvedParent = await realpath(parentPath);
    let directory;
    try { directory = await lstat(absolute); }
    catch (error) {
      if (error.code !== 'ENOENT' || !allowCreate) throw error;
      try { await mkdir(absolute, { mode: 0o700 }); }
      catch (mkdirError) { if (mkdirError.code !== 'EEXIST') throw mkdirError; }
      directory = await lstat(absolute);
    }
    if (!directory.isDirectory() || directory.isSymbolicLink() || (directory.mode & 0o077) || !ownedByCurrentUser(directory)) throw cacheError('unsafe_cache_directory');
    const resolvedDirectory = await realpath(absolute);
    if (resolvedDirectory !== join(resolvedParent, absolute.slice(parentPath.length + 1))) throw cacheError('unsafe_cache_directory');
    return absolute;
  })();
}

function validateOptions({ maxFiles, maxBytes, maxFileBytes }) {
  if (!Number.isInteger(maxFiles) || maxFiles < 1 || maxFiles > BOOK_PDF_CACHE_COUNT_LIMIT ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 5 || maxBytes > BOOK_PDF_CACHE_TOTAL_LIMIT ||
      !Number.isSafeInteger(maxFileBytes) || maxFileBytes < 5 || maxFileBytes > BOOK_PDF_CACHE_FILE_LIMIT || maxFileBytes > maxBytes) {
    throw new TypeError('invalid_books_cache_limits');
  }
}

function byteGuard(expectedBytes, maximum, expectedSha256) {
  const digest = expectedSha256 ? createHash('sha256') : null;
  let received = 0;
  let prefix = Buffer.alloc(0);
  let checked = false;
  return new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      if (received > expectedBytes || received > maximum) return callback(cacheError('books_cache_size_rejected'));
      digest?.update(chunk);
      if (!checked) {
        const fromChunk = 5 - prefix.length;
        prefix = Buffer.concat([prefix, chunk.subarray(0, fromChunk)]);
        if (prefix.length < 5) return callback();
        if (prefix.toString('ascii') !== '%PDF-') return callback(cacheError('books_cache_signature_rejected'));
        checked = true;
        this.push(prefix);
        prefix = null;
        if (chunk.length > fromChunk) this.push(chunk.subarray(fromChunk));
      } else this.push(chunk);
      callback();
    },
    flush(callback) {
      if (!checked) return callback(cacheError('books_cache_signature_rejected'));
      if (received !== expectedBytes) return callback(cacheError('books_cache_truncated'));
      if (digest && digest.digest('hex') !== expectedSha256) return callback(cacheError('books_cache_checksum_rejected'));
      callback();
    },
  });
}

async function inspectCache(directory, maxFileBytes) {
  const entries = [];
  for (const name of await readdir(directory)) {
    const temp = tempNamePattern.exec(name);
    const pdf = pdfNamePattern.exec(name);
    if (!temp && !pdf) throw cacheError('unsafe_cache_entry');
    const path = join(directory, name);
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || !ownedByCurrentUser(info) || (info.mode & 0o077)) throw cacheError('unsafe_cache_entry');
    if (temp) { await rm(path, { force: true }); continue; }
    if (info.size < 5 || info.size > maxFileBytes) { await rm(path, { force: true }); continue; }
    entries.push({ key: pdf[1], path, bytes: info.size, mtimeMs: info.mtimeMs });
  }
  return entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
}

export function createBooksPdfCache({ directory, maxFiles = BOOK_PDF_CACHE_COUNT_LIMIT,
  maxBytes = BOOK_PDF_CACHE_TOTAL_LIMIT, maxFileBytes = BOOK_PDF_CACHE_FILE_LIMIT,
  timeoutMs = BOOK_PDF_CACHE_TIMEOUT_MS } = {}) {
  validateOptions({ maxFiles, maxBytes, maxFileBytes });
  const byteLimit = book => Math.min(maxFileBytes, bookPdfByteLimit(book));
  if (typeof directory !== 'string' || !directory || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > BOOK_PDF_CACHE_TIMEOUT_MS) throw new TypeError('invalid_books_cache_options');
  const inFlight = new Map();
  const leases = new Map();
  const verified = new Map();
  let activeKey = null;
  let cacheLock = Promise.resolve();

  async function cachedPdf(directory, key, expectedBytes, maxFileBytes, onFound = null, expectedSha256, signal) {
    const path = join(directory, `${key}.pdf`);
    const cancelled = () => { if (signal?.aborted) throw abortError(); };
    const discard = async () => {
      verified.delete(path);
      if (leases.has(path)) throw cacheError('books_cache_entry_busy');
      await rm(path, { force: true });
      return null;
    };
    try {
      cancelled();
      const info = await lstat(path, { bigint: true });
      if (!safePinnedFile(info)) throw cacheError('unsafe_cache_entry');
      const bytes = Number(info.size);
      if (bytes < 5 || bytes > maxFileBytes || (expectedBytes && expectedBytes !== bytes)) return await discard();
      const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      try {
        const opened = await handle.stat({ bigint: true });
        if (!safePinnedFile(opened) || fileIdentity(opened) !== fileIdentity(info)) throw cacheError('unsafe_cache_entry');
        const prefix = Buffer.alloc(5);
        const { bytesRead } = await handle.read(prefix, 0, 5, 0);
        if (bytesRead !== 5 || prefix.toString('ascii') !== '%PDF-') return await discard();
        const memo = verified.get(path);
        if (expectedSha256 && (memo?.digest !== expectedSha256 || memo.identity !== fileIdentity(opened))) {
          verified.delete(path);
          const digest = createHash('sha256');
          const buffer = Buffer.alloc(Math.min(bytes, 64 * 1024));
          let position = 0;
          while (position < bytes) {
            cancelled();
            const chunk = await handle.read(buffer, 0, Math.min(buffer.length, bytes - position), position);
            if (!chunk.bytesRead) return await discard();
            digest.update(buffer.subarray(0, chunk.bytesRead));
            position += chunk.bytesRead;
          }
          if (digest.digest('hex') !== expectedSha256) return await discard();
        }
        cancelled();
        const after = await handle.stat({ bigint: true });
        const named = await lstat(path, { bigint: true });
        if (!safePinnedFile(after) || !safePinnedFile(named) || fileIdentity(after) !== fileIdentity(opened) ||
            fileIdentity(named) !== fileIdentity(opened)) throw cacheError('books_cache_changed');
        if (expectedSha256) {
          // Do not touch mtime/ctime after verification: that could hide a concurrent
          // modification. Keep warm-hit LRU in this bounded, instance-local memo.
          verified.delete(path);
          verified.set(path, { digest: expectedSha256, identity: fileIdentity(after), usedAt: Date.now() });
          while (verified.size > maxFiles) verified.delete(verified.keys().next().value);
        } else {
          const now = new Date();
          await utimes(path, now, now);
        }
      } finally { await handle.close(); }
      cancelled();
      const result = { path, bytes };
      onFound?.(result);
      return result;
    } catch (error) {
      verified.delete(path);
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async function withCacheLock(operation) {
    const previous = cacheLock;
    let release;
    cacheLock = new Promise(resolveLock => { release = resolveLock; });
    await previous;
    try { return await operation(); }
    finally { release(); }
  }

  function createLease(entry, bookId) {
    leases.set(entry.path, (leases.get(entry.path) || 0) + 1);
    let released = false;
    return Object.freeze({
      path: entry.path, bytes: entry.bytes, bookId,
      release() {
        if (released) return;
        released = true;
        const count = (leases.get(entry.path) || 1) - 1;
        if (count) leases.set(entry.path, count); else leases.delete(entry.path);
      },
    });
  }

  function requestTaskLease(task, bookId, signal) {
    if (signal?.aborted) return Promise.reject(abortError());
    if (task.entry) return Promise.resolve(createLease(task.entry, bookId));
    return new Promise((resolveLease, rejectLease) => {
      const waiter = { active: true, resolve: resolveLease, reject: rejectLease, signal, onAbort: null };
      waiter.onAbort = () => {
        if (!waiter.active) return;
        waiter.active = false;
        task.leaseWaiters.delete(waiter);
        rejectLease(abortError());
        if (task.leaseWaiters.size === 0 && task.waiters === 0 && !task.done) task.controller.abort();
      };
      task.leaseWaiters.add(waiter);
      signal?.addEventListener('abort', waiter.onAbort, { once: true });
      task.promise?.catch(error => {
        if (!waiter.active) return;
        waiter.active = false;
        signal?.removeEventListener('abort', waiter.onAbort);
        task.leaseWaiters.delete(waiter);
        rejectLease(error);
      });
    }).then(lease => {
      if (signal?.aborted) { lease.release(); throw abortError(); }
      return lease;
    });
  }

  async function makeRoom(cacheDirectory, key, incomingBytes) {
    // A generic book's smaller admission limit must not delete a larger leased edition.
    const entries = await inspectCache(cacheDirectory, BOOK_PDF_CACHE_FILE_LIMIT);
    entries.sort((a, b) => (verified.get(a.path)?.usedAt ?? a.mtimeMs) - (verified.get(b.path)?.usedAt ?? b.mtimeMs));
    let count = entries.length, total = entries.reduce((sum, item) => sum + item.bytes, 0);
    const existing = entries.find(item => item.key === key);
    if (existing) {
      if (leases.has(existing.path)) throw cacheError('books_cache_entry_busy');
      count--; total -= existing.bytes; await rm(existing.path, { force: true });
    }
    for (const entry of entries) {
      if (count + 1 <= maxFiles && total + incomingBytes <= maxBytes) break;
      if (entry.key === key) continue;
      if (leases.has(entry.path)) continue;
      await rm(entry.path, { force: true });
      count--; total -= entry.bytes;
    }
    if (count + 1 > maxFiles || total + incomingBytes > maxBytes) throw cacheError('books_cache_full');
  }

  async function writeBook(book, key, { fetchPdf, signal }) {
    const maximum = byteLimit(book);
    const cacheDirectory = await privateDirectory(directory, { allowCreate: true });
    const known = Number.isSafeInteger(book.pdfBytes) ? book.pdfBytes : null;
    const existing = await withCacheLock(() => cachedPdf(cacheDirectory, key, known, maximum, null, book.pdfSha256, signal));
    if (existing) return { ...existing, bookId: book.id };
    if (signal?.aborted) throw abortError();
    const pendingResponse = Promise.resolve().then(() => fetchPdf({ signal }));
    const response = await new Promise((resolveResponse, rejectResponse) => {
      let settled = false;
      const aborted = () => {
        if (settled) return;
        settled = true;
        rejectResponse(signal.reason || abortError());
      };
      if (signal.aborted) { aborted(); return; }
      signal.addEventListener('abort', aborted, { once: true });
      pendingResponse.then(value => {
        if (settled || signal.aborted) { value?.stream?.destroy?.(); return; }
        settled = true; signal.removeEventListener('abort', aborted); resolveResponse(value);
      }, error => {
        if (settled) return;
        settled = true; signal.removeEventListener('abort', aborted); rejectResponse(error);
      });
    });
    const stream = response?.stream;
    const bytes = response?.bytes;
    if (!stream || typeof stream.pipe !== 'function' || !Number.isSafeInteger(bytes) || bytes < 5 || bytes > maximum || bytes > maxBytes || (known && bytes !== known)) {
      stream?.destroy?.(); throw cacheError('books_cache_response_rejected');
    }
    if (signal?.aborted) { stream.destroy(); throw signal.reason || abortError(); }
    try { await withCacheLock(() => makeRoom(cacheDirectory, key, bytes)); }
    catch (error) { stream.destroy?.(); throw error; }
    if (signal?.aborted) { stream.destroy(); throw signal.reason || abortError(); }
    const temporary = join(cacheDirectory, `.${key}.${randomBytes(8).toString('hex')}.tmp`);
    const temp = createWriteStream(temporary, { flags: 'wx', mode: 0o600 });
    try {
      await pipeline(stream, byteGuard(bytes, maximum, book.pdfSha256), temp, { signal });
      const info = await lstat(temporary);
      if (!info.isFile() || info.isSymbolicLink() || info.size !== bytes || (info.mode & 0o077)) throw cacheError('books_cache_write_rejected');
      await rename(temporary, join(cacheDirectory, `${key}.pdf`));
      return { path: join(cacheDirectory, `${key}.pdf`), bytes, bookId: book.id };
    } catch (error) {
      stream.destroy?.();
      // Rename consumes the temporary file. On failure keep the original rejection
      // and record only the cleanup code, since filesystem errors include paths.
      try { await rm(temporary, { force: true }); }
      catch (cleanupError) {
        if (error instanceof Error && cleanupError?.code && cleanupError.code !== 'ENOENT') {
          Reflect.defineProperty(error, 'cleanupCode', { value: cleanupError.code });
        }
      }
      throw error;
    }
  }

  function subscribe(task, signal) {
    task.waiters++;
    let settled = false;
    return new Promise((resolvePromise, rejectPromise) => {
      const cleanup = () => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        task.waiters--;
        if (task.waiters === 0 && task.leaseWaiters.size === 0 && !task.done) task.controller.abort();
      };
      const onAbort = () => { cleanup(); rejectPromise(abortError()); };
      if (signal?.aborted) { onAbort(); return; }
      signal?.addEventListener('abort', onAbort, { once: true });
      task.promise.then(value => { if (!settled) { cleanup(); resolvePromise(value); } }, error => { if (!settled) { cleanup(); rejectPromise(error); } });
    });
  }

  async function ensureInternal(book, { fetchPdf, signal } = {}, acquire = false) {
      const key = bookKey(book);
      if (typeof fetchPdf !== 'function') throw new TypeError('fetchPdf is required');
      if (book.pdfBytes !== undefined && (!Number.isSafeInteger(book.pdfBytes) || book.pdfBytes < 5 || book.pdfBytes > byteLimit(book))) throw cacheError('invalid_book_size');
      if (signal?.aborted) throw abortError();
      const cacheDirectory = await privateDirectory(directory, { allowCreate: true });
      let immediateLease;
      const existing = await withCacheLock(() => cachedPdf(cacheDirectory, key, Number.isSafeInteger(book.pdfBytes) ? book.pdfBytes : null, byteLimit(book),
        entry => { if (acquire) immediateLease = createLease(entry, book.id); }, book.pdfSha256, signal));
      if (existing) {
        if (acquire) {
          if (signal?.aborted) { immediateLease.release(); throw abortError(); }
          return immediateLease;
        }
        return { ...existing, bookId: book.id };
      }
      const current = inFlight.get(key);
      if (current) return acquire ? requestTaskLease(current, book.id, signal) : subscribe(current, signal);
      if (activeKey) throw Object.assign(cacheError('books_cache_busy'), { retryAfterMs: 1000, upstreamThrottle: false });
      activeKey = key;
      const controller = new AbortController();
      const task = { controller, waiters: 0, done: false, promise: null, entry: null, leaseWaiters: new Set() };
      inFlight.set(key, task);
      const leasePromise = acquire ? requestTaskLease(task, book.id, signal) : null;
      if (acquire && signal?.aborted) controller.abort();
      const timeout = setTimeout(() => controller.abort(cacheError('books_cache_timeout')), timeoutMs);
      task.promise = writeBook(book, key, { fetchPdf, signal: controller.signal })
        .then(entry => {
          task.entry = entry;
          for (const waiter of Array.from(task.leaseWaiters)) {
            if (!waiter.active) continue;
            if (waiter.signal?.aborted) { waiter.onAbort(); continue; }
            waiter.active = false;
            waiter.signal?.removeEventListener('abort', waiter.onAbort);
            task.leaseWaiters.delete(waiter);
            waiter.resolve(createLease(entry, book.id));
          }
          return entry;
        })
        .catch(error => { if (controller.signal.reason?.code === 'books_cache_timeout') throw controller.signal.reason; throw error; })
        .finally(() => { clearTimeout(timeout); task.done = true; if (activeKey === key) activeKey = null; inFlight.delete(key); });
      task.promise.catch(error => {
        for (const waiter of Array.from(task.leaseWaiters)) {
          if (!waiter.active) continue;
          waiter.active = false;
          waiter.signal?.removeEventListener('abort', waiter.onAbort);
          task.leaseWaiters.delete(waiter);
          waiter.reject(error);
        }
      });
      return acquire ? leasePromise : subscribe(task, signal);
  }

  async function checkedEnsure(book, options, acquire) {
    const maximum = byteLimit(book), expected = book.pdfBytes;
    const entry = await ensureInternal(book, options, acquire);
    // Same-key fills can be shared, but every subscriber retains its own admission policy.
    if (entry.bytes > maximum || (Number.isSafeInteger(expected) && entry.bytes !== expected)) {
      entry.release?.();
      throw cacheError('books_cache_size_rejected');
    }
    return entry;
  }

  return Object.freeze({
    ensure(book, options) { return checkedEnsure(book, options, false); },
    ensureAndAcquire(book, options) { return checkedEnsure(book, options, true); },
    async get(book) {
      const key = bookKey(book);
      const cacheDirectory = await privateDirectory(directory, { allowCreate: true });
      const result = await withCacheLock(() => cachedPdf(cacheDirectory, key, Number.isSafeInteger(book.pdfBytes) ? book.pdfBytes : null, byteLimit(book), null, book.pdfSha256));
      return result ? { ...result, bookId: book.id } : null;
    },
    async acquire(book) {
      const key = bookKey(book);
      const cacheDirectory = await privateDirectory(directory, { allowCreate: true });
      let lease;
      const result = await withCacheLock(() => cachedPdf(cacheDirectory, key, Number.isSafeInteger(book.pdfBytes) ? book.pdfBytes : null, byteLimit(book),
        entry => { lease = createLease(entry, book.id); }, book.pdfSha256));
      return result ? lease : null;
    },
    limits: Object.freeze({ maxFiles, maxBytes, maxFileBytes, timeoutMs }),
  });
}
