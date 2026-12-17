// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// SPDX-License-Identifier: GPL-2.0-only
// Adapted from Stremio Web useScrollMemory.ts (991c0dedad545f212844522f170027455cd31954).
// Its source credit and original notice are retained in browseMemory.provenance.md.

const React = require('react');
const { createBrowseMemoryKey, createBrowseMemoryStore, scrollTarget, MAX_SCROLLERS } = require('./browseMemory');

const memory = createBrowseMemoryStore();
const RESTORE_WAIT_MS = 2000;
const RETRY_MS = 80;
const INPUT_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'];

const findKeyed = (container, attribute, key) => key === null ? null
    : Array.from(container.querySelectorAll('[' + attribute + ']')).find((element) => element.getAttribute(attribute) === key) || null;
const visible = (container) => container.isConnected !== false && container.clientHeight > 0 && container.clientWidth > 0;
const horizontalScrollers = (container) => Array.from(container.querySelectorAll('[data-browse-scroll-key]')).slice(0, MAX_SCROLLERS);
const positionSignature = (container) => JSON.stringify([container.scrollTop, container.scrollLeft,
    horizontalScrollers(container).map((element) => [element.getAttribute('data-browse-scroll-key'), element.scrollLeft])]);

const createController = (container, key) => {
    const document = container.ownerDocument;
    const window = document.defaultView;
    const saved = memory.get(key);
    const target = saved || { top: 0, left: 0, focusKey: null, horizontal: [] };
    let ready = false;
    let disposed = false;
    let pending = true;
    let restoring = false;
    let ignoreScroll = false;
    let ignoredPosition = null;
    let deadline = null;
    let timer = null;
    let frame = null;
    let observer = null;
    let lastFocusKey = target.focusKey;
    let onRestoreFocus;
    let onRestoreSelection;

    const clearWork = () => {
        if (timer !== null) window.clearTimeout(timer);
        if (frame !== null) window.cancelAnimationFrame(frame);
        timer = null;
        frame = null;
        observer?.disconnect();
        observer = null;
    };

    const capture = (selectedKey) => {
        if (disposed || pending || restoring || !ready || !visible(container)) return false;
        if (ignoreScroll && (ignoredPosition === null || positionSignature(container) === ignoredPosition)) return false;
        ignoreScroll = false;
        const active = document.activeElement;
        if (typeof selectedKey === 'string') {
            lastFocusKey = selectedKey;
        } else if (active && container.contains(active)) {
            const marked = active.closest('[data-browse-key]');
            lastFocusKey = marked && container.contains(marked) ? marked.getAttribute('data-browse-key') : null;
        }
        memory.set(key, {
            top: container.scrollTop,
            left: container.scrollLeft,
            focusKey: lastFocusKey,
            horizontal: horizontalScrollers(container).map((element) => ({
                key: element.getAttribute('data-browse-scroll-key'), left: element.scrollLeft,
            })),
        });
        return true;
    };

    const cancelRestore = () => {
        if (disposed) return;
        pending = false;
        ignoreScroll = false;
        clearWork();
    };

    const interacted = (event) => {
        if (disposed) return;
        cancelRestore();
        const marked = ['pointerdown', 'touchstart'].includes(event.type) && container.contains(event.target)
            ? event.target.closest?.('[data-browse-key]') : null;
        const selectedKey = marked && container.contains(marked) ? marked.getAttribute('data-browse-key') : undefined;
        // Touch links need not receive focus, and navigation may unmount this view
        // before the next frame. Save their keyed selection and current position now.
        capture(selectedKey);
        // Default wheel/key/touch handling runs after this capture-phase listener.
        frame = window.requestAnimationFrame(() => { frame = null; capture(selectedKey); });
    };

    const focusChanged = () => {
        if (restoring || !ready) return;
        cancelRestore();
        capture();
    };

    const tryRestore = () => {
        if (disposed || !pending || !ready) return;
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
        if (deadline === null) deadline = Date.now() + RESTORE_WAIT_MS;
        if (!visible(container)) {
            // A cached view can remain hidden for a commit after becoming active.
            if (Date.now() < deadline) timer = window.setTimeout(tryRestore, RETRY_MS);
            else { pending = false; clearWork(); }
            return;
        }
        const top = scrollTarget(target.top, container.scrollHeight, container.clientHeight);
        const left = scrollTarget(target.left, container.scrollWidth, container.clientWidth, true);
        const scrollers = horizontalScrollers(container);
        const horizontal = target.horizontal.map((position) => {
            const element = scrollers.find((item) => item.getAttribute('data-browse-scroll-key') === position.key);
            return { element, position: element ? scrollTarget(position.left, element.scrollWidth, element.clientWidth, true) : null };
        });
        const focused = findKeyed(container, 'data-browse-key', target.focusKey);
        const complete = top.available && left.available && horizontal.every((item) => item.position?.available)
            && (!target.focusKey || focused);
        if (!complete && Date.now() < deadline) {
            timer = window.setTimeout(tryRestore, RETRY_MS);
            return;
        }

        pending = false;
        clearWork();
        restoring = true;
        ignoreScroll = true;
        container.scrollTop = top.value;
        container.scrollLeft = left.value;
        if (!saved) scrollers.forEach((element) => { element.scrollLeft = 0; });
        horizontal.forEach(({ element, position }) => { if (element && position) element.scrollLeft = position.value; });
        // Restore the preview's logical selection without requiring DOM focus.
        if (focused) onRestoreSelection?.(target.focusKey);
        // Do not take focus from a search field, navigation button, or open overlay.
        const active = document.activeElement;
        if (focused && (!active || active === document.body || container.contains(active))) {
            const focusable = focused.matches('a[href], button, input, select, textarea, [tabindex]') ? focused
                : focused.querySelector('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])');
            if (focusable && !focusable.disabled) {
                const item = focusable.getBoundingClientRect();
                const bounds = container.getBoundingClientRect();
                if (item.bottom > bounds.top && item.top < bounds.bottom && item.right > bounds.left && item.left < bounds.right) {
                    focusable.focus({ preventScroll: true });
                    if (document.activeElement === focusable) onRestoreFocus?.(target.focusKey);
                }
            }
        }
        restoring = false;
        // Native scroll can arrive much later than the next animation frame.
        // Keep ignoring this exact applied position until input or a real change.
        ignoredPosition = positionSignature(container);
    };

    const resized = () => { if (!disposed && pending) tryRestore(); };
    container.addEventListener('scroll', capture, true);
    container.addEventListener('focusin', focusChanged);
    INPUT_EVENTS.forEach((name) => document.addEventListener(name, interacted, { capture: true, passive: true }));
    window.addEventListener('resize', resized);

    return {
        container,
        key,
        capture,
        cancelRestore,
        update(options) {
            if (disposed) return;
            onRestoreFocus = options.onRestoreFocus;
            onRestoreSelection = options.onRestoreSelection;
            if (options.ready !== true) {
                clearWork();
                if (ready) {
                    ignoreScroll = true;
                    ignoredPosition = null;
                }
                ready = false;
                deadline = null;
                return;
            }
            ready = true;
            if (pending && !observer && typeof window.ResizeObserver === 'function') {
                observer = new window.ResizeObserver(resized);
                observer.observe(container);
                Array.from(container.children).slice(0, MAX_SCROLLERS).forEach((child) => observer.observe(child));
            }
            tryRestore();
        },
        dispose() {
            disposed = true;
            clearWork();
            container.removeEventListener('scroll', capture, true);
            container.removeEventListener('focusin', focusChanged);
            INPUT_EVENTS.forEach((name) => document.removeEventListener(name, interacted, true));
            window.removeEventListener('resize', resized);
            // Never sample DOM here: React may already have hidden or replaced it.
        },
    };
};

