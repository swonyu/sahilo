import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createBooksPdfCache } from './books-pdf-cache.mjs';

const pdf = (length = 40) => { const header = Buffer.from('%PDF-1.7\n'); return Buffer.concat([header, Buffer.alloc(length - header.length, 0x41)]); };
const book = (id, pdfBytes) => ({ providerId: 'doab', id, pdfUrl: `https://library.oapen.org/bitstream/${id}.pdf`, ...(pdfBytes ? { pdfBytes } : {}) });
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };

test('in-flight subscribers retain their own size class and rejected leases do not prevent eviction', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'streamio-books-pdf-class-'));
  const leases = [], entered = deferred(), release = deferred();
  try {
    // Exercise the actual cache and registry policy with a synthetic reviewed edition.
    // Only the unrelated OpenIntro predicate is stubbed; no private PDF is needed.
    await mkdir(join(parent, 'data'), { mode: 0o700 });
    for (const name of ['books-pdf-cache.mjs', 'books-publisher-links.mjs']) {
      await copyFile(new URL(name, import.meta.url), join(parent, name));
    }
    await copyFile(new URL('data/reviewed-pdf-archives.json', import.meta.url), join(parent, 'data', 'reviewed-pdf-archives.json'));
    await writeFile(join(parent, 'books-openintro.mjs'), 'export const isOpenIntroPdf = () => false;\n');
    const bytes = 64 * 1024 * 1024 + 1;
    const header = Buffer.from('%PDF-1.7\n'), block = Buffer.alloc(64 * 1024, 0x41);
    function* chunks() {
      yield header;
      for (let remaining = bytes - header.length; remaining > 0; remaining -= block.length) {
        yield block.subarray(0, Math.min(remaining, block.length));
      }
    }
    const digest = createHash('sha256');
    for (const chunk of chunks()) digest.update(chunk);
    const record = { ...book('doab-reviewed-large', bytes), doi: '10.11647/obp.9999',
      sourceUrl: 'https://directory.doabooks.org/handle/20.500.12854/999999',
      pdfUrl: 'https://zenodo.org/records/999999/files/00000000-0000-0000-0000-000000000001_book.pdf',
      pdfSha256: digest.digest('hex'), pdfSource: { name: 'Open Book Publishers · Zenodo', url: 'https://zenodo.org/records/999999' } };
    await writeFile(join(parent, 'data', 'obp-pdf-links.json'), JSON.stringify({ books: [{
      id: record.id, doi: record.doi, sourceUrl: record.sourceUrl, pdfUrl: record.pdfUrl,
      pdfBytes: bytes, pdfSha256: record.pdfSha256, archiveUrl: record.pdfSource.url,
    }] }));
    const { createBooksPdfCache: createIsolatedCache } = await import(pathToFileURL(join(parent, 'books-pdf-cache.mjs')).href);
    const cache = createIsolatedCache({ directory: join(parent, 'cache'), maxFiles: 2 });
    let requests = 0;
    const first = cache.ensureAndAcquire(record, { fetchPdf: async () => {
      requests++; entered.resolve(); await release.promise;
      return { stream: Readable.from(chunks(), { objectMode: false, highWaterMark: 64 * 1024 }), bytes };
    } });
    await entered.promise;
    const unknownSize = { ...record };
    delete unknownSize.pdfBytes;
    const unexpectedFetch = async () => { throw new Error('subscriber must share the held fill'); };
    const subscribers = Promise.allSettled([
      cache.ensure({ ...unknownSize, doi: '10.11647/obp.0000' }, { fetchPdf: unexpectedFetch }),
      cache.ensureAndAcquire({ ...unknownSize, sourceUrl: record.sourceUrl + '-other' }, { fetchPdf: unexpectedFetch }),
    ]);
    await new Promise(resolve => setTimeout(resolve, 20));
    release.resolve();
    const held = await first; leases.push(held);
    const results = await subscribers;
    for (const result of results) if (result.status === 'fulfilled' && result.value.release) leases.push(result.value);
    assert.equal(requests, 1);
    assert.deepEqual(results.map(result => result.status), ['rejected', 'rejected'],
      'a smaller-class caller must not receive the registered larger entry or lease');
    for (const result of results) assert.match(result.reason.code || result.reason.message, /invalid_book_size|books_cache_size_rejected/);

    const small = pdf(40), fetchSmall = async () => ({ stream: Readable.from([small]), bytes: small.length });
    await new Promise(resolve => setTimeout(resolve, 10));
    const second = await cache.ensure(book('doab-small-second', 40), { fetchPdf: fetchSmall });
    assert.equal((await stat(held.path)).size, bytes, 'a generic fill must preserve the larger active lease');
    held.release();
    await new Promise(resolve => setTimeout(resolve, 10));
    await cache.ensure(book('doab-small-third', 40), { fetchPdf: fetchSmall });
    await assert.rejects(stat(held.path), error => error.code === 'ENOENT', 'rejected subscribers must not leak leases');
    assert.equal((await stat(second.path)).size, 40);
    assert.equal((await readdir(join(parent, 'cache'))).length, 2);
  } finally {
    release.resolve();
    for (const lease of leases) lease.release();
    await rm(parent, { recursive: true, force: true });
  }
});

