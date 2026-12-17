// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const { loadDiscovery } = require('./discoveryClient');

// Cinemeta receives public title IDs, never account identities, raw library records
// or website credentials, through the same metadata requests used by Home.
async function loadCommunity({ fetchImpl = fetch, signal } = {}) {
    const controller = new AbortController();
    const aborted = () => Object.assign(new Error('Community request cancelled'), { name: 'AbortError' });
    if (signal?.aborted) throw aborted();
    let stop;
    const stopped = new Promise((_, reject) => { stop = reject; });
    const cancel = () => { controller.abort(); stop(aborted()); };
    signal?.addEventListener('abort', cancel, { once: true });
    // Bound the entire request, including metadata and transports that ignore abort.
    const timer = setTimeout(() => {
        controller.abort();
        stop(Object.assign(new Error('Community request timed out'), { name: 'TimeoutError' }));
    }, 30000);
    try {
        return await Promise.race([stopped, (async () => {
            const response = await fetchImpl('/account/community-popular', {
                credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal: controller.signal,
            });
            if (!response.ok) throw new Error('Community picks unavailable');
            const body = await response.json();
            if (body?.windowDays !== 30 || body?.minimumAccounts !== 3 || !Array.isArray(body?.items) || body.items.length > 12 ||
                body.items.some((item) => !item || !['movie', 'series'].includes(item.type) || typeof item.id !== 'string' || !/^tt\d{1,12}$/.test(item.id))) {
                throw new Error('Invalid community picks');
            }
            if (controller.signal.aborted) throw aborted();
            const seeds = body.items.map(({ id, type }) => [type, id]);
            const result = await loadDiscovery({ seeds, fetchImpl, signal: controller.signal });
            return { items: result.items, failures: result.failures, total: seeds.length };
        })()]);
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
    }
}
module.exports = { loadCommunity };
