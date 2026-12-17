import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const files = {
  html: fileURLToPath(new URL('./publisher-preview/index.html', import.meta.url)),
  app: fileURLToPath(new URL('./publisher-preview/app.js', import.meta.url)),
  style: fileURLToPath(new URL('./publisher-preview/style.css', import.meta.url)),
};

const googleBooksHosts = [
  'https://books.google.com',
  'https://books.google.com.sa',
  'https://books.google.co.uk',
  'https://books.google.ca',
  'https://books.google.com.au',
  'https://books.google.co.in',
  'https://books.google.co.jp',
  'https://books.google.com.br',
  'https://books.google.de',
  'https://books.google.fr',
  'https://books.google.it',
  'https://books.google.es',
  'https://books.google.com.mx',
  'https://books.google.co.kr',
  'https://books.google.com.tw',
  'https://books.google.ru',
];

export function validIsbn(value) {
  if (typeof value !== 'string') return false;
  const isbn = value.replace(/[ -]/g, '').toUpperCase();
  if (/^\d{9}[\dX]$/.test(isbn)) {
    return isbn.split('').reduce((sum, digit, index) => sum + (digit === 'X' ? 10 : Number(digit)) * (10 - index), 0) % 11 === 0;
  }
  if (/^\d{13}$/.test(isbn)) {
    return isbn.split('').reduce((sum, digit, index) => sum + Number(digit) * (index % 2 ? 3 : 1), 0) % 10 === 0;
  }
  return false;
}

export function previewCsp() {
  const hosts = googleBooksHosts.join(' ');
  return `default-src 'none'; sandbox allow-scripts; script-src 'self' https://www.google.com ${hosts} 'sha256-R6kjt5FwTd5vAw94Q08NLDZsSaGTzg4NsdIfKtECSp0='; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://www.google.com ${hosts}; connect-src 'self' https://www.google.com ${hosts}; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`;
}

export function mountPublisherPreview(app, { requireAuth } = {}) {
  if (typeof requireAuth !== 'function') throw new TypeError('requireAuth middleware is required');
  const publicAsset = (contentType, filename) => async (_req, res) => {
    res.set({
      'Cache-Control': 'public, max-age=300',
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    res.send(await readFile(filename));
  };

  app.get('/publisher-preview/', requireAuth, async (_req, res) => {
    res.set('X-Frame-Options', 'SAMEORIGIN');
    res.set({
      'Cache-Control': 'no-store, private',
      'Content-Security-Policy': previewCsp(),
      'Content-Type': 'text/html; charset=utf-8',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    });
    res.send(await readFile(files.html));
  });
  app.get('/publisher-preview/app.js', publicAsset('text/javascript; charset=utf-8', files.app));
  app.get('/publisher-preview/style.css', publicAsset('text/css; charset=utf-8', files.style));
  app.get('/publisher-preview/preview-button.svg', publicAsset('image/svg+xml', fileURLToPath(new URL('./publisher-preview/preview-button.svg', import.meta.url))));
}
