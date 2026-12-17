import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createOpenComicReader } from './integrations/open-comic-reader.mjs';

async function fixture(t) {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'reader-test-'));
  t.after(() => rm(dataDirectory, { recursive: true, force: true }));
  const options = { dataDirectory, fetchImpl() { assert.fail('A local sample must never contact a provider.'); } };
  return () => createOpenComicReader(options);
}
const first = '1'.repeat(64), second = '2'.repeat(64);

test('the local sample supports search and bounded PNG delivery', async t => {
  const create = await fixture(t);
  const reader = create();
  assert.equal((await reader.status(first)).available, true);
  const series = await reader.series(first, { q: 'COLOR' });
  assert.equal(series.items.length, 1);
  assert.equal((await reader.series(first, { q: 'no such series' })).items.length, 0);
  const [entry] = (await reader.books(first, series.items[0].id)).items;
  assert.equal(entry.pageCount, 2);
  assert.equal(entry.onlineOnly, false);
  assert.equal(entry.downloadable, false);
  assert.deepEqual(await reader.neighbors(first, entry.id), { previous: null, next: null });
  const pages = await Promise.all([1, 2].map(n => reader.page(first, entry.id, n)));
  for (const page of pages) {
    assert.equal(page.contentType, 'image/png');
    assert.equal(page.bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  }
  assert.notDeepEqual(pages[0].bytes, pages[1].bytes);
  await assert.rejects(reader.download(first, entry.id));
});
test('each account has independent progress after reopening', async t => {
  const create = await fixture(t);
  const reader = create(), id = 'color-study-e1';
  assert.equal((await reader.book(first, id)).page, 1);
  await reader.progress(first, id, { page: 2, completed: true });
  assert.equal((await create().book(first, id)).completed, true);
  assert.equal((await create().book(second, id)).completed, false);
  assert.equal((await create().book(second, id)).page, 1);
});
test('unknown identifiers, invalid accounts and invalid pages fail closed', async t => {
  const create = await fixture(t);
  const reader = create(), id = 'color-study-e1';
  for (const account of ['', 'viewer', null, '1'.repeat(63)]) await assert.rejects(reader.series(account));
  for (const name of ['../../secrets', 'other', 'file:///tmp', '']) {
    await assert.rejects(reader.page(first, name, 1));
    await assert.rejects(reader.book(first, name));
    await assert.rejects(reader.books(first, name));
  }
  for (const page of [0, -1, 3, 1.2, '2']) {
    await assert.rejects(reader.page(first, id, page));
    await assert.rejects(reader.progress(first, id, { page, completed: false }));
  }
  await assert.rejects(reader.progress(first, id, { page: 2, completed: 'true' }));
  await assert.rejects(reader.series(first, { q: 'a'.repeat(101) }));
  await assert.rejects(reader.series(first, { q: '\0' }));
});
