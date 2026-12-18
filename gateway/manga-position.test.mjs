import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
const source = await readFile(new URL('./manga/reader-position.js', import.meta.url), 'utf8');
function fixture(options = {}) {
  const listeners = new Map(), documentListeners = new Map(), imageListeners = new Map(), timers = new Map(), positions = [], scrolls = [], observers = [], captures = [];
  let timerId = 0;
  function add(map, type, fn, capture) { if (!map.has(type)) map.set(type, new Set()); map.get(type).add(fn); if (type === 'scroll') captures.push(capture); }
  function remove(map, type, fn) { map.get(type)?.delete(fn); if (!map.get(type)?.size) map.delete(type); }
  function dispatch(map, type) { for (const fn of Array.from(map.get(type) || [])) fn(); }
  const image = {
    isConnected: true, complete: false, naturalWidth: 0,
    rect: {top: 0, bottom: 2000, left: 0, right: 600},
    getBoundingClientRect() { return this.rect; },
    addEventListener: (type, fn) => add(imageListeners, type, fn),
    removeEventListener: (type, fn) => remove(imageListeners, type, fn),
  };
  const scrollBy = ({top}) => { scrolls.push(top); image.rect.top -= top; image.rect.bottom -= top; };
  const document = {documentElement: {clientHeight: 1000, clientWidth: 800}, visibilityState: 'visible', addEventListener: (type, fn, capture) => add(documentListeners, type, fn, capture), removeEventListener: (type, fn) => remove(documentListeners, type, fn)};
  const context = vm.createContext({document, innerHeight: 1000, innerWidth: 800, scrollBy,
    addEventListener: (type, fn, capture) => add(listeners, type, fn, capture), removeEventListener: (type, fn) => remove(listeners, type, fn),
    setTimeout: fn => { timers.set(++timerId, fn); return timerId; }, clearTimeout: id => timers.delete(id),
    getComputedStyle: node => node.style || {},
    ResizeObserver: class { constructor(fn) { this.callback = fn; observers.push(this); } observe() {} disconnect() { this.disconnected = true; } },
  });
  vm.runInContext(source, context);
  const tracker = context.StreamioReaderPosition.track({image, onPosition: value => positions.push(value), ...options});
  return {...tracker, context, document, image, scrolls, positions, captures, observers, timers, listeners, documentListeners, imageListeners,
    load() { image.complete = true; image.naturalWidth = 600; dispatch(imageListeners, 'load'); },
    error() { image.naturalWidth = 0; dispatch(imageListeners, 'error'); },
    scroll() { dispatch(documentListeners, 'scroll'); },
    resize() { dispatch(listeners, 'resize'); },
    hide() { document.visibilityState = 'hidden'; dispatch(documentListeners, 'visibilitychange'); },
    pagehide() { dispatch(listeners, 'pagehide'); },
    tick() { const work = [...timers.values()]; timers.clear(); work.forEach(fn => fn()); },
  };
}
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} != ${expected}`);
test('explicit start waits for async load and restores the exact normalized point before reporting', () => {
  const f = fixture({startOffset: 0.65});
  f.scroll(); f.tick(); assert.deepEqual(f.positions, []);
  f.start(); assert.deepEqual(f.positions, []); assert.deepEqual(f.scrolls, []);
  f.load(); close(f.image.rect.top, -900); close(f.positions[0], 0.65);
  assert.equal(f.positions.length, 1);
});
test('same image scrolling saves offsets with bounded delay and capture observes document scrolling', () => {
  const f = fixture(); f.start(); f.load(); close(f.positions[0], 0.2);
  f.image.rect = {top: -600, bottom: 1400, left: 0, right: 600}; f.scroll();
  f.image.rect = {top: -800, bottom: 1200, left: 0, right: 600}; f.scroll();
  assert.equal(f.positions.length, 1); assert.equal(f.timers.size, 1);
  f.tick(); close(f.positions[1], 0.6);
  assert.ok(f.captures.every(value => value === true));
  f.scroll(); f.tick(); assert.equal(f.positions.length, 2);
});
test('zero offset does not move the image and cached successful loads work after attach', () => {
  const f = fixture({startOffset: 0}); f.load();
  f.start(); assert.deepEqual(f.scrolls, []); close(f.positions[0], 0.2);
  f.start(); assert.equal(f.positions.length, 1);
});
test('failed, detached and offscreen preloads cannot save progress', () => {
  const f = fixture(); f.start(); f.error(); f.scroll(); f.flush(); assert.deepEqual(f.positions, []);
  f.image.rect = {top: 1200, bottom: 3200, left: 0, right: 600}; f.load(); f.flush(); assert.deepEqual(f.positions, []);
  f.image.rect.top = 0; f.image.rect.bottom = 2000; f.image.isConnected = false; f.scroll(); f.flush(); assert.deepEqual(f.positions, []);
});
test('resize preserves the normalized point using the actual new image height', () => {
  const f = fixture({startOffset: 0.6}); f.start(); f.load();
  f.image.rect.bottom = f.image.rect.top + 4000; f.resize(); f.tick();
  close(f.image.rect.top, -2000); close(f.positions.at(-1), 0.6);
  f.image.rect.bottom = f.image.rect.top + 6000; f.observers[0].callback(); f.tick();
  close(f.image.rect.top, -3200); close(f.positions.at(-1), 0.6);
});
test('restoration uses the nested scroller and its visible reading anchor', () => {
  const f = fixture({startOffset: 0.6});
  const scrolls = [];
  f.image.parentElement = {style: {overflowY: 'auto'}, scrollHeight: 5000, clientHeight: 800,
    getBoundingClientRect: () => ({top: 100, bottom: 900, left: 0, right: 800}),
    scrollBy({top}) { scrolls.push(top); f.image.rect.top -= top; f.image.rect.bottom -= top; },
  };
  f.start(); f.load(); close(f.image.rect.top, -780); close(f.positions[0], 0.6);
  assert.equal(f.scrolls.length, 0); assert.equal(scrolls.length, 1);
});
test('pagehide, hidden visibility, cleanup and abort flush current progress without late callbacks', () => {
  const controller = new AbortController(); const f = fixture({signal: controller.signal}); f.start(); f.load();
  f.image.rect.top = -200; f.image.rect.bottom = 1800; f.scroll(); f.hide(); close(f.positions.at(-1), 0.3);
  f.image.rect.top = -400; f.image.rect.bottom = 1600; f.pagehide(); close(f.positions.at(-1), 0.4);
  f.image.rect.top = -600; f.image.rect.bottom = 1400; f.scroll(); controller.abort(); close(f.positions.at(-1), 0.5);
  assert.equal(f.timers.size, 0); assert.equal(f.listeners.size, 0); assert.equal(f.documentListeners.size, 0); assert.equal(f.imageListeners.size, 0);
  const count = f.positions.length;
  f.image.rect.top = -800; f.image.rect.bottom = 1200; f.load(); f.scroll(); f.observers[0].callback(); f.tick(); f.cleanup(); f.flush();
  assert.equal(f.positions.length, count); assert.equal(f.observers[0].disconnected, true);
});
test('already aborted trackers start no listeners, callbacks or scroll restoration', () => {
  const controller = new AbortController(); controller.abort(); const f = fixture({signal: controller.signal, startOffset: 0.8});
  f.start(); f.load(); f.flush(); f.cleanup(); assert.deepEqual(f.positions, []); assert.deepEqual(f.scrolls, []); assert.equal(f.listeners.size, 0);
});
