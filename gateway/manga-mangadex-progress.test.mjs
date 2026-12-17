import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnectedMangaReader } from './integrations/manga-connected-readers.mjs';

test('MangaDex progress stays separate by account and reading language, with no download fallback', async t => {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'streamio-md-progress-'));
  t.after(() => rm(dataDirectory, { recursive: true, force: true }));
  const manga = '11111111-1111-1111-1111-111111111111';
  const chapter = '22222222-2222-2222-2222-222222222222';
  const adapters = ['en', 'ar'].map(language => {
    const id = `md-${language}-${chapter}`, seriesId = `md-${language}-${manga}`;
    const item = { id, seriesId, title: 'Original fixture', pageCount: 3, page: 1, completed: false, downloadable: false };
    return { source: `mangadex-${language}`, progressScope: `public:mangadex:${language}:v1`,
      status: async () => ({ available: true }),
      series: async () => ({ items: [{ id: seriesId, title: item.title }], page: 1, hasNextPage: false }),
      firstBook: async () => ({ ...item }), book: async () => ({ ...item }),
      books: async () => ({ items: [{ ...item }], page: 1, hasNextPage: false }),
      neighbors: async () => ({ previous: null, next: null }),
    };
  });
  const reader = createConnectedMangaReader({ dataDirectory, mangadexReaders: adapters,
    registry: { list: async () => [] }, local: { continue: async () => ({ items: [] }),
      download: async () => { assert.fail('Public chapter must never reach local downloads'); } } });
  const owner = 'a'.repeat(64), other = 'b'.repeat(64);
  assert.deepEqual(reader.mangadexSources, ['mangadex-en', 'mangadex-ar']);
  const seriesId = (await reader.series(owner, { source: 'mangadex-en' })).items[0].id;
  const first = await reader.resume(owner, seriesId);
  await reader.progress(owner, first.book.id, { page: 2, completed: false, position: { offset: 0.3, mode: 'paged', direction: 'rtl', fit: 'width' } });
  assert.equal((await reader.resume(owner, seriesId)).book.page, 2);
  assert.equal((await reader.resume(other, seriesId)).book.page, 1);
  assert.equal((await reader.resume(owner, `md-ar-${manga}`)).book.page, 1);
  assert.throws(() => reader.download(owner, first.book.id), error => error.code === 'reader_not_found');
  assert.throws(() => reader.pageSource(owner, first.book.id, 1), error => error.code === 'reader_not_found');
});
