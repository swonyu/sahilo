// Streamio Services additions, 2026. GPL-2.0; see frontend/LICENSE.md.

const { isCollectionFilm } = require('./movieCollections');

const LIBRARY_KEYS = ['library', 'library_recent'];
const MODEL = 'meta_details';
const MAX_BATCH = 23;
const MOVIE_TIMEOUT = 8000;
const BATCH_TIMEOUT = 60000;
const unavailable = () => new Error('Collection library unavailable');
const timeout = () => Object.assign(new Error('Collection library request timed out'), { timedOut: true });

const profileId = (profile) => profile?.auth?.user?._id ?? null;
const getLibraryOwner = (storage, websiteAccount, coreAccount) => {
    try {
        const stored = storage.getItem('streamio-account');
        if (websiteAccount) return stored === websiteAccount && coreAccount === null ? `website:${websiteAccount}` : null;
        return stored === null && coreAccount ? `core:${coreAccount}` : null;
    } catch (_) {
        return null;
    }
};

// Read the same two buckets consumed by the account bridge. Cache only the
// parsed snapshots for this mounted view; never copy or change library data.
const createLibraryReader = (storage, ids) => {
    const cache = new Map();
    return (uid) => {
        try {
            const buckets = LIBRARY_KEYS.map((key) => {
                const raw = storage.getItem(key);
                if (cache.get(key)?.raw !== raw || !cache.has(key)) {
                    cache.set(key, { raw, bucket: raw === null ? null : JSON.parse(raw) });
                }
                return cache.get(key).bucket;
            });
            if (buckets.some((bucket) => bucket && (bucket.uid !== uid || !bucket.items ||
                typeof bucket.items !== 'object' || Array.isArray(bucket.items)))) return null;

            const saved = new Set();
            for (const id of ids) {
                let newest = null;
                for (const bucket of buckets) {
                    const item = bucket?.items[id];
                    if (item?._id !== id || item.type !== 'movie') continue;
                    if (newest === null || (Date.parse(item._mtime) || 0) >= (Date.parse(newest._mtime) || 0)) newest = item;
                }
                // The core MetaDetails and Library filters both use !removed.
                if (newest && (newest.removed === false || newest.removed === 0)) saved.add(id);
            }
            return saved;
        } catch (_) {
            return null;
        }
    };
};

const loadMovie = (id) => ({
    action: 'Load',
    args: { model: 'MetaDetails', args: { metaPath: { resource: 'meta', type: 'movie', id, extra: [] }, streamPath: null, guessStream: false } },
});
const addMovie = (meta) => ({ action: 'Ctx', args: { action: 'AddToLibrary', args: meta } });
const matchingMovie = (state, id) => {
    const path = state?.selected?.metaPath;
    if (path?.resource !== 'meta' || path.type !== 'movie' || path.id !== id) return undefined;
    const item = state.metaItem?.content;
    if (item?.type === 'Err') throw unavailable();
    if (item?.type !== 'Ready') return undefined;
    const meta = item.content;
    if (meta?.id !== id || meta.type !== 'movie' || typeof meta.name !== 'string' || !meta.name.trim()) throw unavailable();
    return meta;
};

// One subscriber and at most one read at a time, even when the core emits a
// burst of state changes. Set the deadline before dispatch so a stalled bridge
// cannot keep the view locked. Abort detaches the JS listener; an already
// posted core message cannot be recalled.
const waitFor = ({ core, model, signal, ms, start, inspect }) => new Promise((resolve, reject) => {
    if (signal.aborted) { reject(unavailable()); return; }
    let settled = false, started = false, reading = false, changed = false;
    const finish = (error, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        if (model) core.off('state', onState);
        if (error) reject(error);
        else resolve(result);
    };
    const abort = () => finish(unavailable());
    const read = async () => {
        if (!started || settled || reading) return;
        reading = true;
        try {
            do {
                changed = false;
                const state = await core.transport.getState(model);
                if (settled) return;
                const result = inspect(state);
                if (result !== undefined) { finish(null, result); return; }
            } while (changed);
        } catch (error) {
            finish(error);
        } finally {
            reading = false;
        }
    };
    const onState = (models) => {
        if (!models.includes(model)) return;
        changed = true;
        void read();
    };
    const timer = setTimeout(() => finish(timeout()), ms);
    signal.addEventListener('abort', abort, { once: true });
    if (model) core.on('state', onState);
    Promise.resolve().then(() => {
        if (settled) return undefined;
        return start();
    }).then((result) => {
        if (settled) return;
        started = true;
        if (model) void read();
        else finish(null, result);
    }, (error) => finish(error));
});