for (const recreate of [false, true]) test(`pinned cache rejects same-size persisted corruption (${recreate ? 'recreated' : 'same'} instance)`, async () => {
  const f = await fixture();
  try {
    const source = pdf(256), changed = Buffer.from(source); changed[200] = 0x42;
    const record = { ...book('doab-persisted-digest', source.length), pdfSha256: createHash('sha256').update(source).digest('hex') };
    let requests = 0;
    const fetchPdf = async () => { requests++; return { stream: Readable.from([source]), bytes: source.length }; };
    const stored = await f.cache.ensure(record, { fetchPdf });
    assert.ok(await f.cache.get(record), 'prime the verification memo');
    await writeFile(stored.path, changed);
    const cache = recreate ? createBooksPdfCache({ directory: f.directory }) : f.cache;
    assert.equal(await cache.acquire(record), null, 'corruption must not produce a lease');
    const recovered = await cache.ensureAndAcquire(record, { fetchPdf });
    assert.deepEqual(await readFile(recovered.path), source);
    assert.equal(requests, 2);
    recovered.release();
  } finally { await f.close(); }
});

test('unchanged pinned cache hits reuse full-digest verification', async t => {
  const f = await fixture();
  try {
    const source = pdf(150000);
    const record = { ...book('doab-memoized-digest', source.length), pdfSha256: createHash('sha256').update(source).digest('hex') };
    await f.cache.ensure(record, { fetchPdf: async () => ({ stream: Readable.from([source]), bytes: source.length }) });
    const prototype = Object.getPrototypeOf(createHash('sha256')), original = prototype.update;
    let hashedBytes = 0;
    t.mock.method(prototype, 'update', function (chunk, ...args) {
      if (Buffer.isBuffer(chunk)) hashedBytes += chunk.length;
      return original.call(this, chunk, ...args);
    });
    const fresh = createBooksPdfCache({ directory: f.directory });
    assert.ok(await fresh.get(record));
    assert.equal(hashedBytes, source.length, 'first persisted hit hashes the whole file');
    for (let i = 0; i < 3; i++) {
      const lease = await fresh.ensureAndAcquire(record, { fetchPdf: async () => { throw new Error('must not fetch'); } });
      lease.release();
    }
    assert.equal(hashedBytes, source.length, 'range-style repeated leases do not hash again');
  } finally { t.mock.restoreAll(); await f.close(); }
});

test('rejects a pinned file changed while its digest is being verified', async t => {
  const f = await fixture();
  try {
    const source = pdf(200), changed = Buffer.from(source); changed[100] = 0x42;
    const record = { ...book('doab-changing-digest', source.length), pdfSha256: createHash('sha256').update(source).digest('hex') };
    const stored = await f.cache.ensure(record, { fetchPdf: async () => ({ stream: Readable.from([source]), bytes: source.length }) });
    const prototype = Object.getPrototypeOf(createHash('sha256')), original = prototype.update;
    let modified = false;
    t.mock.method(prototype, 'update', function (chunk, ...args) {
      const result = original.call(this, chunk, ...args);
      if (Buffer.isBuffer(chunk) && !modified) { modified = true; writeFileSync(stored.path, changed); }
      return result;
    });
    await assert.rejects(f.cache.acquire(record), error => error.code === 'books_cache_changed');
    assert.equal(modified, true);
    t.mock.restoreAll();
    assert.equal(await f.cache.get(record), null, 'a rejected digest is never memoized');
  } finally { t.mock.restoreAll(); await f.close(); }
});

