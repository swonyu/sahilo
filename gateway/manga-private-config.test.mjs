import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, writeFileSync, chmodSync, symlinkSync, linkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { loadConfiguredKomgaReader, loadConfiguredSuwayomiReader, loadConfiguredPrivateReader } from './integrations/manga-private-config.mjs';

const A = createHash('sha256').update('synthetic-account-a').digest('hex');
const B = createHash('sha256').update('synthetic-account-b').digest('hex');
const fixture = t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'streamio-private-reader-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filename = join(directory, 'manga-private-sources.json');
  const config = { version: 1, baseUrl: 'https://library.example/komga', accounts: {
    [A]: { apiKey: 'synthetic-key-a' }, [B]: { apiKey: 'synthetic-key-b' },
  } };
  const save = (value = config) => writeFileSync(filename, JSON.stringify(value), { mode: 0o600 });
  save();
  return { directory, filename, config, save };
};
const rejected = error => error.code === 'PRIVATE_READER_CONFIG_INVALID' &&
  error.message === 'Private manga reader configuration is invalid or not protected.';

test('configuration is disabled by default without filesystem or network work', () => {
  for (const filename of [undefined, null, '']) {
    assert.equal(loadConfiguredKomgaReader({ filename }), null);
    assert.equal(loadConfiguredSuwayomiReader({ filename }), null);
    assert.equal(loadConfiguredPrivateReader({ komgaFilename: filename, suwayomiFilename: filename }), null);
  }
});
test('protected config creates account-specific credentials and redacted startup event', t => {
  const f = fixture(t), logs = [];
  let options;
  const result = loadConfiguredKomgaReader({ filename: f.filename,
    readerFactory: value => { options = value; return { marker: true }; }, logger: { info: value => logs.push(JSON.parse(value)) } });
  assert.equal(result.marker, true);
  assert.equal(result.hasAccount(A), true);
  assert.equal(result.hasAccount(B), true);
  assert.equal(result.hasAccount('unknown'), false);
  assert.equal(result.hasAccount({ toString: () => A }), false);
  assert.equal(options.baseUrl, f.config.baseUrl);
  assert.deepEqual(options.authorizationFor(A), { 'X-API-Key': 'synthetic-key-a' });
  assert.deepEqual(options.authorizationFor(B), { 'X-API-Key': 'synthetic-key-b' });
  assert.equal(options.authorizationFor('unknown'), null);
  options.authorizationFor(A)['X-API-Key'] = 'changed';
  assert.equal(options.authorizationFor(A)['X-API-Key'], 'synthetic-key-a');
  assert.deepEqual(logs, [{ surface: 'manga', event: 'private_reader_configured', accounts: 2 }]);
});
test('configuration rejects shared keys, unknown fields, unsafe identities and header injection', t => {
  const f = fixture(t);
  const cases = [
    { ...f.config, sharedKey: 'synthetic' },
    { ...f.config, version: 2 },
    { ...f.config, accounts: {} },
    { ...f.config, accounts: { username: { apiKey: 'synthetic-key-a' } } },
    { ...f.config, accounts: { [A]: { apiKey: 'synthetic-key-a', admin: true } } },
    { ...f.config, accounts: { [A]: { apiKey: 'synthetic-key-a' }, [B]: { apiKey: 'synthetic-key-a' } } },
    { ...f.config, accounts: { [A]: { apiKey: 'synthetic\r\nHeader: bad' } } },
  ];
  for (const config of cases) { f.save(config); assert.throws(() => loadConfiguredKomgaReader({ filename: f.filename }), rejected); }
});
test('production adapter validates private URLs before any remote call', t => {
  const f = fixture(t);
  for (const baseUrl of ['http://library.example', 'https://127.0.0.1', 'https://10.0.0.1', 'https://user:private@library.example', 'https://library.example?key=private']) {
    f.save({ ...f.config, baseUrl });
    assert.throws(() => loadConfiguredKomgaReader({ filename: f.filename }), rejected);
  }
});
test('real adapter uses each stable account own key and unconfigured accounts make no request', async t => {
  const f = fixture(t), calls = [];
  const { createKomgaReader } = await import('./integrations/manga-reader.mjs');
  const reader = loadConfiguredKomgaReader({ filename: f.filename, logger: { info() {} },
    readerFactory: options => createKomgaReader({ ...options, fetchImpl: async (url, init) => {
      calls.push({ pathname: new URL(url).pathname, credential: init.headers.get('X-API-Key') });
      return new Response(JSON.stringify({ content: [], number: 0, last: true }), { headers: { 'content-type': 'application/json' } });
    } }),
  });
  assert.equal((await reader.status(A)).available, true);
  assert.equal((await reader.status(B)).available, true);
  assert.equal((await reader.status('c'.repeat(64))).available, false);
  assert.deepEqual(calls.map(call => call.credential), ['synthetic-key-a', 'synthetic-key-b']);
  assert.match(reader.progressScope, /^komga:[a-f0-9]{64}$/);
});
test('unprotected, linked, oversized, malformed and missing config fail without leaking values', t => {
  const f = fixture(t);
  chmodSync(f.filename, 0o644);
  assert.throws(() => loadConfiguredKomgaReader({ filename: f.filename }), rejected);
  chmodSync(f.filename, 0o600);
  const alias = join(f.directory, 'alias.json'); symlinkSync(f.filename, alias);
  assert.throws(() => loadConfiguredKomgaReader({ filename: alias }), rejected);
  const hard = join(f.directory, 'hard.json'); linkSync(f.filename, hard);
  assert.throws(() => loadConfiguredKomgaReader({ filename: f.filename }), rejected);
  rmSync(hard);
  for (const content of ['{secret malformed', 'x'.repeat(65537)]) {
    writeFileSync(f.filename, content);
    assert.throws(() => loadConfiguredKomgaReader({ filename: f.filename }), rejected);
  }
  assert.throws(() => loadConfiguredKomgaReader({ filename: join(f.directory, 'absent.json') }), rejected);
  assert.throws(() => loadConfiguredKomgaReader({ filename: 'relative.json' }), rejected);
});

