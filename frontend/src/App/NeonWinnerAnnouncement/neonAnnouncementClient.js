// Fixed same-origin data path. No API work unless the controller is explicitly enabled.
const ENDPOINT = '/neon-announcement.json';
const MAX_BYTES = 16 * 1024;
async function loadAnnouncement({ signal, fetchImpl = fetch, now = () => performance.now(), timeoutMs = 5000 } = {}) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, Math.max(1, Math.min(timeoutMs, 5000)));
    const requestStartedAt = now();
    try {
        if (controller.signal.aborted) throw Error('unavailable');
        const response = await fetchImpl(ENDPOINT, { method: 'GET', cache: 'no-store',
            credentials: 'same-origin', redirect: 'error', referrerPolicy: 'no-referrer',
            headers: { Accept: 'application/json' }, signal: controller.signal });
        if (!response.ok || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') || '') || Number(response.headers.get('content-length')) > MAX_BYTES) throw Error('unavailable');
        const reader = response.body?.getReader();
        if (!reader) throw Error('unavailable');
        let body = '', size = 0;
        const decoder = new TextDecoder('utf-8', { fatal: true });
        try {
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                size += value.byteLength;
                if (size > MAX_BYTES) { await reader.cancel(); throw Error('unavailable'); }
                body += decoder.decode(value, { stream: true });
            }
        } finally { reader.releaseLock(); }
        if (controller.signal.aborted) throw Error('unavailable');
        return { snapshot: JSON.parse(body + decoder.decode()), requestStartedAt, receivedAt: now() };
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}
function createPoller({ enabled = false, eligible, publish, load = loadAnnouncement }) {
    let stopped = false, generation = 0, current;
    return {
        async refresh() {
            const mine = ++generation;
            current?.abort(); current = null;
            if (stopped || !enabled || !eligible()) { publish(undefined); return; }
            const controller = new AbortController(); current = controller;
            try {
                const result = await load({ signal: controller.signal });
                if (!stopped && mine === generation) publish(eligible() ? result : undefined);
            } catch { if (!stopped && mine === generation) publish(undefined); }
            finally { if (mine === generation) current = null; }
        },
        stop() { stopped = true; generation++; current?.abort(); current = null; publish(undefined); }
    };
}
module.exports = { ENDPOINT, loadAnnouncement, createPoller };
