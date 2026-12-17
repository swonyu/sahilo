// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// SPDX-License-Identifier: GPL-2.0-only
// The keyed, ready-gated restoration approach is adapted from Stremio Web's
// useScrollMemory.ts at 991c0dedad545f212844522f170027455cd31954.
// Its source credit and original notice are retained in browseMemory.provenance.md.

const MAX_ENTRIES = 40;
const MAX_AGE_MS = 30 * 60 * 1000;
const MAX_SCROLLERS = 24;

const boundedString = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;
const finite = (value) => typeof value === 'number' && Number.isFinite(value) ? value : 0;

const createBrowseMemoryKey = (accountScope, routeKey) => {
    const account = boundedString(accountScope, 512);
    const route = boundedString(routeKey, 8192);
    return account && route ? JSON.stringify([account, route]) : null;
};

const copySnapshot = (snapshot) => ({
    top: Math.max(0, finite(snapshot?.top)),
    left: finite(snapshot?.left),
    focusKey: boundedString(snapshot?.focusKey, 2048),
    horizontal: Array.isArray(snapshot?.horizontal) ? snapshot.horizontal.slice(0, MAX_SCROLLERS)
        .filter((item) => boundedString(item?.key, 2048))
        .map((item) => ({ key: item.key, left: finite(item.left) })) : [],
});

// Process memory only. Keys and snapshots contain no DOM nodes or account objects.
const createBrowseMemoryStore = ({ limit = MAX_ENTRIES, maxAge = MAX_AGE_MS, now = Date.now } = {}) => {
    const entries = new Map();
    const prune = () => {
        const time = now();
        for (const [key, entry] of entries) {
            if (time - entry.at >= maxAge || time < entry.at) entries.delete(key);
        }
    };
    return {
        get(key) {
            prune();
            const entry = entries.get(key);
            if (!entry) return null;
            entries.delete(key);
            entries.set(key, entry);
            return copySnapshot(entry.snapshot);
        },
        set(key, snapshot) {
            if (typeof key !== 'string' || !key || limit < 1) return;
            prune();
            entries.delete(key);
            entries.set(key, { at: now(), snapshot: copySnapshot(snapshot) });
            while (entries.size > limit) entries.delete(entries.keys().next().value);
        },
        clear() { entries.clear(); },
    };
};

const scrollTarget = (position, extent, viewport, horizontal = false) => {
    const maximum = Math.max(0, finite(extent) - Math.max(0, finite(viewport)));
    const requested = horizontal ? finite(position) : Math.max(0, finite(position));
    return {
        value: Math.max(horizontal ? -maximum : 0, Math.min(requested, maximum)),
        available: Math.abs(requested) <= maximum + 1,
    };
};

module.exports = { createBrowseMemoryKey, createBrowseMemoryStore, scrollTarget, MAX_SCROLLERS };