test('corruption never evicts an active lease or grants a new one', async () => {
  const f = await fixture();
  try {
    const source = pdf(200), changed = Buffer.from(source); changed[100] = 0x42;
    const record = { ...book('doab-leased-digest', source.length), pdfSha256: createHash('sha256').update(source).digest('hex') };
    const held = await f.cache.ensureAndAcquire(record, { fetchPdf: async () => ({ stream: Readable.from([source]), bytes: source.length }) });
    await writeFile(held.path, changed);
    await assert.rejects(f.cache.acquire(record), error => error.code === 'books_cache_entry_busy');
    assert.deepEqual(await readFile(held.path), changed, 'the active lease retains its path until release');
    held.release();
    assert.equal(await f.cache.acquire(record), null);
  } finally { await f.close(); }
});

test('pinned warm hits retain LRU priority without invalidating their digest memo', async () => {
  const f = await fixture({ maxFiles: 2, maxFileBytes: 40, maxBytes: 80 });
  try {
    const source = pdf(), digest = createHash('sha256').update(source).digest('hex');
    const first = { ...book('doab-pinned-lru-first', source.length), pdfSha256: digest };
    const second = { ...book('doab-pinned-lru-second', source.length), pdfSha256: digest };
    const add = record => f.cache.ensure(record, { fetchPdf: async () => ({ stream: Readable.from([source]), bytes: source.length }) });
    await add(first);
    await new Promise(resolve => setTimeout(resolve, 5));
    await add(second);
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(await f.cache.get(first));
    await add(book('doab-unpinned-lru-third', source.length));
    assert.ok(await f.cache.get(first));
    assert.equal(await f.cache.get(second), null);
  } finally { await f.close(); }
});

test('publisher checksum rejects a same-size substituted PDF before caching and isolates revisions', async () => {
  const f = await fixture();
  try {
    const first = pdf(), second = Buffer.from(first); second[second.length - 1] = 0x42;
    const hash = value => createHash('sha256').update(value).digest('hex');
    const record = { ...book('doab-pinned', first.length), pdfSha256: hash(first) };
    await assert.rejects(f.cache.ensure(record, { fetchPdf: async () => ({ stream: Readable.from([second]), bytes: second.length }) }),
      error => error.code === 'books_cache_checksum_rejected');
    assert.deepEqual(await readdir(f.directory), []);
    const stored = await f.cache.ensure(record, { fetchPdf: async () => ({ stream: Readable.from([first]), bytes: first.length }) });
    assert.deepEqual(await readFile(stored.path), first);
    const revised = await f.cache.ensure({ ...record, pdfSha256: hash(second) }, { fetchPdf: async () => ({ stream: Readable.from([second]), bytes: second.length }) });
    assert.notEqual(revised.path, stored.path);
    assert.deepEqual(await readFile(revised.path), second);
  } finally { await f.close(); }
});

async function fixture(options = {}) {
  const parent = await mkdtemp(join(tmpdir(), 'streamio-books-pdf-cache-'));
  const directory = join(parent, 'book-pdf-cache');
  return { parent, directory, cache: createBooksPdfCache({ directory, ...options }), close: () => rm(parent, { recursive: true, force: true }) };
}

test('streams one verified licensed PDF to a private file and reuses it', async () => {
  const f = await fixture();
  try {
    const source = pdf(), record = book('doab-valid', source.length);
    let requests = 0;
    const fetchPdf = async () => { requests++; return { stream: Readable.from([source.subarray(0, 2), source.subarray(2, 5), source.subarray(5)]), bytes: source.length }; };
    const stored = await f.cache.ensure(record, { fetchPdf });
    assert.equal(stored.bytes, source.length);
    assert.equal(stored.bookId, record.id);
    assert.deepEqual(await readFile(stored.path), source);
    assert.equal((await stat(stored.path)).mode & 0o777, 0o600);
    const reused = await f.cache.ensure(record, { fetchPdf: async () => { requests++; throw new Error('should_not_fetch'); } });
    assert.equal(reused.path, stored.path);
    assert.equal(requests, 1);
  } finally { await f.close(); }
});

