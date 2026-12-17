// Use random-access test buffers and a disposable module tree. Real books are
// unnecessary. Production metadata and the loader's digest checks stay intact.
import { mkdtemp, readdir, mkdir, copyFile, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function pdfFixture(t, book, { install = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'sahilo-pdf-fixture-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const here = new URL('../', import.meta.url);
  const integrations = join(dir, 'integrations');
  const data = join(integrations, 'data');
  await mkdir(join(data, 'pdfs'), { recursive: true });
  for (const path of ['books.mjs', 'provider-policy.mjs']) await copyFile(new URL(path, here), join(dir, path));
  for (const file of await readdir(new URL('integrations/', here))) {
    if (!file.endsWith('.mjs') || file.endsWith('.test.mjs')) continue;
    await copyFile(new URL('integrations/' + file, here), join(integrations, file));
  }
  for (const file of ['classic-books.json', 'aco-books.json.gz', 'doab-books.json', 'obp-pdf-links.json', 'reviewed-pdf-archives.json']) {
    await copyFile(new URL('integrations/data/' + file, here), join(data, file));
  }
  await symlink(fileURLToPath(new URL('node_modules/', here)), join(dir, 'node_modules'), 'dir');
  const bytes = Buffer.alloc(book.pdfBytes, 0x20);
  bytes.write('%PDF-1.7\nSynthetic byte-range fixture\n');
  bytes.write('%%EOF', bytes.length - 5);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const metadata = join(integrations, book.providerId === 'openintro' ? 'books-openintro.mjs' : 'books-catalog.mjs');
  const source = await readFile(metadata, 'utf8');
  if (!source.includes(book.pdfSha256)) throw Error('unexpected_fixture_record');
  await writeFile(metadata, source.replaceAll(book.pdfSha256, digest));
  const path = join(data, 'pdfs', book.id + '.pdf');
  if (install) await writeFile(path, bytes);
  const { mountBooks } = await import(pathToFileURL(join(dir, 'books.mjs')).href);
  const { createBookCatalogue } = await import(pathToFileURL(join(integrations, 'books-catalogue.mjs')).href);
  return { bytes, digest, path, mountBooks, createBookCatalogue };
}
