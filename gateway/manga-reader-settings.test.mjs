import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
const source = await readFile(new URL('./manga/reader-settings.js', import.meta.url), 'utf8');
function fixture(storage = new Map()) {
  const window = { localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) } };
  vm.runInNewContext(source, { window });
  return { settings: window.StreamioReaderSettings, window, storage };
}
const A = 'a'.repeat(64), B = 'b'.repeat(64);
test('reader preferences survive reload and remain isolated by stable account', () => {
  const { settings, storage } = fixture();
  assert.equal(settings.save(A, { mode: 'webtoon', direction: 'rtl', fit: 'page', theme: 'sepia', width: 'wide', brightness: '80', tap: 'on' }), true);
  const again = fixture(storage).settings;
  assert.equal(again.load(A).mode, 'webtoon'); assert.equal(again.load(A).theme, 'sepia');
  assert.equal(again.load(B).mode, 'paged'); assert.equal(again.load(B).theme, 'dark');
  assert(!JSON.stringify([...storage.values()]).includes('bookId'));
});
test('malformed or adversarial settings cannot become CSS or reader state', () => {
  const { settings, storage } = fixture();
  settings.save(A, { theme: 'url(https://invalid.example)', brightness: '999', mode: ['webtoon'], direction: 'rtl', title: 'private title' });
  assert.equal(settings.load(A).theme, 'dark'); assert.equal(settings.load(A).brightness, '100');
  assert.equal(settings.load(A).direction, 'rtl'); assert(![...storage.values()][0].includes('private title'));
  storage.set(`streamio:manga:reader-settings:v1:${A}`, 'broken json');
  assert.equal(settings.load(A).mode, 'paged');
});
test('anonymous or malformed account cannot write a shared preference key', () => {
  const { settings, storage } = fixture();
  for (const account of [null, '', 'admin', '../account', A.toUpperCase()]) assert.equal(settings.save(account, {theme:'paper'}), false);
  assert.equal(storage.size, 0);
});
test('blocked device storage reports failure without preventing reading', () => {
  const { settings, window } = fixture();
  window.localStorage = { getItem() { throw Error('Denied'); }, setItem() { throw Error('Full'); } };
  assert.equal(settings.load(A).fit, 'width'); assert.equal(settings.save(A, {}), false);
});
