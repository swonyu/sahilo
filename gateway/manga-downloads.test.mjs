import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('./manga/downloads.js', import.meta.url), 'utf8');
const context = vm.createContext({ Blob, Uint8Array, DataView });
vm.runInContext(source, context);
const { create, limits } = context.StreamioDownloads;
const A = 'a'.repeat(64), B = 'b'.repeat(64);
const tick = callback => setImmediate(callback);

// Minimal transactional IDB fixture: writes commit only on complete, abort discards snapshots.
function fakeIDB() {
  const databases = new Map();
  const fake = { databases, transactionCount: 0, failCommit: null, failOpen: null, open(name) {
    const request = {};
    tick(() => {
      if (fake.failOpen) { request.error = fake.failOpen; request.onerror(); return; }
      const fresh = !databases.has(name);
      if (fresh) databases.set(name, new Map());
      request.result = {
        close() {}, createObjectStore() {},
        transaction() {
          fake.transactionCount++;
          const data = new Map(databases.get(name));
          let pending = 0, aborted = false, scheduled = false;
          const tx = { error: null,
            abort() { if (aborted) return; aborted = true; tick(() => tx.onabort?.()); },
            objectStore() {
              function operation(fn) {
                const req = {}; pending++;
                tick(() => {
                  if (aborted) return;
                  try { req.result = fn(); req.onsuccess?.(); }
                  catch (error) { tx.error = error; tx.onerror?.(); tx.abort(); }
                  pending--; finish();
                });
                return req;
              }
              return {
                getAll: () => operation(() => [...data.values()]),
                get: id => operation(() => data.get(id)),
                put: row => operation(() => { data.set(row.bookId, row); fake.onPut?.(); }),
                delete: id => operation(() => data.delete(id))
              };
            }
          };
          function finish() {
            if (pending || scheduled || aborted) return;
            scheduled = true;
            tick(() => {
              if (aborted) return;
              if (fake.failCommit) { tx.error = fake.failCommit; tx.abort(); return; }
              databases.set(name, data); tx.oncomplete?.();
            });
          }
          tick(finish);
          return tx;
        }
      };
      if (fresh) request.onupgradeneeded?.();
      fake.onOpen?.();
      request.onsuccess();
    });
    return request;
  }};
  return fake;
}
function zip() {
  const bytes = new Uint8Array(111), v = new DataView(bytes.buffer);
  const u16 = (p, x) => v.setUint16(p, x, true), u32 = (p, x) => v.setUint32(p, x, true);
  u32(0, 0x04034b50); u16(4, 20); u32(18, 1); u32(22, 1); u16(26, 5);
  bytes.set(new TextEncoder().encode('1.jpg'), 30); bytes[35] = 42;
  u32(36, 0x02014b50); u16(40, 20); u32(56, 1); u32(60, 1); u16(64, 5);
  bytes.set(new TextEncoder().encode('1.jpg'), 82);
  u32(87, 0x06054b50); u16(95, 1); u16(97, 1); u32(99, 51); u32(103, 36); u16(107, 2);
  return new Blob([bytes], { type: 'application/vnd.comicbook+zip' });
}
const entry = (overrides = {}) => ({ bookId: 'book_1', title: 'Starter', filename: 'Starter.cbz', blob: zip(), ...overrides });
const code = expected => error => error.code === expected;

test('validates opaque scope and browser support', async () => {
  for (const scope of ['', 'user@example.com', '../path', A.toUpperCase(), null]) assert.throws(() => create(scope), code('downloads_invalid_scope'));
  await assert.rejects(create(A, { indexedDB: null }).list(), code('downloads_unsupported'));
});

test('save/get/list/remove persist only the scoped original Blob and safe metadata', async () => {
  const indexedDB = fakeIDB(), a = create(A, { indexedDB, now: () => 123 }), b = create(B, { indexedDB });
  const original = entry();
  const saved = await a.save({ ...original, scope: B, byteSize: 999, savedAt: 999, extra: 'discard' });
  assert.deepEqual({ ...saved }, { bookId: 'book_1', title: 'Starter', filename: 'Starter.cbz', byteSize: original.blob.size, savedAt: 123 });
  assert.equal((await a.list()).length, 1);
  assert.equal((await b.list()).length, 0);
  assert.equal(await b.get('book_1'), null);
  const read = await a.get('book_1');
  assert.deepEqual(await read.blob.arrayBuffer(), await original.blob.arrayBuffer());
  assert.equal('blob' in (await a.list())[0], false);
  await b.remove('book_1'); assert.equal((await a.list()).length, 1);
  await a.save(entry({ title: 'Replacement' })); assert.equal((await a.list()).length, 1);
  await a.remove('book_1'); assert.equal(await a.get('book_1'), null);
});