const suwayomiConfig = () => ({ version: 1, baseUrl: 'https://library.example/suwayomi', accountId: A,
  approvedMangaIds: [1, 3], pagePreparationApproved: true,
  credentials: { username: 'synthetic-reader', password: 'synthetic-password' } });

test('Suwayomi protected config maps one account and passes only reviewed activation fields', t => {
  const f = fixture(t), config = suwayomiConfig(), logs = [];
  f.save(config);
  let options;
  const reader = loadConfiguredSuwayomiReader({ filename: f.filename,
    readerFactory: value => { options = value; return { marker: true }; }, logger: { info: value => logs.push(JSON.parse(value)) } });
  assert.equal(reader.marker, true);
  assert.equal(options.accountId, A);
  assert.equal(options.allowLocalhostHttp, false);
  assert.equal(options.pagePreparationApproved, true);
  assert.deepEqual(options.approvedMangaIds, [1, 3]);
  assert.equal(options.authorizationFor(B), null);
  assert.equal(options.authorizationFor({ toString: () => A }), null);
  const expected = 'Basic ' + Buffer.from('synthetic-reader:synthetic-password').toString('base64');
  assert.deepEqual(options.authorizationFor(A), { Authorization: expected });
  options.authorizationFor(A).Authorization = 'changed';
  assert.equal(options.authorizationFor(A).Authorization, expected);
  assert.deepEqual(logs, [{ surface: 'manga', event: 'private_reader_configured', accounts: 1 }]);
  const real = loadConfiguredPrivateReader({ suwayomiFilename: f.filename, logger: { info() {} } });
  assert.equal(real.hasAccount(A), true); assert.equal(real.hasAccount(B), false);
  assert.equal(real.localProgressOnly, true);
  assert.equal(typeof real.progress, 'undefined');
  assert.equal(typeof real.download, 'undefined');
});

test('Suwayomi rejects extra accounts, ambiguous IDs, missing consent and all local production URLs', t => {
  const f = fixture(t), config = suwayomiConfig();
  const cases = [
    { ...config, accounts: { [B]: config.credentials } }, { ...config, accountId: [A, B] },
    { ...config, accountId: A + '\n' }, { ...config, version: 2 },
    { ...config, pagePreparationApproved: false }, { ...config, pagePreparationApproved: 'true' },
    { ...config, allowLocalhostHttp: true }, { ...config, fetchImpl: 'untrusted' },
    ...[[], [1, 1], ['1'], [0], [2147483648], Array.from({ length: 257 }, (_, i) => i + 1)]
      .map(approvedMangaIds => ({ ...config, approvedMangaIds })),
    ...['http://127.0.0.1:18211', 'http://localhost:18211', 'http://library.example', 'https://127.0.0.1',
      'https://10.0.0.1', 'https://[::1]', 'https://library.local', 'https://user:secret@library.example',
      'https://library.example?secret=x', 'https://library.example/#token']
      .map(baseUrl => ({ ...config, baseUrl })),
    ...[{ username: 'user:other', password: 'secret' }, { username: 'user', password: 'secret\n' },
      { username: 'user\r\n', password: 'secret' }, { username: 'user', password: 'secret', token: 'unknown' },
      { username: 'user', password: '' }].map(credentials => ({ ...config, credentials })),
  ];
  for (const value of cases) {
    f.save(value);
    assert.throws(() => loadConfiguredSuwayomiReader({ filename: f.filename }), rejected);
  }
});

