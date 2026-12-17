'use strict';
// Persist a point within the image, independent of document size or page layout.
(() => {
  const DELAY = 300;
  const clamp = value => Math.max(0, Math.min(1, value));
  function track({ image, startOffset = 0, onPosition = () => {}, signal }) {
    if (!image || typeof image.getBoundingClientRect !== 'function') throw new Error('A reader image is required.');
    const initialOffset = typeof startOffset === 'number' && Number.isFinite(startOffset) ? clamp(startOffset) : 0;
    let started = false, stopped = false, loaded = Boolean(image.complete && image.naturalWidth), failed = false;
    let restoring = initialOffset > 0, timer = null, pending = null, reported = null, lastOffset = null;
    let sizeObserver = null;
    function scroller() {
      for (let parent = image.parentElement; parent && parent !== document.body && parent !== document.documentElement; parent = parent.parentElement) {
        const style = globalThis.getComputedStyle?.(parent);
        if (/(auto|scroll|overlay)/.test(style?.overflowY || style?.overflow || '') && parent.scrollHeight > parent.clientHeight) return parent;
      }
      return null;
    }
    function geometry() {
      if (!started || stopped || failed || !loaded || !image.naturalWidth || !image.isConnected) return null;
      const rect = image.getBoundingClientRect();
      const height = rect.bottom - rect.top;
      if (!(height > 0 && rect.right > rect.left)) return null;
      const viewportHeight = globalThis.innerHeight || document.documentElement.clientHeight;
      const viewportWidth = globalThis.innerWidth || document.documentElement.clientWidth;
      const container = scroller();
      const clip = container?.getBoundingClientRect();
      const top = Math.max(0, clip?.top || 0), bottom = Math.min(viewportHeight, clip?.bottom ?? viewportHeight);
      const left = Math.max(0, clip?.left || 0), right = Math.min(viewportWidth, clip?.right ?? viewportWidth);
      if (bottom <= top || right <= left) return null;
      return { rect, height, container, anchor: top + (bottom - top) * 0.4, visible: rect.bottom > top && rect.top < bottom && rect.right > left && rect.left < right };
    }
    function restore(offset) {
      const g = geometry();
      if (!g) return false;
      const delta = g.rect.top + offset * g.height - g.anchor;
      if (Math.abs(delta) > 0.5) {
        if (g.container) {
          if (typeof g.container.scrollBy === 'function') g.container.scrollBy({ top: delta, behavior: 'instant' });
          else g.container.scrollTop += delta;
        } else if (typeof globalThis.scrollBy === 'function') globalThis.scrollBy({ top: delta, behavior: 'instant' });
        else if (document.scrollingElement) document.scrollingElement.scrollTop += delta;
      }
      return true;
    }
    function sample() {
      if (restoring) {
        if (!restore(initialOffset)) return;
        restoring = false;
      }
      const g = geometry();
      if (!g?.visible) return;
      const offset = clamp((g.anchor - g.rect.top) / g.height);
      lastOffset = offset;
      pending = offset;
    }
    function emit() {
      if (pending === null || stopped || failed) return;
      const value = pending;
      pending = null;
      if (reported !== null && Math.abs(value - reported) < 0.0001) return;
      reported = value;
      onPosition(value);
    }
    function cancelTimer() {
      if (timer !== null) globalThis.clearTimeout(timer);
      timer = null;
    }
    function schedule() {
      if (!started || stopped) return;
      sample();
      // A bounded delay also saves while a long scroll gesture is still running.
      if (pending !== null && timer === null) timer = globalThis.setTimeout(() => { timer = null; emit(); }, DELAY);
    }
    function flush() {
      if (!started || stopped) return;
      cancelTimer(); sample(); emit();
    }
    function resize() {
      if (!started || stopped) return;
      // Only the currently visible image owns a resize restoration. Preloads never scroll.
      const g = geometry();
      if (!restoring && lastOffset !== null && g?.visible) restore(lastOffset);
      schedule();
    }
    function load() {
      if (stopped || !image.naturalWidth) return;
      failed = false; loaded = true;
      if (started) { sample(); flush(); }
    }
    function error() { failed = true; loaded = false; pending = null; cancelTimer(); }
    function hidden() { if (document.visibilityState === 'hidden') flush(); }
    function start() {
      if (started || stopped || signal?.aborted) return;
      started = true;
      loaded = loaded || Boolean(image.complete && image.naturalWidth);
      image.addEventListener('load', load);
      image.addEventListener('error', error);
      // Capture sees document and nested scrolling, including the embedded reader document.
      document.addEventListener('scroll', schedule, true);
      globalThis.addEventListener('scroll', schedule, true);
      globalThis.addEventListener('resize', resize);
      globalThis.addEventListener('pagehide', flush);
      document.addEventListener('visibilitychange', hidden);
      signal?.addEventListener('abort', cleanup, { once: true });
      if (typeof globalThis.ResizeObserver === 'function') {
        sizeObserver = new globalThis.ResizeObserver(resize);
        sizeObserver.observe(image);
      }
      flush();
    }
    function cleanup() {
      if (stopped) return;
      flush(); stopped = true; cancelTimer(); sizeObserver?.disconnect();
      image.removeEventListener('load', load);
      image.removeEventListener('error', error);
      document.removeEventListener('scroll', schedule, true);
      globalThis.removeEventListener('scroll', schedule, true);
      globalThis.removeEventListener('resize', resize);
      globalThis.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', hidden);
      signal?.removeEventListener('abort', cleanup);
    }
    return { start, flush, cleanup };
  }
  globalThis.StreamioReaderPosition = Object.freeze({ track });
})();
