'use strict';
// Device-browser storage only. This module never fetches or saves to the system filesystem.
(() => {
  const MAX_FILE = 32 * 1024 * 1024;
  const MAX_TOTAL = 100 * 1024 * 1024;
  const MAX_ENTRIES = 100;
  const fail = (code, message) => Object.assign(new Error(message), { code });
  const abortError = () => Object.assign(fail('downloads_aborted', 'Download save was canceled.'), { name: 'AbortError' });
  const checkAbort = signal => { if (signal?.aborted) throw abortError(); };
  const idOK = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
  const metadata = row => ({ bookId: row.bookId, title: row.title, filename: row.filename, byteSize: row.byteSize, savedAt: row.savedAt });
  const storageError = error => error && error.code && typeof error.code === 'string' ? error : fail(
    error && error.name === 'QuotaExceededError' ? 'downloads_quota' : 'downloads_storage',
    error && error.name === 'QuotaExceededError' ? 'Browser storage is full. Remove a download and try again.' : 'Browser download storage is unavailable. Nothing was confirmed saved.');

  // Check the complete ZIP directory and local record boundaries without decompressing untrusted content.
  async function validateZip(blob, signal) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    checkAbort(signal);
    const view = new DataView(bytes.buffer);
    const u16 = p => view.getUint16(p, true);
    const u32 = p => view.getUint32(p, true);
    const bad = () => { throw fail('downloads_invalid_archive', 'The downloaded file is not a supported, intact CBZ archive.'); };
    if (bytes.length < 22 || u32(0) !== 0x04034b50) bad();
    let end = -1;
    for (let p = bytes.length - 22; p >= Math.max(0, bytes.length - 65557); p--) {
      if (u32(p) === 0x06054b50 && p + 22 + u16(p + 20) === bytes.length) { end = p; break; }
    }
    if (end < 0 || u16(end + 4) || u16(end + 6)) bad();
    const count = u16(end + 10), size = u32(end + 12), start = u32(end + 16);
    if (!count || count === 65535 || count !== u16(end + 8) || start + size !== end) bad();
    let p = start;
    const ranges = [];
    for (let i = 0; i < count; i++) {
      if (p + 46 > end || u32(p) !== 0x02014b50) bad();
      const flags = u16(p + 8), method = u16(p + 10), compressed = u32(p + 20);
      const nameLength = u16(p + 28), extra = u16(p + 30), comment = u16(p + 32), local = u32(p + 42);
      if (flags & 1 || ![0, 8].includes(method) || !nameLength || u16(p + 34) || compressed === 0xffffffff || u32(p + 24) === 0xffffffff) bad();
      if (p + 46 + nameLength + extra + comment > end || local + 30 > start || u32(local) !== 0x04034b50) bad();
      const localName = u16(local + 26), localExtra = u16(local + 28), data = local + 30 + localName + localExtra;
      if (localName !== nameLength || data + compressed > start || u16(local + 6) !== flags || u16(local + 8) !== method) bad();
      for (let j = 0; j < nameLength; j++) if (bytes[local + 30 + j] !== bytes[p + 46 + j]) bad();
      if (!(flags & 8) && (u32(local + 18) !== compressed || u32(local + 22) !== u32(p + 24) || u32(local + 14) !== u32(p + 16))) bad();
      ranges.push([local, data + compressed]);
      p += 46 + nameLength + extra + comment;
    }
    ranges.sort((a, b) => a[0] - b[0]);
    if (p !== end || ranges[0][0] !== 0) bad();
    for (let i = 1; i < ranges.length; i++) if (ranges[i][0] < ranges[i - 1][1]) bad();
  }

  function create(scope, options = {}) {
    if (typeof scope !== 'string' || !/^[a-f0-9]{64}$/.test(scope)) throw fail('downloads_invalid_scope', 'A signed-in account scope is required for downloads.');
    const indexedDB = Object.prototype.hasOwnProperty.call(options, 'indexedDB') ? options.indexedDB : globalThis.indexedDB;
    const now = options.now || Date.now;
    const checkId = id => { if (!idOK(id)) throw fail('downloads_invalid_entry', 'Invalid download book ID.'); };
    function open() {
      return new Promise((resolve, reject) => {
        if (!indexedDB || typeof indexedDB.open !== 'function') return reject(fail('downloads_unsupported', 'This browser does not support local download storage.'));
        let request;
        try { request = indexedDB.open(`streamio-manga-downloads-v1-${scope}`, 1); } catch (error) { reject(storageError(error)); return; }
        let blocked = false;
        request.onupgradeneeded = () => { request.result.createObjectStore('books', { keyPath: 'bookId' }); };
        request.onerror = () => reject(storageError(request.error));
        request.onblocked = () => { blocked = true; reject(fail('downloads_blocked', 'Close other Manga tabs and try download storage again.')); };
        request.onsuccess = () => {
          const db = request.result;
          if (blocked) { db.close(); return; }
          db.onversionchange = () => db.close();
          resolve(db);
        };
      });
    }
    async function transaction(mode, run, signal) {
      checkAbort(signal);
      const db = await open();
      return new Promise((resolve, reject) => {
        let tx, result, failure;
        const cleanup = () => { signal?.removeEventListener('abort', onSignalAbort); db.close(); };
        const onSignalAbort = () => {
          failure = abortError();
          try { tx.abort(); } catch (_) { cleanup(); reject(failure); }
        };
        try {
          checkAbort(signal);
          tx = db.transaction('books', mode);
          tx.oncomplete = () => { cleanup(); if (failure) reject(storageError(failure)); else resolve(result); };
          tx.onabort = () => { cleanup(); reject(storageError(failure || tx.error)); };
          tx.onerror = () => { failure = failure || tx.error; };
          signal?.addEventListener('abort', onSignalAbort, { once: true });
          const abort = error => { failure = error; tx.abort(); };
          run(tx.objectStore('books'), value => { result = value; }, abort);
        } catch (error) {
          if (tx) { try { tx.abort(); } catch (_) { /* Already closed. */ } }
          cleanup(); reject(storageError(error));
        }
      });
    }
    return Object.freeze({
      async list() {
        return transaction('readonly', (store, done) => {
          const request = store.getAll();
          request.onsuccess = () => done(request.result.map(metadata).sort((a, b) => b.savedAt - a.savedAt || a.bookId.localeCompare(b.bookId)));
        });
      },
      async get(bookId) {
        checkId(bookId);
        return transaction('readonly', (store, done) => {
          const request = store.get(bookId);
          request.onsuccess = () => done(request.result ? { ...metadata(request.result), blob: request.result.blob } : null);
        });
      },
      async remove(bookId) {
        checkId(bookId);
        return transaction('readwrite', (store, done) => { store.delete(bookId); done(); });
      },
      async save(entry, { signal } = {}) {
        checkAbort(signal);
        if (!entry || typeof entry !== 'object') throw fail('downloads_invalid_entry', 'Invalid download.');
        const { bookId, title, filename, blob } = entry;
        checkId(bookId);
        if (typeof title !== 'string' || !title.trim() || title.length > 300 || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(title) ||
            typeof filename !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 _-]{0,119}\.cbz$/.test(filename) || !(blob instanceof Blob)) {
          throw fail('downloads_invalid_entry', 'A valid title, safe .cbz filename, and file are required.');
        }
        if (blob.size > MAX_FILE) throw fail('downloads_file_limit', 'Each browser download must be 32 MiB or smaller.');
        await validateZip(blob, signal);
        checkAbort(signal);
        const savedAt = now();
        if (!Number.isSafeInteger(savedAt) || savedAt < 0) throw fail('downloads_invalid_entry', 'Invalid download save time.');
        const row = { bookId, title: title.trim(), filename, blob, byteSize: blob.size, savedAt };
        return transaction('readwrite', (store, done, abort) => {
          const request = store.getAll();
          request.onsuccess = () => {
            try {
              checkAbort(signal);
              const others = request.result.filter(item => item.bookId !== bookId);
              if (others.length >= MAX_ENTRIES) return abort(fail('downloads_entry_limit', 'Keep at most 100 browser downloads. Remove one first.'));
              if (others.reduce((sum, item) => sum + item.byteSize, blob.size) > MAX_TOTAL) return abort(fail('downloads_total_limit', 'Browser downloads are limited to 100 MiB per account. Remove a download first.'));
              store.put(row);
              done(metadata(row));
            } catch (error) { abort(error); }
          };
        }, signal);
      }
    });
  }
  globalThis.StreamioDownloads = Object.freeze({ create, limits: Object.freeze({ maxFileBytes: MAX_FILE, maxTotalBytes: MAX_TOTAL, maxEntries: MAX_ENTRIES }) });
})();
