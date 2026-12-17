import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, lstat } from 'node:fs/promises';
test('local reader assets are regular files and the sample uses no external pages', async () => {
  const manifest = JSON.parse(await readFile(new URL('./reader-assets/manifest.json', import.meta.url)));
  const files = ['manga.mjs', 'manga/index.html', 'manga/app.js', 'manga/reader-tools.js',
    'integrations/open-comic-reader.mjs', 'publisher-preview.mjs', 'publisher-preview/index.html'];
  for (const entry of manifest.books) for (const page of entry.pages) {
    assert.match(page.file, /^[a-z0-9-]+\.png$/);
    assert.equal(page.url, undefined);
    files.push('reader-assets/' + page.file);
  }
  for (const path of files) assert.ok((await lstat(new URL(path, import.meta.url))).isFile(), path);
});
