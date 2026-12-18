import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
const source = await readFile(new URL('./manga/webtoon.js', import.meta.url), 'utf8');
const positionSource = await readFile(new URL('./manga/reader-position.js', import.meta.url), 'utf8');
function fixture(automatic = true, options = {}, beforeStart = () => {}) {
  class Node {
    constructor(tag) { this.tag = tag; this.children = []; this.events = {}; this.isConnected = true; this.rect = { top: 1200, bottom: 2200, left: 0, right: 600 }; }
    append(...nodes) { this.children.push(...nodes); nodes.forEach(node => { node.parentElement = this; }); }
    replaceChildren() { this.children.forEach(n => { n.isConnected = false; }); this.children = []; }
    setAttribute(k, v) { this[k] = v; }
    removeAttribute(k) { delete this[k]; }
    addEventListener(k, fn) { (this.events[k] ||= []).push(fn); }
    removeEventListener(k, fn) { this.events[k] = (this.events[k] || []).filter(listener => listener !== fn); }
    dispatch(k) { for (const fn of Array.from(this.events[k] || [])) fn(); }
    getBoundingClientRect() { return this.rect; }
    scrollIntoView() {}
  }
  const observers = [], listeners = new Map(), documentListeners = new Map(), timers = new Map(), positions = [], progress = [], errors = [];
  let timerId = 0;
  const add = (map, type, fn) => { if (!map.has(type)) map.set(type, new Set()); map.get(type).add(fn); };
  const remove = (map, type, fn) => { map.get(type)?.delete(fn); if (!map.get(type)?.size) map.delete(type); };
  const dispatch = (map, type) => { for (const fn of Array.from(map.get(type) || [])) fn(); };
  class Observer {
    constructor(callback, settings) { this.callback = callback; this.settings = settings; this.nodes = []; observers.push(this); }
    observe(node) { this.nodes.push(node); }
    disconnect() { this.disconnected = true; }
  }
  const context = vm.createContext({
    document: { createElement: tag => new Node(tag), documentElement: { clientWidth: 800, clientHeight: 1000 }, addEventListener: (type, fn) => add(documentListeners, type, fn), removeEventListener: (type, fn) => remove(documentListeners, type, fn) },
    innerWidth: 800, innerHeight: 1000,
    ...(automatic ? { IntersectionObserver: Observer } : {}),
    addEventListener: (type, fn) => add(listeners, type, fn), removeEventListener: (type, fn) => remove(listeners, type, fn),
    setTimeout: fn => { timers.set(++timerId, fn); return timerId; }, clearTimeout: id => timers.delete(id),
    scrollBy: ({top}) => { for (const image of images()) { image.rect.top -= top; image.rect.bottom -= top; } },
  });
  vm.runInContext(positionSource, context);
  vm.runInContext(source, context);
  const args = { bookId: 'book_123', pageCount: 100000, onProgress: (page, offset) => { progress.push(page); positions.push({page, offset}); }, onError: error => errors.push(error), ...options };
  const reader = context.StreamioWebtoon.create(args);
  const pages = () => reader.element.children[1].children;
  const images = () => pages().map(page => page.children[0]);
  const controls = reader.element.children[2].children;
  beforeStart({images});
  reader.start();
  return { ...reader, context, progress, positions, errors, observers, listeners, documentListeners, timers, scroll: () => dispatch(documentListeners, 'scroll'), resize: () => dispatch(listeners, 'resize'), tick: () => { const work = [...timers.values()]; timers.clear(); work.forEach(fn => fn()); }, pages, images, previous: controls[0], next: controls[1] };
}
function show(image, top = 0, bottom = 1000) { image.rect = { top, bottom, left: 0, right: 600 }; }
function load(image) { image.complete = true; image.naturalWidth = 600; image.dispatch('load'); }
test('lazy same-origin chunks stay bounded even for huge books', () => {
  const f = fixture();
  assert.equal(f.images().length, 3);
  assert.equal(f.images()[0].src, '/manga/api/reader/books/book_123/pages/1');
  assert.equal(f.images()[0].loading, 'lazy');
  for (let i = 0; i < 7; i++) f.next.dispatch('click');
  assert.equal(f.images().length, 24);
  assert.equal(f.next.textContent, 'Next section');
  f.next.dispatch('click');
  assert.equal(f.images().length, 3);
  assert.match(f.images()[0].src, /\/25$/);
  f.previous.dispatch('click');
  assert.match(f.images()[0].src, /\/1$/);
  assert.deepEqual(f.progress, []);
});
test('only successful, visible loads update progress and callbacks are deduplicated', () => {
  const f = fixture(); const [one, two] = f.images();
  load(two); assert.deepEqual(f.progress, []);
  show(one); f.observers[0].callback([]); assert.deepEqual(f.progress, []);
  load(one); assert.deepEqual(f.progress, [1]);
  f.observers[0].callback([]); assert.deepEqual(f.progress, [1]);
  show(one, -1200, -200); show(two); f.observers[0].callback([]);
  assert.deepEqual(f.progress, [1, 2]);
});
test('errors do not count as read and detached images are ignored', () => {
  const f = fixture(); const image = f.images()[0]; show(image);
  image.dispatch('error'); assert.equal(f.errors.length, 1); assert.deepEqual(f.progress, []);
  image.isConnected = false; load(image); assert.deepEqual(f.progress, []);
});
test('abort cancels progress, errors, navigation and resize work', () => {
  const controller = new AbortController(); const f = fixture(true, { signal: controller.signal });
  const image = f.images()[0]; show(image); controller.abort();
  load(image); image.dispatch('error'); f.observers[0].callback([]); f.next.dispatch('click');
  assert.deepEqual(f.progress, []); assert.deepEqual(f.errors, []);
  assert.equal(f.images().length, 3); assert.equal(f.listeners.size, 0);
  assert.equal(f.observers[0].disconnected, true);
  assert.equal(image.src, undefined); f.cleanup();
});
test('stale window events cannot update progress or errors', () => {
  const f = fixture(); const old = f.images()[0]; const observer = f.observers[0];
  for (let i = 0; i < 8; i++) f.next.dispatch('click');
  show(old); load(old); old.dispatch('error'); observer.callback([]);
  assert.deepEqual(f.progress, []); assert.deepEqual(f.errors, []);
});
test('fallback is explicit, functional, and requires visible loaded page', () => {
  const f = fixture(false); const image = f.images()[0]; const mark = f.pages()[0].children[2];
  mark.dispatch('click'); assert.deepEqual(f.progress, []);
  load(image); mark.dispatch('click'); assert.deepEqual(f.progress, []);
  show(image); mark.dispatch('click'); mark.dispatch('click'); assert.deepEqual(f.progress, [1]);
  f.next.dispatch('click'); assert.equal(f.images().length, 6);
});
test('resume and last page boundaries; pre-abort creates no image requests', () => {
  const f = fixture(true, { pageCount: 10, startPage: 9 });
  assert.equal(f.images().length, 2); assert.match(f.images()[0].src, /\/9$/); assert.equal(f.next.disabled, true);
  const controller = new AbortController(); controller.abort();
  const aborted = fixture(true, { signal: controller.signal }); assert.equal(aborted.images().length, 0);
});
test('rejects malformed IDs and counts before requesting pages', () => {
  for (const bookId of ['../x', 'https://example.com', '_bad', '', 'a'.repeat(129)]) assert.throws(() => fixture(true, { bookId }), /Invalid book ID/);
  for (const pageCount of [0, -1, 1.5, Infinity, '12']) assert.throws(() => fixture(true, { pageCount }), /Invalid page count/);
});

