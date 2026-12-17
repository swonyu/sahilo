// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.

// Compare visual target bounds with every clipping ancestor. Native nearest
// scrolling performs the reveal; physical pixels are never assigned to scrollTop.
function isClipped(target, view) {
    const rect = target.getBoundingClientRect();
    if (!target.getClientRects().length || rect.width <= 0 || rect.height <= 0) return false;
    let left = 0, top = 0, right = view.innerWidth, bottom = view.innerHeight;
    for (let parent = target.parentElement; parent; parent = parent.parentElement) {
        const style = view.getComputedStyle(parent);
        const clipX = /auto|scroll|hidden|clip/.test(style.overflowX);
        const clipY = /auto|scroll|hidden|clip/.test(style.overflowY);
        if (!clipX && !clipY) continue;
        const box = parent.getBoundingClientRect();
        const scaleX = parent.offsetWidth ? box.width / parent.offsetWidth : 1;
        const scaleY = parent.offsetHeight ? box.height / parent.offsetHeight : scaleX;
        if (clipX) {
            left = Math.max(left, box.left + parent.clientLeft * scaleX);
            right = Math.min(right, box.left + (parent.clientLeft + parent.clientWidth) * scaleX);
        }
        if (clipY) {
            top = Math.max(top, box.top + parent.clientTop * scaleY);
            bottom = Math.min(bottom, box.top + (parent.clientTop + parent.clientHeight) * scaleY);
        }
    }
    // Integer client sizes can differ by a fraction of one scaled CSS pixel.
    const tolerance = Math.max(1, target.offsetWidth ? rect.width / target.offsetWidth : 1);
    return rect.left < left - tolerance || rect.right > right + tolerance ||
        rect.top < top - tolerance || rect.bottom > bottom + tolerance;
}

function watchViewportFocus(scope) {
    const doc = scope?.ownerDocument;
    const view = doc?.defaultView;
    if (!view || typeof view.requestAnimationFrame !== 'function') return () => { /* No browser layout to observe. */ };
    let pending = null;
    let frame = null;
    let expiry = null;
    let generation = 0;
    let disposed = false;
    const cancel = () => {
        generation++;
        pending = null;
        if (frame !== null) view.cancelAnimationFrame(frame);
        if (expiry !== null) view.clearTimeout(expiry);
        frame = null;
        expiry = null;
    };
    const eligible = (target) => target && target !== scope && target.isConnected &&
        scope.contains(target) && target.matches(':focus-visible') &&
        typeof target.scrollIntoView === 'function' && !doc.hidden;
    const schedule = () => {
        if (!pending || disposed) return;
        if (frame !== null) view.cancelAnimationFrame(frame);
        const token = ++generation;
        frame = view.requestAnimationFrame(() => {
            if (disposed || token !== generation || !pending) return;
            frame = view.requestAnimationFrame(() => {
                if (disposed || token !== generation || !pending) return;
                const request = pending;
                frame = null;
                if (doc.activeElement !== request.target || view.location.href !== request.location ||
                    !eligible(request.target)) { cancel(); return; }
                // A stale notice reservation can temporarily collapse main on rotation.
                // Wait for its observation within the resize deadline, not a future content change.
                if (scope.clientWidth <= 0 || scope.clientHeight <= 0) return;
                cancel(); // A reveal must not rearm itself through layout changes.
                if (isClipped(request.target, view)) {
                    request.target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
                }
            });
        });
    };
    const resize = () => {
        cancel();
        const target = doc.activeElement;
        if (!disposed && eligible(target)) {
            pending = { target, location: view.location.href };
            expiry = view.setTimeout(cancel, 500);
            schedule();
        }
    };
    const visibility = () => { if (doc.hidden) cancel(); };
    // Observation alone never arms recovery: delayed notices and ordinary
    // content/scroll changes do not cause unsolicited scrolling.
    const observer = typeof view.ResizeObserver === 'function' ? new view.ResizeObserver(schedule) : null;
    observer?.observe(scope);
    view.addEventListener('resize', resize);
    for (const name of ['hashchange', 'popstate', 'pagehide']) view.addEventListener(name, cancel);
    const inputEvents = ['focusin', 'focusout', 'keydown', 'pointerdown', 'touchstart', 'wheel'];
    for (const name of inputEvents) doc.addEventListener(name, cancel, { capture: true, passive: true });
    doc.addEventListener('visibilitychange', visibility);
    return () => {
        disposed = true;
        cancel();
        observer?.disconnect();
        view.removeEventListener('resize', resize);
        for (const name of ['hashchange', 'popstate', 'pagehide']) view.removeEventListener(name, cancel);
        for (const name of inputEvents) doc.removeEventListener(name, cancel, true);
        doc.removeEventListener('visibilitychange', visibility);
    };
}

module.exports = { watchViewportFocus };
