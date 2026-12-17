const { normalizeReleaseResponse, validMonth, validDate, REGIONS, pruneSnapshot, degradeSnapshot, MAX_STALE_AGE, viewerTimeZone } = require('./releasePolicy');
// Client reuse only. The gateway independently caches source data for up to an hour, so `force` bypasses
// this cache but can still receive the gateway's earlier snapshot (see fetchedAt / nextRefreshAt).
const TTL = 5 * 60 * 1000;
const MAX_CACHE = 4;
const cache = new Map();
const abortError = () => Object.assign(new Error('cancelled'), { name: 'AbortError' });
const loadReleases = async ({ month, region = 'SA', start, timeZone = viewerTimeZone() || 'UTC', signal, force = false, fetchImpl = fetch, now = Date.now }) => {
    if (!validMonth(month) || !REGIONS.includes(region) || (start && (!validDate(start) || !start.startsWith(`${month}-`)))) throw new Error('invalid_calendar_query');
    if (typeof timeZone !== 'string' || timeZone.length > 80 || !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(timeZone)) throw new Error('invalid_calendar_query');
    try { timeZone = new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone; } catch { throw new Error('invalid_calendar_query'); }
    if (signal?.aborted) throw abortError();
    const key = `${month}:${region}:${start || ''}:${timeZone}`;
    const cached = cache.get(key);
    if (!force && cached) {
        const age = now() - cached.time;
        // Expired rows are pruned on every hit; a snapshot that is no longer usable leaves the cache.
        const usable = age >= 0 && age < TTL ? pruneSnapshot(cached.data, now()) : null;
        if (usable) return usable;
    }
    const params = new URLSearchParams({ month, region, timeZone, ...(start ? { start } : {}) });
    try {
        const response = await fetchImpl(`/api/calendar/releases?${params}`, { signal, credentials: 'same-origin', headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error('calendar_unavailable');
        // An HTTP 200 body is checked like fallback data: invalid, future or expired snapshots are rejected.
        const data = pruneSnapshot(normalizeReleaseResponse(await response.json()), now());
        if (signal?.aborted) throw abortError();
        if (!data) throw new Error('calendar_snapshot_unusable');
        cache.delete(key); cache.set(key, { time: now(), data });
        while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
        return data;
    } catch (error) {
        if (signal?.aborted || error.name === 'AbortError') throw abortError();
        // Preserve a still-valid earlier result (marked stale, event by event) and discard an expired one.
        const fallback = cached ? degradeSnapshot(cached.data, now()) : null;
        if (cached && !fallback) cache.delete(key);
        error.cached = fallback;
        throw error;
    }
};
const clearReleaseCache = () => cache.clear();
module.exports = { loadReleases, clearReleaseCache, TTL, MAX_CACHE, MAX_STALE_AGE };
