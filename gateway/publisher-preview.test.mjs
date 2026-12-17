import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import express from 'express';
import { once } from 'node:events';
import { mountPublisherPreview, previewCsp, validIsbn } from './publisher-preview.mjs';

test('validates ISBN-10/13 checksums and rejects malformed identifiers', () => {
  assert.equal(validIsbn('0-306-40615-2'), true);
  assert.equal(validIsbn('0306406152'), true);
  assert.equal(validIsbn('978-0-306-40615-7'), true);
  assert.equal(validIsbn('9780306406158'), false);
  assert.equal(validIsbn('123'), false);
  assert.equal(validIsbn(9780306406157), false);
});

test('publisher preview response is authenticated, isolated and narrowly CSP-scoped', async () => {
  const app = express();
  app.use((_req, res, next) => { res.set('X-Frame-Options', 'DENY'); next(); });
  const requireAuth = (req, res, next) => req.get('x-test-auth') === 'yes' ? next() : res.sendStatus(401);
  mountPublisherPreview(app, { requireAuth });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const denied = await fetch(`${base}/publisher-preview/`);
    assert.equal(denied.status, 401);

    const response = await fetch(`${base}/publisher-preview/?isbn=9781613138229`, { headers: { 'x-test-auth': 'yes' } });
    const html = await response.text();
    const csp = response.headers.get('content-security-policy');
    assert.equal(response.status, 200);
    assert.match(csp, /sandbox allow-scripts/);
    assert.doesNotMatch(csp, /allow-same-origin/);
    assert.match(csp, /frame-ancestors 'self'/);
    assert.match(csp, /https:\/\/books\.google\.com\.sa/);
    assert.match(csp, /sha256-[A-Za-z0-9+/]+=+/);
    assert.equal(response.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.match(html, /Google Books/);
    assert.match(html, /Preview pages supplied by Google Books/);
    assert.match(html, /\/publisher-preview\/app\.js/);

    const asset = await fetch(`${base}/publisher-preview/app.js`);
    const script = await asset.text();
    assert.equal(asset.status, 200);
    assert.match(script, /streamio-publisher-preview/);
    assert.match(script, /postMessage\(message, window\.location\.origin\)/);
    assert.doesNotMatch(script, /fetch\(|XMLHttpRequest|innerHTML/);

    const previewButton = await fetch(`${base}/publisher-preview/preview-button.svg`);
    assert.equal(previewButton.status, 200);
    assert.equal(previewButton.headers.get('content-type'), 'image/svg+xml');
    const icon = await previewButton.text();
    assert.match(icon, /^<svg /);
    assert.match(icon, /viewBox="0 0 88 31"/);
    assert.doesNotMatch(icon, /<script|href=|<image/);
  } finally {
    server.close();
    await once(server, 'close');
  }
});

test('CSP contains only fixed Google Books hosts for publisher content', () => {
  const csp = previewCsp();
  assert.doesNotMatch(csp, /https:\/\/\*/);
  assert.match(csp, /frame-src 'none'/);
  assert.match(csp, /form-action 'none'/);
  assert.match(csp, /base-uri 'none'/);
});

test('viewer success reports loaded without a page number and stale loader attempts are ignored', async () => {
  const source = await readFile(new URL('./publisher-preview/app.js', import.meta.url), 'utf8');
  const messages = [];
  const scripts = [];
  let retryHandler;
  let initCallback;
  let successCallback;
  let loadCalls = 0;
  const elements = {
    status: { textContent: '' },
    retry: { hidden: true, addEventListener: (_event, handler) => { retryHandler = handler; } },
    viewerCanvas: { hidden: true, replaceChildren() {} },
    googleBooksLink: { hidden: true, href: '' },
  };
  const document = {
    getElementById: id => elements[id],
    createElement: () => ({ onload: null, onerror: null, src: '', referrerPolicy: '' }),
    head: { append: script => scripts.push(script) },
  };
  const window = {
    location: { search: '?isbn=9781613138229', origin: 'https://streamio.test' },
    parent: { postMessage: (message, target) => messages.push({ message, target }) },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 2,
    clearInterval() {},
    addEventListener() {},
  };
  const context = vm.createContext({ document, window, URLSearchParams });
  vm.runInContext(`'use strict';\n${source}`, context);
  const staleScript = scripts[0];
  retryHandler();
  const activeScript = scripts[1];
  window.google = { books: {
    load() { loadCalls += 1; },
    setOnLoadCallback(callback) { initCallback = callback; },
  } };
  staleScript.onload();
  assert.equal(loadCalls, 0);
  activeScript.onload();
  assert.equal(loadCalls, 1);
  assert.equal(typeof initCallback, 'function');
  window.google.books.DefaultViewer = function () {
    return {
      load(_identifier, notFound, success) { successCallback = success; },
      isLoaded() { return true; },
      getPageNumber() { throw new Error('page number unavailable'); },
    };
  };
  initCallback();
  assert.equal(typeof successCallback, 'function');
  successCallback();
  assert.equal(elements.status.textContent, 'Preview supplied by Google Books. Page access can vary by location.');
  assert.ok(messages.some(({ message }) => message.status === 'loaded' && message.isbn === '9781613138229'));
  assert.ok(messages.every(({ target }) => target === 'https://streamio.test'));
});