const createCollectionSaver = ({
    core, isActive, readOwner, readLibrary, onProgress,
    movieTimeout = MOVIE_TIMEOUT, batchTimeout = BATCH_TIMEOUT,
}) => {
    let job = null;
    const cancel = (invalidate = false) => {
        if (!job) return;
        job.invalidated ||= invalidate;
        job.controller.abort();
    };
    const run = async (requested) => {
        if (job || !isActive()) return null;
        const owner = readOwner();
        if (!owner || !readLibrary()) return null;
        const ids = [...new Set(requested.filter(isCollectionFilm))].slice(0, MAX_BATCH);
        if (!ids.length) return null;

        const controller = new AbortController();
        const { signal } = controller;
        const activeJob = { controller, invalidated: false };
        const current = () => !activeJob.invalidated && isActive() && readOwner() === owner;
        const guard = () => {
            if (signal.aborted || !current()) throw unavailable();
        };
        const start = (action, model) => {
            guard();
            return core.transport.dispatch(action, model);
        };
        const result = { total: ids.length, added: 0, skipped: 0, failed: [], remaining: ids.length };
        const publish = (busy) => {
            if (current()) onProgress({ ...result, failed: result.failed.slice(), busy });
        };
        let loaded = false;
        job = activeJob;
        const timer = setTimeout(() => controller.abort(), batchTimeout);
        try {
            publish(true);
            for (const id of ids) {
                if (!current() || signal.aborted) break;
                try {
                    const saved = readLibrary();
                    if (!saved) break;
                    if (saved.has(id)) {
                        result.skipped++;
                    } else {
                        const meta = await waitFor({ core, model: MODEL, signal, ms: movieTimeout,
                            start: () => {
                                guard();
                                loaded = true;
                                return start(loadMovie(id), MODEL);
                            }, inspect: (state) => matchingMovie(state, id) });
                        guard();
                        if (meta.inLibrary === true || readLibrary()?.has(id)) {
                            result.skipped++;
                        } else {
                            // Check the live core profile too; the React profile and
                            // website storage marker are guarded independently.
                            const ctx = await waitFor({ core, signal, ms: movieTimeout, start: () => core.transport.getState('ctx') });
                            const coreOwner = owner.startsWith('core:') ? owner.slice(5) : null;
                            if (!ctx?.profile || profileId(ctx.profile) !== coreOwner || !readLibrary()) break;

                            let skipped = false;
                            await waitFor({ core, model: MODEL, signal, ms: movieTimeout,
                                start: () => {
                                    guard();
                                    const savedNow = readLibrary();
                                    if (!savedNow) throw unavailable();
                                    if (savedNow.has(id)) { skipped = true; return undefined; }
                                    return start(addMovie(meta));
                                },
                                inspect: (state) => skipped || matchingMovie(state, id)?.inLibrary === true ? true : undefined,
                            });
                            guard();
                            if (skipped) result.skipped++;
                            else result.added++;
                        }
                    }
                } catch (error) {
                    if (!current() || signal.aborted) break;
                    result.failed.push(id);
                    if (error?.timedOut) {
                        // The core cannot cancel an add-on request already sent.
                        // Stop here instead of stacking more unresolved requests.
                        result.remaining--;
                        break;
                    }
                }
                result.remaining--;
                publish(true);
            }
        } finally {
            clearTimeout(timer);
            if (loaded && current()) {
                // Never unload a newly opened movie's shared MetaDetails model.
                void core.transport.dispatch({ action: 'Unload' }, MODEL).catch(() => undefined);
            }
            job = null;
            publish(false);
        }
        return { ...result, failed: result.failed.slice() };
    };
    return { run, cancel };
};

module.exports = { LIBRARY_KEYS, profileId, getLibraryOwner, createLibraryReader, createCollectionSaver };