test('rejects unsafe IDs, filenames, titles and non-Blob data before storing', async () => {
  const indexedDB = fakeIDB(), store = create(A, { indexedDB });
  for (const bad of [null, entry({ bookId: '../x' }), entry({ bookId: 'x/y' }), entry({ title: '\u202Ehidden' }), entry({ title: '' }), entry({ title: 'a'.repeat(301) }), entry({ filename: '../bad.cbz' }), entry({ filename: 'file.zip' }), entry({ filename: 'a.cbz.exe' }), entry({ filename: 'a\\b.cbz' }), entry({ blob: { size: 2 } })]) {
    await assert.rejects(store.save(bad), code('downloads_invalid_entry'));
  }
  await assert.rejects(store.get('bad/id'), code('downloads_invalid_entry'));
  await assert.rejects(store.remove('bad/id'), code('downloads_invalid_entry'));
  assert.equal(indexedDB.databases.size, 0);
});

test('rejects non-ZIP, truncated, forged directory and inconsistent local bytes', async () => {
  const store = create(A, { indexedDB: fakeIDB() });
  for (const blob of [new Blob(), new Blob(['PK\x03\x04not an archive']), new Blob(['<html>login</html>']), zip().slice(0, 80)]) {
    await assert.rejects(store.save(entry({ blob })), code('downloads_invalid_archive'));
  }
  for (const offset of [0, 18, 30, 36, 64, 95, 103]) {
    const bytes = new Uint8Array(await zip().arrayBuffer()); bytes[offset] ^= 0xff;
    await assert.rejects(store.save(entry({ blob: new Blob([bytes]) })), code('downloads_invalid_archive'));
  }
});

test('32 MiB file, 100 MiB aggregate and 100 entry limits include replacement semantics', async () => {
  const indexedDB = fakeIDB(), store = create(A, { indexedDB });
  await assert.rejects(store.save(entry({ blob: new Blob([new Uint8Array(limits.maxFileBytes + 1)]) })), code('downloads_file_limit'));
  await store.save(entry());
  const rows = indexedDB.databases.get(`streamio-manga-downloads-v1-${A}`);
  rows.set('other', { ...entry({ bookId: 'other' }), byteSize: limits.maxTotalBytes, savedAt: 1 });
  await assert.rejects(store.save(entry()), code('downloads_total_limit'));
  rows.delete('other');
  for (let i = 0; i < 99; i++) rows.set(`id${i}`, { ...entry({ bookId: `id${i}` }), byteSize: 111, savedAt: i });
  await assert.rejects(store.save(entry({ bookId: 'new' })), code('downloads_entry_limit'));
  await store.save(entry({ title: 'Replace existing at limit' }));
  assert.equal((await store.list()).length, 100);
});

test('aborted/quota transactions never report success or commit a put/delete', async () => {
  const indexedDB = fakeIDB(), store = create(A, { indexedDB });
  await store.save(entry());
  indexedDB.failCommit = Object.assign(new Error('full'), { name: 'QuotaExceededError' });
  await assert.rejects(store.save(entry({ bookId: 'new' })), code('downloads_quota'));
  await assert.rejects(store.remove('book_1'), code('downloads_quota'));
  indexedDB.failCommit = null;
  assert.equal(await store.get('new'), null); assert.equal((await store.list()).length, 1);
  indexedDB.failCommit = new Error('aborted');
  await assert.rejects(store.save(entry()), code('downloads_storage'));
  indexedDB.failOpen = new Error('disabled');
  await assert.rejects(store.list(), code('downloads_storage'));
});

const canceled = error => error.name === 'AbortError' && error.code === 'downloads_aborted';

test('pre-aborted save and abort during ZIP validation never open a transaction', async () => {
  const indexedDB = fakeIDB(), store = create(A, { indexedDB });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(store.save(entry(), { signal: controller.signal }), canceled);
  let release;
  const blob = zip();
  const bytes = await blob.arrayBuffer();
  blob.arrayBuffer = () => new Promise(resolve => { release = resolve; });
  const during = new AbortController();
  const pending = store.save(entry({ blob }), { signal: during.signal });
  during.abort(); release(bytes);
  await assert.rejects(pending, canceled);
  assert.equal(indexedDB.transactionCount, 0);
  assert.equal(indexedDB.databases.size, 0);
});

test('abort while IndexedDB opens prevents transaction creation', async () => {
  const indexedDB = fakeIDB(), store = create(A, { indexedDB }), controller = new AbortController();
  indexedDB.onOpen = () => controller.abort();
  await assert.rejects(store.save(entry(), { signal: controller.signal }), canceled);
  assert.equal(indexedDB.transactionCount, 0);
  indexedDB.onOpen = null;
  assert.equal((await store.list()).length, 0);
});

test('abort after put but before commit discards write and reports AbortError', async () => {
  const indexedDB = fakeIDB(), store = create(A, { indexedDB }), controller = new AbortController();
  await store.save(entry());
  indexedDB.onPut = () => controller.abort();
  await assert.rejects(store.save(entry({ title: 'Canceled replacement' }), { signal: controller.signal }), canceled);
  indexedDB.onPut = null;
  assert.equal((await store.get('book_1')).title, 'Starter');
  const successful = new AbortController();
  await store.save(entry({ title: 'Confirmed' }), { signal: successful.signal });
  successful.abort();
  assert.equal((await store.get('book_1')).title, 'Confirmed');
});
