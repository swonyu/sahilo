'use strict';
// Local pages use the authorized reader API; public pages use a fresh, validated original URL.
(() => {
  const CHUNK = 3;
  const WINDOW = 24;
  function create({ bookId, accountId, title = '', pageCount, startPage = 1, startOffset = 0, signal, resolveImage, onProgress = () => {}, onError = () => {} }) {
    if (typeof bookId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(bookId)) throw new Error('Invalid book ID.');
    if (!Number.isSafeInteger(pageCount) || pageCount < 1) throw new Error('Invalid page count.');
    if (!Number.isSafeInteger(startPage) || startPage < 1 || startPage > pageCount) startPage = 1;
    if (accountId !== undefined && (typeof accountId !== 'string' || !/^[a-f0-9]{64}$/.test(accountId))) throw new Error('Invalid account identity.');
    const node = (tag, className, text) => {
      const result = document.createElement(tag);
      result.className = className;
      if (text) result.textContent = text;
      return result;
    };
    const element = node('section', 'webtoon-reader');
    element.setAttribute('aria-label', `${title || 'Book'} continuous reader`);
    const status = node('p', 'webtoon-status');
    status.setAttribute('aria-live', 'polite');
    const pages = node('div', 'webtoon-pages');
    const controls = node('div', 'webtoon-controls');
    const previous = node('button', '', 'Previous pages');
    const next = node('button', '', 'Load next pages');
    previous.type = next.type = 'button';
    controls.append(previous, next);
    element.append(status, pages, controls);
    let started = false, tracker = null, tracked = null, restoring = false;
    let stopped = false, generation = 0, observer = null, records = [], first = startPage, last = startPage - 1, reported = null;
    const automatic = typeof globalThis.IntersectionObserver === 'function';
    if (!automatic) element.append(node('p', 'webtoon-fallback', 'Automatic reading progress is unavailable in this browser. Use “Mark page read” after reading each page.'));
    const active = () => !stopped;
    function report(page, offset = 0) {
      if (!active() || !started || (reported?.page === page && Math.abs(reported.offset - offset) < 0.0001)) return;
      reported = { page, offset };
      onProgress(page, offset);
    }
    function track(record, offset = 0) {
      if (tracked === record) return;
      tracker?.cleanup();
      tracked = record;
      const revision = generation;
      tracker = globalThis.StreamioReaderPosition?.track({
        image: record.image, startOffset: offset,
        onPosition: value => {
          if (active() && revision === generation && tracked === record) {
            // The tracker can prove a cached image loaded before its load event fires.
            record.loaded = true;
            restoring = false;
            report(record.page, value);
          }
        },
      });
      tracker?.start();
      if (!tracker && record.loaded && visible(record, false)) { restoring = false; report(record.page); }
    }
    function visible(record, middleBand) {
      if (!record.loaded || !record.image.isConnected) return false;
      const rect = record.image.getBoundingClientRect();
      const height = globalThis.innerHeight || document.documentElement.clientHeight;
      const width = globalThis.innerWidth || document.documentElement.clientWidth;
      return rect.bottom > rect.top && rect.right > rect.left && rect.bottom > height * (middleBand ? 0.4 : 0) && rect.top < height * (middleBand ? 0.6 : 1) && rect.right > 0 && rect.left < width;
    }
    function selectVisible() {
      if (!active() || !started || !automatic || restoring) return;
      const center = (globalThis.innerHeight || document.documentElement.clientHeight) * 0.4;
      const candidates = records.filter(record => visible(record, true));
      // Prefer the page containing the viewport centre, then the closest edge.
      candidates.sort((a, b) => {
        const distance = record => { const r = record.image.getBoundingClientRect(); return Math.max(r.top - center, center - r.bottom, 0); };
        return distance(a) - distance(b);
      });
      if (candidates[0]) {
        if (globalThis.StreamioReaderPosition) track(candidates[0]);
        else report(candidates[0].page);
      }
    }
    function observe() {
      observer?.disconnect();
      if (!active() || !automatic) return;
      const height = globalThis.innerHeight || document.documentElement.clientHeight;
      const revision = generation;
      observer = new globalThis.IntersectionObserver(() => {
        if (revision === generation) selectVisible();
      }, { root: null, rootMargin: `-${Math.floor(height * 0.4)}px 0px -${Math.floor(height * 0.4)}px 0px`, threshold: 0 });
      records.forEach(record => observer.observe(record.image));
    }
    function updateControls() {
      previous.disabled = first === 1;
      next.disabled = last === pageCount;
      next.textContent = records.length >= WINDOW ? 'Next section' : 'Load next pages';
      status.textContent = `Pages ${first}–${last} of ${pageCount}`;
    }
    function appendChunk() {
      if (!active()) return;
      const revision = generation;
      const end = Math.min(last + CHUNK, first + WINDOW - 1, pageCount);
      for (let page = last + 1; page <= end; page++) {
        const figure = node('figure', 'webtoon-page');
        const image = node('img', 'webtoon-image');
        image.alt = `${title || 'Book'}, page ${page}`;
        image.loading = 'lazy';
        image.decoding = 'async';
        if (resolveImage) image.referrerPolicy = 'no-referrer';
        const label = node('figcaption', '', `Page ${page}`);
        const record = { page, image, loaded: false };
        const valid = () => active() && revision === generation;
        const mark = automatic ? null : node('button', '', 'Mark page read');
        if (mark) {
          mark.type = 'button'; mark.disabled = true;
          mark.addEventListener('click', () => { if (valid() && visible(record, false)) report(page); });
        }
        image.addEventListener('load', () => {
          if (!valid() || !image.naturalWidth) return;
          record.loaded = true;
          if (mark) mark.disabled = false;
          selectVisible();
        });
        image.addEventListener('error', () => {
          if (!valid()) return;
          record.loaded = false;
          if (mark) mark.disabled = true;
          label.textContent = `Page ${page} could not load.`;
          onError(new Error(`Page ${page} could not load. Check your connection and book access.`));
        });
        figure.append(image, label);
        if (mark) figure.append(mark);
        records.push(record); pages.append(figure);
        if (resolveImage) Promise.resolve().then(() => valid() ? resolveImage(page, signal) : null)
          .then(src => { if (src && valid()) image.src = src; })
          .catch(error => {
            if (!valid() || error.name === 'AbortError') return;
            label.textContent = `Page ${page} is unavailable.`;
            onError(error);
          });
        else image.src = `/manga/api/reader/books/${encodeURIComponent(bookId)}/pages/${page}${accountId ? '?account=' + accountId : ''}`;
        observer?.observe(image);
        last = page;
      }
      updateControls();
    }
    function replaceWindow(start) {
      flush(); tracker?.cleanup(); tracker = null; tracked = null; restoring = false;
      generation++;
      observer?.disconnect();
      records.forEach(record => record.image.removeAttribute('src'));
      records = []; pages.replaceChildren(); first = start; last = start - 1;
      appendChunk(); observe();
      element.scrollIntoView?.({ block: 'start' });
    }
    previous.addEventListener('click', () => { if (active() && first > 1) replaceWindow(Math.max(1, first - WINDOW)); });
    next.addEventListener('click', () => {
      if (!active() || last >= pageCount) return;
      if (records.length >= WINDOW) replaceWindow(last + 1);
      else appendChunk();
    });
    function flush() {
      if (!active() || !started) return;
      selectVisible(); tracker?.flush();
    }
    function start() {
      if (started || stopped || signal?.aborted) return;
      started = true;
      restoring = automatic && Number.isFinite(startOffset) && startOffset > 0 && Boolean(globalThis.StreamioReaderPosition);
      if (restoring && records[0]) track(records[0], startOffset);
      document.addEventListener('scroll', selectVisible, true);
      globalThis.addEventListener('scroll', selectVisible, true);
      selectVisible();
    }
    function cleanup() {
      if (stopped) return;
      flush(); tracker?.cleanup(); tracker = null; tracked = null;
      stopped = true; generation++; observer?.disconnect();
      document.removeEventListener('scroll', selectVisible, true);
      globalThis.removeEventListener('scroll', selectVisible, true);
      globalThis.removeEventListener('resize', observe);
      signal?.removeEventListener('abort', cleanup);
      records.forEach(record => record.image.removeAttribute('src'));
      previous.disabled = next.disabled = true;
    }
    signal?.addEventListener('abort', cleanup, { once: true });
    if (signal?.aborted) cleanup();
    else { appendChunk(); observe(); globalThis.addEventListener('resize', observe); }
    return { element, start, flush, cleanup };
  }
  globalThis.StreamioWebtoon = Object.freeze({ create });
})();