test('vertical native image URLs bind the initialized account without allowing malformed identity', () => {
  const f = fixture(true, { accountId: 'a'.repeat(64) });
  assert.equal(f.images()[0].src, '/manga/api/reader/books/book_123/pages/1?account=' + 'a'.repeat(64));
  f.cleanup();
  assert.throws(() => fixture(true, { accountId: '//elsewhere.test' }), /Invalid account identity/);
});

test('scrolling within one tall page reports changed offsets without a page intersection change', () => {
  const f = fixture(); const image = f.images()[0]; show(image, 0, 3000); load(image);
  assert.equal(f.positions.length, 1); assert.ok(Math.abs(f.positions[0].offset - 400 / 3000) < 1e-8);
  show(image, -1100, 1900); f.scroll(); assert.equal(f.positions.length, 1);
  f.tick(); assert.equal(f.positions.length, 2); assert.equal(f.positions[1].page, 1); assert.equal(f.positions[1].offset, 0.5);
  f.cleanup();
});
test('saved within-page position waits for the requested page load and cannot be overwritten by preloads', () => {
  const f = fixture(true, {startPage: 40, startOffset: 0.7}); const [image, preload] = f.images();
  show(preload); load(preload); f.scroll(); f.tick(); assert.deepEqual(f.progress, []);
  show(image, 0, 3000); load(image);
  assert.equal(image.rect.top, -1700); assert.deepEqual(f.progress, [40]); assert.equal(f.positions[0].offset, 0.7);
  f.cleanup();
});
test('cleanup flushes same-page scroll before invalidating the window and cancels late timers', () => {
  const f = fixture(); const image = f.images()[0]; show(image, 0, 3000); load(image);
  show(image, -1400, 1600); f.scroll(); f.cleanup();
  assert.equal(f.positions.at(-1).page, 1); assert.equal(f.positions.at(-1).offset, 0.6);
  const count = f.positions.length; f.tick(); load(image); f.scroll();
  assert.equal(f.positions.length, count); assert.equal(f.timers.size, 0); assert.equal(f.documentListeners.size, 0);
});
test('only the selected page restores on resize and the 24-image window remains stable', () => {
  const f = fixture(true, {startOffset: 0.5}); const image = f.images()[0]; show(image, 0, 3000); load(image);
  for (let i = 0; i < 7; i++) f.next.dispatch('click');
  assert.equal(f.images().length, 24); assert.equal(f.images()[0], image);
  image.rect.bottom = image.rect.top + 6000; f.resize(); f.tick();
  assert.equal(image.rect.top, -2600); assert.equal(f.positions.at(-1).offset, 0.5);
  assert.equal(f.images().length, 24); assert.equal(f.positions.at(-1).page, 1);
  f.cleanup();
});
test('failed initial resume page never reports a restored offset or a neighboring preload', () => {
  const f = fixture(true, {startOffset: 0.75}); const [image, preload] = f.images();
  show(image); image.dispatch('error'); show(preload); load(preload); f.scroll(); f.tick(); f.flush();
  assert.deepEqual(f.positions, []); assert.equal(f.errors.length, 1);
  f.cleanup();
});