test('rejects HTML, bad signatures, truncated bodies and mismatched advertised lengths', async () => {
  const f = await fixture();
  try {
    const invalid = [
      { id: 'doab-html', body: Buffer.from('<html>not a PDF</html>'), advertised: Buffer.byteLength('<html>not a PDF</html>'), code: 'books_cache_signature_rejected' },
      { id: 'doab-signature', body: Buffer.from('NOTPDF payload'), advertised: 14, code: 'books_cache_signature_rejected' },
      { id: 'doab-truncated', body: pdf(20), advertised: 30, code: 'books_cache_truncated' },
      { id: 'doab-mismatch', body: pdf(20), advertised: 20, metadataBytes: 21, code: 'books_cache_response_rejected' },
    ];
    for (const sample of invalid) {
      const record = book(sample.id, sample.metadataBytes);
      await assert.rejects(f.cache.ensure(record, { fetchPdf: async () => ({ stream: Readable.from([sample.body]), bytes: sample.advertised }) }), error => error.code === sample.code);
    }
    assert.deepEqual((await readdir(f.directory)).filter(name => name.endsWith('.pdf')), []);
    assert.deepEqual((await readdir(f.directory)).filter(name => name.endsWith('.tmp')), []);
  } finally { await f.close(); }
});

async function denyTempRemoval(t) {
  const f = await fixture();
  const remove = fs.rm;
  t.after(async () => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    await f.close();
  });
  let attempts = 0;
  t.mock.method(fs, 'rm', async (path, options) => {
    if (typeof path === 'string' && path.startsWith(f.directory) && path.endsWith('.tmp')) {
      attempts++;
      throw Object.assign(new Error(`cannot remove ${path}`), { code: 'EACCES', path });
    }
    return remove(path, options);
  });
  syncBuiltinESMExports();
  return { ...f, get attempts() { return attempts; } };
}

test('failed temporary removal preserves the PDF rejection without disclosing the path', async t => {
  const f = await denyTempRemoval(t);
  const body = Buffer.from('invalid PDF'), record = book('doab-invalid-signature');
  const fetchPdf = async () => ({ stream: Readable.from([body]), bytes: body.length });
  await assert.rejects(f.cache.ensureAndAcquire(record, { fetchPdf }), error => {
    assert.equal(error.code, 'books_cache_signature_rejected');
    assert.equal(error.message, error.code);
    assert.equal(error.cleanupCode, 'EACCES');
    assert.deepEqual(JSON.parse(JSON.stringify(error)), { code: error.code });
    return true;
  });
  assert.equal(f.attempts, 1);
  assert.equal(await f.cache.acquire(record), null);
});

test('failed temporary removal preserves an upstream stream abort and its cause', async t => {
  const f = await denyTempRemoval(t);
  const upstream = new AbortController();
  const stream = new Readable({ signal: upstream.signal, read() { upstream.abort(); } });
  await assert.rejects(f.cache.ensure(book('doab-upstream-abort'), { fetchPdf: async () => ({ stream, bytes: 40 }) }), error => {
    assert.equal(error.code, 'ABORT_ERR');
    assert.equal(error.cause, upstream.signal.reason);
    assert.equal(error.cleanupCode, 'EACCES');
    return true;
  });
  assert.equal(f.attempts, 1);
});

test('a successful rename needs no temporary removal', async t => {
  const f = await denyTempRemoval(t);
  const body = pdf(), record = book('doab-committed');
  const fetchPdf = async () => ({ stream: Readable.from([body]), bytes: body.length });
  const entry = await f.cache.ensure(record, { fetchPdf });
  assert.equal(f.attempts, 0);
  assert.deepEqual(await readFile(entry.path), body);
});

test('enforces the per-file byte cap before writing', async () => {
  const f = await fixture({ maxFileBytes: 32, maxBytes: 64 });
  try {
    const record = book('doab-large');
    await assert.rejects(f.cache.ensure(record, { fetchPdf: async () => ({ stream: Readable.from([pdf(40)]), bytes: 40 }) }), error => error.code === 'books_cache_response_rejected');
    assert.deepEqual((await readdir(f.directory)).filter(name => name.endsWith('.pdf')), []);
  } finally { await f.close(); }
});

