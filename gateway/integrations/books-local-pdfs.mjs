// Only these reviewed, unchanged publisher files can be opened locally.
// Neither callers nor HTTP requests supply a filesystem path or an asset URL.
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { assetReady } from './book-assets.mjs';
import { BOOKS } from './books-catalog.mjs';
import { OPENINTRO_BOOK } from './books-openintro.mjs';

const records = new Map([
  [OPENINTRO_BOOK.id, { book: OPENINTRO_BOOK, asset: new URL('./data/pdfs/openintro-os4-screenreader.pdf', import.meta.url) }],
  ['obp-0109', { book: BOOKS.find(book => book.id === 'obp-0109'), asset: new URL('./data/pdfs/obp-0109.pdf', import.meta.url) }],
]);
export const hasLocalPdf = id => records.has(id);

export async function openLocalPdf(book, { signal } = {}) {
  const record = records.get(book?.id);
  if (!record || ['providerId', 'pdfUrl', 'pdfBytes', 'pdfSha256'].some(key => book[key] !== record.book[key]))
    throw new Error('invalid_local_pdf_record');
  signal?.throwIfAborted();
  const handle = await open(record.asset, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size !== record.book.pdfBytes) throw new Error('invalid_local_pdf_asset');
    signal?.throwIfAborted();
    // The shared cache verifies the complete SHA-256 before serving any bytes.
    return { stream: handle.createReadStream({ autoClose: true, signal }), bytes: info.size };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

// Optional publisher files are indexed only after matching the pinned bytes.
const installed = new Set([...records].filter(([, { book, asset }]) =>
  assetReady(asset, book.pdfBytes, book.pdfSha256)).map(([id]) => id));
export const isLocalPdfReady = id => installed.has(id);
