// Synthetic DOM/bridge checks only; no real accounts, browser storage or network access.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
const appSource = await readFile(new URL('./manga/app.js', import.meta.url), 'utf8');
const bridgeSource = await readFile(new URL('./manga/embed.js', import.meta.url), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
const ACCOUNT = 'a'.repeat(64), ORIGIN = 'https://streamio.test';
class Element {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.listeners = {}; this.attrs = {}; this.style = {}; this.dataset = {}; this.value = ''; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  set textContent(value) { this.children = [String(value)]; }
  get textContent() { return this.children.map(child => child instanceof Element ? child.textContent : String(child)).join(''); }
  get options() { return this.children; }
  setAttribute(key, value) { this.attrs[key] = String(value); if (key === 'value') this.value = String(value); }
  getAttribute(key) { return this.attrs[key] ?? null; }
  removeAttribute(key) { delete this.attrs[key]; }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
  focus() {} scrollIntoView() {} remove() {}
}
function find(node, predicate) { if (predicate(node)) return node; for (const child of node.children) if (child instanceof Element) { const match = find(child, predicate); if (match) return match; } }
const provider = { id: 'mangaupdates', name: 'MangaUpdates', defaults: { query: '', genre: '', sort: 'auto', kind: '', status: '' },
  filters: { genres: [], sorts: [{ value: 'auto', label: 'Recommended' }], kinds: [], statuses: [] } };
async function fixture(hash = '#/files', { embedded = true } = {}) {
  const nodes = Object.fromEntries(['view','status','search-form','q','genre','card','source','sort','kind','publication-status','default-source','save-defaults','reset-defaults','preferences-status','source-info'].map(id => [id, new Element(id)]));
  const documentElement = { lang: 'ar', dir: 'rtl', classList: { add() {} } }, listeners = {}, requests = [];
  const document = { documentElement, getElementById: id => nodes[id], createElement: tag => new Element(tag), querySelectorAll: () => [], addEventListener() {} };
  const parent = { postMessage() {} };
  const location = { origin: ORIGIN, pathname: '/manga/', search: '?lang=ar&embed=1', hash, assign() {} };
  const window = { location, parent, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    dispatchEvent(event) { for (const fn of listeners[event.type] || []) fn(event); },
    history: { replaceState(_state, _title, url) { const next = new URL(url, ORIGIN); location.hash = next.hash; location.search = next.search; } } };
  if (!embedded) window.parent = window;
  const stale = new Map([['language', 'ar'], ['locale', 'ar'], ['i18nextLng', 'ar'], ['streamio-language', 'ar']]);
  window.localStorage = { getItem: key => stale.get(key) ?? null, setItem: (key, value) => stale.set(key, value) };
  const context = vm.createContext({ window, document, URL, URLSearchParams, AbortController, Event,
    navigator: { language: 'ar-SA', languages: ['ar-SA', 'ar'] }, localStorage: window.localStorage,
    fetch(url, options) { return new Promise(resolve => requests.push({ url, options, settled: false,
      answer(body, status = 200) { this.settled = true; resolve({ status, ok: status < 400, json: async () => body }); } })); } });
  vm.runInContext(bridgeSource, context, { timeout: 1000 });
  vm.runInContext(appSource, context, { timeout: 1000 });
  const pending = url => { const request = requests.find(request => request.url === url && !request.settled); assert(request, `Missing request ${url}`); return request; };
  pending('/manga/api/session').answer({ accountId: ACCOUNT, providers: [provider], owner: false, readingSources: [] }); await flush();
  pending('/manga/api/preferences').answer({ defaultSource: 'mangaupdates', sources: {} }); await flush();
  return { nodes, documentElement, window, requests, pending, message(data) { window.dispatchEvent({ type: 'message', origin: ORIGIN, source: parent, data }); },
    navigate(hash) { location.hash = hash; window.dispatchEvent(new Event('hashchange')); },
    key(event) { window.dispatchEvent({ type: 'keydown', ...event }); } };
}

test('stale Arabic query, storage, browser preference and parent messages keep Manga interface English', async () => {
  const f = await fixture();
  f.pending('/manga/api/reader/status').answer({ available: true }); await flush();
  f.pending('/manga/api/reader/series?q=&page=1').answer({ page: 1, hasNextPage: false,
    items: [{ id: 'series1', title: 'عنوان عربي', hasResume: false }, { id: 'series2', title: 'عنوان آخر', hasResume: true }] }); await flush();
  for (const type of ['language', 'locale', 'set-language']) f.message({ channel: 'streamio:manga', version: 2, type, language: 'ar' });
  assert.equal(f.documentElement.lang, 'en'); assert.equal(f.documentElement.dir, 'ltr');
  assert.match(f.nodes.view.textContent, /Read/); assert.match(f.nodes.view.textContent, /Continue reading/);
  assert.match(f.nodes.view.textContent, /Chapters/); assert.match(f.nodes.view.textContent, /عنوان عربي/);
  assert.doesNotMatch(f.nodes.view.textContent, /اقرأ|متابعة القراءة|الفصول/);
  assert.equal(find(f.nodes.view, node => node.className === 'reader-entry-actions').attrs.dir, 'ltr');
  f.message({ channel: 'streamio:manga', version: 2, type: 'connect', accountId: ACCOUNT });
  f.message({ channel: 'streamio:manga', version: 2, type: 'restore', route: '/files?lang=ar' });
  f.pending('/manga/api/reader/status').answer({ available: true }); await flush();
  f.pending('/manga/api/reader/series?q=&page=1').answer({ page: 1, hasNextPage: false, items: [{ id: 'series1', title: 'عنوان عربي', hasResume: true }] }); await flush();
  assert.match(f.nodes.view.textContent, /Continue reading/); assert.equal(f.documentElement.lang, 'en');
});

test('English interface preserves Arabic search queries and catalogue titles', async () => {
  const f = await fixture('#/search?q=' + encodeURIComponent('قصة عربية'), { embedded: false });
  const request = f.requests.find(request => request.url.startsWith('/manga/api/search?'));
  assert(request); assert.equal(new URL(request.url, ORIGIN).searchParams.get('q'), 'قصة عربية');
  request.answer({ page: 1, hasNextPage: false, items: [] }); await flush();
  assert.equal(f.nodes.q.value, 'قصة عربية'); assert.equal(f.nodes.status.textContent, 'No results.');
  assert.equal(f.documentElement.lang, 'en');
});

test('English controls preserve RTL content reading and exact saved direction', async () => {
  const f = await fixture('#/read/book1?page=2&series=series1', { embedded: false });
  f.pending('/manga/api/reader/books/book1').answer({ id: 'book1', seriesId: 'series1', title: 'قصة عربية', page: 2, pageCount: 4, completed: false,
    direction: 'rtl', position: { offset: 0.6, direction: 'rtl', mode: 'paged', fit: 'width' } }); await flush();
  const direction = find(f.nodes.view, node => node.attrs['aria-label'] === 'Reading direction');
  assert.equal(direction.value, 'rtl'); assert.match(direction.textContent, /Right to left/);
  assert.match(f.nodes.view.textContent, /Close reader/); assert.match(f.nodes.view.textContent, /Next page/);
  assert.match(f.nodes.view.textContent, /قصة عربية/); assert.equal(f.documentElement.dir, 'ltr');
  f.key({ key: 'ArrowLeft', target: { tagName: 'BODY' }, preventDefault() {} });
  assert.match(f.window.location.hash, /page=3/);
});