test('coalesces same-book downloads and one cancelled subscriber does not cancel another', async () => {
  const f = await fixture();
  try {
    const record = book('doab-coalesce'), source = pdf(), entered = deferred(), release = deferred();
    let requests = 0, sourceSignal;
    const fetchPdf = async ({ signal }) => { requests++; sourceSignal = signal; entered.resolve(); await release.promise; return { stream: Readable.from([source]), bytes: source.length }; };
    const firstController = new AbortController();
    const first = f.cache.ensure(record, { fetchPdf, signal: firstController.signal });
    await entered.promise;
    const second = f.cache.ensure(record, { fetchPdf, signal: AbortSignal.timeout(5000) });
    await new Promise(resolve => setTimeout(resolve, 5));
    firstController.abort();
    await assert.rejects(first, error => error.code === 'books_cache_cancelled');
    assert.equal(sourceSignal.aborted, false);
    release.resolve();
    const stored = await second;
    assert.equal(requests, 1);
    assert.deepEqual(await readFile(stored.path), source);
  } finally { await f.close(); }
});

test('serializes different origin downloads and returns a short busy retry', async () => {
  const f = await fixture();
  try {
    const release = deferred(), entered = deferred();
    const first = f.cache.ensure(book('doab-first'), { fetchPdf: async () => { entered.resolve(); await release.promise; const body = pdf(); return { stream: Readable.from([body]), bytes: body.length }; } });
    await entered.promise;
    let secondFetchCalled = false;
    await assert.rejects(f.cache.ensure(book('doab-second'), { fetchPdf: async () => { secondFetchCalled = true; } }), error => error.code === 'books_cache_busy' && error.retryAfterMs === 1000 && error.upstreamThrottle === false);
    assert.equal(secondFetchCalled, false);
    release.resolve();
    await first;
  } finally { await f.close(); }
});

test('uses LRU eviction and never exceeds file-count or aggregate-byte limits', async () => {
  const f = await fixture({ maxFiles: 2, maxBytes: 80, maxFileBytes: 64 });
  try {
    const add = id => { const body = pdf(); return f.cache.ensure(book(id), { fetchPdf: async () => ({ stream: Readable.from([body]), bytes: body.length }) }); };
    const first = await add('doab-lru-first');
    await new Promise(resolve => setTimeout(resolve, 15));
    const second = await add('doab-lru-second');
    const lease = await f.cache.acquire(book('doab-lru-first'));
    assert.ok(lease);
    await new Promise(resolve => setTimeout(resolve, 15));
    await add('doab-lru-third');
    assert.ok(await f.cache.get(book('doab-lru-first')));
    assert.equal(await f.cache.get(book('doab-lru-second')), null);
    assert.ok(await f.cache.get(book('doab-lru-third')));
    const files = (await readdir(f.directory)).filter(name => name.endsWith('.pdf'));
    assert.equal(files.length, 2);
    assert.ok(files.length * pdf().length <= 80);
    assert.equal((await stat(first.path)).size, pdf().length);
    assert.equal(second.bytes, pdf().length);
    lease.release(); lease.release();
  } finally { await f.close(); }
});

test('ensureAndAcquire pins a warm hit before another title can evict it', async () => {
  const f = await fixture({ maxFiles: 1, maxBytes: 40, maxFileBytes: 40 });
  try {
    const firstBook = book('doab-atomic-first'), secondBook = book('doab-atomic-second');
    const source = pdf(40);
    await f.cache.ensure(firstBook, { fetchPdf: async () => ({ stream: Readable.from([source]), bytes: source.length }) });

    const entered = deferred(), release = deferred();
    const secondFill = f.cache.ensure(secondBook, { fetchPdf: async () => {
      entered.resolve(); await release.promise;
      return { stream: Readable.from([source]), bytes: source.length };
    } });
    await entered.promise;

    const lease = await f.cache.ensureAndAcquire(firstBook, { fetchPdf: async () => { throw new Error('warm cache must not fetch'); } });
    assert.deepEqual(await readFile(lease.path), source);
    release.resolve();
    await assert.rejects(secondFill, error => error.code === 'books_cache_full');
    assert.deepEqual(await readFile(lease.path), source);
    lease.release();
  } finally { await f.close(); }
});

test('ensureAndAcquire coalesces leases and only aborts the source after the last subscriber leaves', async () => {
  const f = await fixture();
  try {
    const record = book('doab-lease-cancel'), entered = deferred();
    let sourceSignal;
    const fetchPdf = ({ signal }) => {
      sourceSignal = signal; entered.resolve();
      return new Promise(() => {});
    };
    const firstController = new AbortController(), secondController = new AbortController();
    const first = f.cache.ensureAndAcquire(record, { fetchPdf, signal: firstController.signal });
    await entered.promise;
    const second = f.cache.ensureAndAcquire(record, { fetchPdf, signal: secondController.signal });
    await new Promise(resolve => setTimeout(resolve, 5));
    firstController.abort();
    await assert.rejects(first, error => error.code === 'books_cache_cancelled');
    assert.equal(sourceSignal.aborted, false);
    secondController.abort();
    await assert.rejects(second, error => error.code === 'books_cache_cancelled');
    assert.equal(sourceSignal.aborted, true);
  } finally { await f.close(); }
});