test('cached resume image restores before its load event and then advances to later pages', () => {
  const f = fixture(true, {startOffset: 0.7}, ({images}) => {
    const image = images()[0];
    show(image, 0, 3000);
    // The browser cache can expose a decoded image before dispatching its load event.
    image.complete = true; image.naturalWidth = 600;
  });
  const [one, two, three] = f.images();
  assert.equal(one.rect.top, -1700);
  assert.deepEqual(f.progress, [1]);
  assert.equal(f.positions[0].offset, 0.7);
  one.dispatch('load');
  assert.deepEqual(f.progress, [1]);
  show(one, -8000, -5000); show(two, -5000, -2000); load(two);
  show(three, -2000, 1000); load(three); f.scroll(); f.tick();
  assert.equal(f.positions.at(-1).page, 3);
  assert.equal(f.positions.at(-1).offset, 0.8);
  f.cleanup();
});
test('original webtoon page resolver is bounded and ignores expired or canceled windows', async () => {
  const pending = new Map();
  const controller = new AbortController();
  const reader = fixture(true, { signal: controller.signal, resolveImage: (page, signal) => {
    assert.equal(signal, controller.signal);
    return new Promise((resolve, reject) => pending.set(page, { resolve, reject }));
  } });
  const turn = () => new Promise(resolve => setImmediate(resolve));
  await turn();
  assert.deepEqual([...pending.keys()], [1, 2, 3]);
  const [one, two, three] = reader.images();
  assert.equal(one.src, undefined);
  assert.equal(one.referrerPolicy, 'no-referrer');
  pending.get(1).resolve('https://ay1.taddy.org/fixture/story.webp');
  pending.get(2).reject(new Error('Source no longer available.'));
  await turn();
  assert.equal(one.src, 'https://ay1.taddy.org/fixture/story.webp');
  assert.equal(two.src, undefined);
  assert.equal(reader.errors[0].message, 'Source no longer available.');
  assert.deepEqual(reader.progress, []);
  controller.abort();
  pending.get(3).resolve('https://ay1.taddy.org/fixture/story.webp');
  await turn();
  assert.equal(three.src, undefined);
  assert.equal(one.src, undefined);
});