test('Suwayomi uses the same protected-file checks and never accepts unprotected activation', t => {
  const f = fixture(t); f.save(suwayomiConfig());
  chmodSync(f.filename, 0o644);
  assert.throws(() => loadConfiguredSuwayomiReader({ filename: f.filename }), rejected);
  chmodSync(f.filename, 0o600);
  const alias = join(f.directory, 'suwayomi-alias.json'); symlinkSync(f.filename, alias);
  assert.throws(() => loadConfiguredSuwayomiReader({ filename: alias }), rejected);
  const hard = join(f.directory, 'suwayomi-hard.json'); linkSync(f.filename, hard);
  assert.throws(() => loadConfiguredSuwayomiReader({ filename: f.filename }), rejected);
  rmSync(hard);
  for (const content of ['{private malformed', 'x'.repeat(65537)]) {
    writeFileSync(f.filename, content);
    assert.throws(() => loadConfiguredSuwayomiReader({ filename: f.filename }), rejected);
  }
  assert.throws(() => loadConfiguredSuwayomiReader({ filename: f.directory }), rejected);
  assert.throws(() => loadConfiguredSuwayomiReader({ filename: 'relative.json' }), rejected);
});

test('private reader selector rejects two configurations before touching files', () => {
  assert.throws(() => loadConfiguredPrivateReader({ komgaFilename: '/absent-komga',
    suwayomiFilename: '/absent-suwayomi' }), rejected);
});

test('connected same-title private editions stay account-scoped after saved state is warm and access is revoked', async t => {
  const f = fixture(t), calls = [], saved = new Map();
  const { createKomgaReader } = await import('./integrations/manga-reader.mjs');
  const { createConnectedMangaReader } = await import('./integrations/manga-connected-readers.mjs');
  let revokedA = false;
  const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
  const listing = items => json({ content: items, number: 0, last: true });
  const privateReader = loadConfiguredKomgaReader({ filename: f.filename, logger: { info() {} },
    readerFactory: options => createKomgaReader({ ...options, fetchImpl: async (url, init) => {
      const key = init.headers.get('X-API-Key'), who = key === 'synthetic-key-a' ? A : key === 'synthetic-key-b' ? B : null;
      assert(who); calls.push({ who, path: new URL(url).pathname, cache: init.cache });
      const suffix = who === A ? 'a' : 'b', seriesId = `edition-${suffix}`, id = `chapter-${suffix}`;
      const path = new URL(url).pathname.replace('/komga/api/v1/', '');
      const allowed = who !== A || !revokedA;
      const book = { id, seriesId, metadata: { title: 'Same title: chapter' },
        media: { status: 'READY', pagesCount: 10 }, readProgress: saved.get(who) };
      if (path === 'series/list') return listing(allowed ? [{ id: seriesId, metadata: { title: 'Same title' } }] : []);
      if (path === 'books/list') {
        const requested = JSON.parse(init.body).condition.seriesId.value;
        return listing(allowed && requested === seriesId ? [book] : []);
      }
      if (!allowed || !path.startsWith(`books/${id}`)) return new Response(null, { status: 404 });
      if (path === `books/${id}/read-progress` && init.method === 'PATCH') {
        saved.set(who, JSON.parse(init.body)); return new Response(null, { status: 204 });
      }
      if (path === `books/${id}`) return json(book);
      throw new Error('Unexpected fixture request');
    } }),
  });
  const connected = () => createConnectedMangaReader({ privateReader, dataDirectory: f.directory,
    registry: { list: async () => [] }, local: { continue: async () => ({ items: [] }) } });
  const reader = connected(), query = { source: 'private', q: 'Same title', page: 1 };
  const [editionA] = (await reader.series(A, query)).items, [editionB] = (await reader.series(B, query)).items;
  assert.notEqual(editionA.id, editionB.id); assert.equal(editionA.title, editionB.title);
  assert.equal(editionA.source, 'private'); assert.equal(editionB.source, 'private');
  const chapterA = (await reader.resume(A, editionA.id)).book;
  await reader.progress(A, chapterA.id, { page: 4, completed: false, position: { offset: 0.37, mode: 'webtoon', direction: 'rtl', fit: 'width' } });
  const warm = connected(), before = calls.length;
  assert.equal((await warm.resume(A, editionA.id)).book.position.offset, 0.37);
  assert(calls.length > before, 'warm saved state must reauthorize upstream');
  assert.equal((await warm.series(B, query)).items[0].hasResume, false);
  assert.equal((await warm.resume(B, editionB.id)).book.page, 1);
  assert.deepEqual(await warm.resume(B, editionA.id), { book: null });
  await assert.rejects(warm.book(B, chapterA.id), error => error.code === 'reader_not_found');
  assert.deepEqual(await warm.continue(B), { items: [] });
  revokedA = true;
  assert.deepEqual((await warm.series(A, query)).items, []);
  assert.deepEqual(await warm.resume(A, editionA.id), { book: null });
  assert.deepEqual(await warm.continue(A), { items: [] });
  await assert.rejects(warm.book(A, chapterA.id), error => error.code === 'reader_not_found');
  assert.equal((await warm.resume(B, editionB.id)).book.page, 1);
  assert(calls.every(call => call.cache === 'no-store'));
});