test('coalesces concurrent first opens while creating the cold cache directory', async () => {
  const f = await fixture();
  try {
    const record = book('doab-cold-start'), source = pdf(), entered = deferred(), release = deferred();
    let requests = 0;
    const fetchPdf = async () => { requests++; entered.resolve(); await release.promise; return { stream: Readable.from([source]), bytes: source.length }; };
    const opens = Array.from({ length: 12 }, () => f.cache.ensureAndAcquire(record, { fetchPdf }));
    await entered.promise;
    await new Promise(resolve => setTimeout(resolve, 10));
    release.resolve();
    const leases = await Promise.all(opens);
    assert.equal(requests, 1);
    assert.equal(new Set(leases.map(lease => lease.path)).size, 1);
    for (const lease of leases) lease.release();
  } finally { await f.close(); }
});

test('an aborted warm-hit subscriber releases its provisional lease', async () => {
  const f = await fixture({ maxFiles: 1, maxBytes: 40, maxFileBytes: 40 });
  try {
    const firstBook = book('doab-warm-abort'), secondBook = book('doab-after-abort'), source = pdf(40);
    await f.cache.ensure(firstBook, { fetchPdf: async () => ({ stream: Readable.from([source]), bytes: source.length }) });
    const controller = new AbortController();
    const warm = f.cache.ensureAndAcquire(firstBook, { signal: controller.signal, fetchPdf: async () => { throw new Error('must use cache'); } });
    controller.abort();
    await assert.rejects(warm, error => error.code === 'books_cache_cancelled');
    const next = await f.cache.ensureAndAcquire(secondBook, { fetchPdf: async () => ({ stream: Readable.from([source]), bytes: source.length }) });
    assert.deepEqual(await readFile(next.path), source);
    next.release();
  } finally { await f.close(); }
});

test('destroys an origin stream when cache capacity rejects publication', async () => {
  const f = await fixture({ maxFiles: 1, maxBytes: 40, maxFileBytes: 40 });
  try {
    const source = pdf(40), firstBook = book('doab-held'), secondBook = book('doab-rejected');
    await f.cache.ensure(firstBook, { fetchPdf: async () => ({ stream: Readable.from([source]), bytes: source.length }) });
    const lease = await f.cache.acquire(firstBook);
    let destroyed = false;
    const stream = new Readable({ read() {}, destroy(error, callback) { destroyed = true; callback(error); } });
    await assert.rejects(f.cache.ensureAndAcquire(secondBook, { fetchPdf: async () => ({ stream, bytes: source.length }) }), error => error.code === 'books_cache_full');
    assert.equal(destroyed, true);
    lease.release();
  } finally { await f.close(); }
});

test('rejects a symlinked cache directory', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'streamio-books-pdf-cache-link-'));
  const target = join(parent, 'target'); const directory = join(parent, 'linked-cache');
  const body = pdf();
  try {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(target, { mode: 0o700 });
    await symlink(target, directory);
    const cache = createBooksPdfCache({ directory });
    await assert.rejects(cache.ensure(book('doab-linked'), { fetchPdf: async () => ({ stream: Readable.from([body]), bytes: body.length }) }), error => error.code === 'unsafe_cache_directory');
  } finally { await rm(parent, { recursive: true, force: true }); }
});

test('aborts a stalled stream at the cache timeout and removes its temporary file', async () => {
  const f = await fixture({ timeoutMs: 40 });
  try {
    const stalled = new Readable({ read() {} });
    const fetching = f.cache.ensure(book('doab-timeout'), { fetchPdf: async ({ signal }) => {
      signal.addEventListener('abort', () => stalled.destroy(signal.reason), { once: true });
      return { stream: stalled, bytes: 40 };
    } });
    await assert.rejects(fetching, error => error.code === 'books_cache_timeout');
    assert.deepEqual((await readdir(f.directory)).filter(name => name.endsWith('.pdf') || name.endsWith('.tmp')), []);
  } finally { await f.close(); }
});
