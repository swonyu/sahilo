// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const { createTimeoutAbort } = require('./booksAsync');
const booksSearchKey = ({ query, language, format, source, field }) => JSON.stringify([
    String(query || '').trim(), language || 'all', format || 'all', source || 'all', field || 'title',
]);
const isBooksSearchCurrent = (responseKey, currentKey) => typeof responseKey === 'string' && responseKey === currentKey;
function startBooksSearchRequest(url, { fetchImpl = fetch, onSessionExpired = () => undefined, onTimeout = () => undefined, timeoutMs = 10000, timers = globalThis, readJson = (response) => response.json() } = {}) {
    const controller = new AbortController();
    const timeout = createTimeoutAbort(controller, onTimeout, timeoutMs, timers);
    const promise = Promise.resolve().then(() => fetchImpl(url, {
        credentials: 'same-origin', cache: 'no-store', signal: controller.signal, headers: { Accept: 'application/json' },
    })).then(async (response) => {
        if (controller.signal.aborted) return null;
        if (response.status === 401 || response.status === 403) {
            onSessionExpired();
            const error = new Error('session_expired');
            error.code = 'session_expired';
            throw error;
        }
        if (!response.ok) throw new Error('search_unavailable');
        const data = await readJson(response);
        return controller.signal.aborted ? null : data;
    }).finally(() => timeout.dispose());
    return { promise, cancel() { timeout.dispose(); controller.abort(); }, signal: controller.signal };
}
module.exports = { booksSearchKey, isBooksSearchCurrent, startBooksSearchRequest };
