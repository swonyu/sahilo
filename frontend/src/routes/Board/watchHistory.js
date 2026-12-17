// Streamio Home additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Read the existing private library without copying it into another persistent store.
const HISTORY_EVENT = 'streamio:library-updated';
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_HISTORY = 200;
const number = (value) => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
const timestamp = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : 0;
function readWatchHistory(storage, activeAccountId) {
    try {
        const owner = storage.getItem('streamio-account');
        if ((activeAccountId || owner) && activeAccountId !== owner) return { owner: null, items: [], signature: 'account-mismatch' };
        const merged = new Map();
        for (const key of ['library_recent', 'library']) {
            const raw = storage.getItem(key);
            if (!raw || raw.length > MAX_BYTES) continue;
            let items;
            try { items = JSON.parse(raw)?.items; } catch (_) { continue; }
            if (!items || typeof items !== 'object' || Array.isArray(items)) continue;
            for (const item of Object.values(items).slice(0, 5000)) {
                if (!item || typeof item._id !== 'string' || !/^[\w:.-]{1,256}$/.test(item._id) || !['movie', 'series', 'anime'].includes(item.type)) continue;
                const id = `${item.type}:${item._id}`, mtime = timestamp(item._mtime);
                if (merged.has(id) && merged.get(id).mtime > mtime) continue;
                const state = item.state || {};
                merged.set(id, { key: id, type: item.type, mtime, removed: Boolean(item.removed), temp: item.temp === true,
                    timeWatched: number(state.timeWatched), duration: number(state.duration),
                    flaggedWatched: number(state.flaggedWatched), lastWatched: timestamp(state.lastWatched) });
            }
        }
        // Unsaved playback is removed + temp in core; a non-temporary tombstone
        // is an explicit removal. The ranker still requires meaningful viewing.
        const items = [...merged.values()].filter((item) => !item.removed || item.temp)
            .sort((a, b) => (b.lastWatched || b.mtime) - (a.lastWatched || a.mtime)).slice(0, MAX_HISTORY);
        const signature = JSON.stringify([owner, items.map((item) => [item.key, Math.floor(item.timeWatched / 30000),
            item.duration, item.flaggedWatched, Math.floor(item.lastWatched / 86400000)])]);
        return { owner, items, signature };
    } catch (_) { return { owner: null, items: [], signature: 'storage-unavailable' }; }
}
module.exports = { HISTORY_EVENT, MAX_HISTORY, readWatchHistory };