/**
 * routeKey: JSON.stringify([location.key, location.pathname, location.search]).
 * accountScope: a stable account ID or explicit guest scope; null disables memory.
 * ready: current URL's model is ready, not merely a stale model still on screen.
 * contentVersion: rerender signal when async children/layout become available.
 * Mark focusable cards with data-browse-key and optional horizontal lists with
 * data-browse-scroll-key. No storage, pagination requests, or user-data writes.
 */
const useBrowseMemory = ({ containerRef, routeKey, accountScope, active = true, ready = false, contentVersion, onRestoreFocus, onRestoreSelection }) => {
    const controllerRef = React.useRef(null);
    // Reconcile each commit so a ref attached only after loading is also supported.
    React.useLayoutEffect(() => {
        const container = containerRef.current;
        const key = createBrowseMemoryKey(accountScope, routeKey);
        const current = controllerRef.current;
        if (!active || !key || !container || current && (current.key !== key || current.container !== container)) {
            current?.dispose();
            controllerRef.current = null;
        }
        if (active && key && container) {
            if (!controllerRef.current) controllerRef.current = createController(container, key);
            controllerRef.current.update({ ready, contentVersion, onRestoreFocus, onRestoreSelection });
        }
    });
    React.useLayoutEffect(() => () => {
        controllerRef.current?.dispose();
        controllerRef.current = null;
    }, []);
    const capture = React.useCallback(() => controllerRef.current?.capture() || false, []);
    const cancelRestore = React.useCallback(() => controllerRef.current?.cancelRestore(), []);
    return { capture, cancelRestore };
};

module.exports = useBrowseMemory;
