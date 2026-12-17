// The core remains local/guest; the website session owns only library records.
const LIBRARY_KEYS = new Set(['library', 'library_recent']);
const { primeWorkspaceAccess } = require('../common/workspaceAccessRequest');
const { CinemaSetupError, CinemaProfileError, readCinemaProfile } = require('./cinemaProfile');
const { isStandaloneConfig } = require('../common/remoteSources');
let enabled = false;
let cinema = false;
let accountId;
let pending = new Map();
let saving = null;
let retryTimer;
const request = async (url, options = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try { return await fetch(url, { ...options, credentials: 'same-origin', cache: 'no-store', signal: controller.signal }); }
    finally { clearTimeout(timer); }
};
const itemsFrom = (raw) => {
    try { return JSON.parse(raw)?.items || {}; } catch { return {}; }
};
const mergeItems = (...collections) => {
    const merged = {};
    for (const items of collections) for (const item of Object.values(items)) {
        if (!item?._id) continue;
        const previous = merged[item._id];
        if (!previous || Date.parse(item._mtime) >= Date.parse(previous._mtime)) merged[item._id] = item;
    }
    return merged;
};
async function flushAccountLibrary() {
    if (saving) return saving;
    clearTimeout(retryTimer);
    saving = (async () => {
        while (pending.size) {
            const batch = [...pending.values()].slice(0, 30);
            const response = await request('/account/library', { method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Streamio-Account': accountId },
                body: JSON.stringify({ items: batch }) });
            if (!response.ok) throw Error('Your library has not synced yet. Please retry before signing out.');
            for (const item of batch) if (pending.get(item._id) === item) pending.delete(item._id);
        }
    })().finally(() => { saving = null; });
    return saving;
}
const scheduleSave = () => {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
        flushAccountLibrary().catch(() => {
            window.dispatchEvent(new CustomEvent('streamio:notice', { detail: 'Library sync is waiting for a connection.' }));
            retryTimer = setTimeout(scheduleSave, 10000);
        });
    }, 500);
};
async function prepareAccountStorage() {
    const response = await request('/workspace-access.json', { headers: { Accept: 'application/json' } });
    if (response.status === 404) return;
    if (!response.ok) throw Error('Please sign in to your website account.');
    const access = await response.json();
    if (typeof access.username !== 'string') return;
    // Cinema must check the untouched browser profile before account setup can
    // clear native sign-in data, merge libraries or notify other components.
    cinema = access.catalogPreset === 'cinema';
    try {
        await prepareLibrary(access);
        return cinema;
    } catch (error) {
        if (cinema && !(error instanceof CinemaSetupError)) throw new CinemaSetupError();
        throw error;
    }
}
async function prepareLibrary(access) {
    const savedProfile = cinema ? readCinemaProfile(localStorage, location.origin) : null;
    if (cinema) {
        const setup = await request('/site-config.json', { headers: { Accept: 'application/json' } });
        const config = setup.ok ? await setup.json() : null;
        if (config?.catalogPreset !== 'cinema' || !isStandaloneConfig(config, location.origin)) throw new CinemaSetupError();
        if (readCinemaProfile(localStorage, location.origin) !== savedProfile) throw new CinemaProfileError();
    }
    primeWorkspaceAccess(access);
    accountId = access.accountId;
    if (typeof accountId !== 'string') throw Error('Account storage is updating. Reload shortly.');
    if (!cinema) window.dispatchEvent(new Event('streamio:account-updated'));
    const remote = await request('/account/library', { headers: { Accept: 'application/json' } });
    if (!remote.ok) throw Error('Could not load your private library. Reload to retry.');
    const remoteLibrary = await remote.json();
    if (remoteLibrary.accountId !== accountId) throw Error('Your account changed. Reload to continue.');
    if (cinema && readCinemaProfile(localStorage, location.origin) !== savedProfile) throw new CinemaProfileError();
    const saved = remoteLibrary.items || {};
    const previousAccount = localStorage.getItem('streamio-account');
    const local = previousAccount && previousAccount !== accountId ? {}
        : mergeItems(...[...LIBRARY_KEYS].map((key) => itemsFrom(localStorage.getItem(key))));
    const merged = mergeItems(saved, local);
    for (const item of Object.values(merged)) {
        if (!saved[item._id] || Date.parse(item._mtime) > Date.parse(saved[item._id]._mtime)) pending.set(item._id, item);
    }
    const sorted = Object.values(merged).sort((a, b) => Date.parse(b._mtime) - Date.parse(a._mtime));
    localStorage.setItem('library_recent', JSON.stringify({ uid: null, items: Object.fromEntries(sorted.slice(0, 200).map((item) => [item._id, item])) }));
    localStorage.setItem('library', JSON.stringify({ uid: null, items: Object.fromEntries(sorted.slice(200).map((item) => [item._id, item])) }));
    if (!cinema) {
        const profile = JSON.parse(localStorage.getItem('profile') || 'null');
        if (profile?.auth) { profile.auth = null; localStorage.setItem('profile', JSON.stringify(profile)); }
    }
    enabled = true;
    localStorage.setItem('streamio-account', accountId);
    window.dispatchEvent(new Event('streamio:account-updated'));
    window.addEventListener('storage', (event) => {
        if ((event.key === null || event.key === 'streamio-account') && localStorage.getItem('streamio-account') !== accountId) window.location.reload();
    });
    if (pending.size) await flushAccountLibrary();
    window.addEventListener('online', scheduleSave);
    document.addEventListener('visibilitychange', () => { if (document.hidden && pending.size) scheduleSave(); });
    // A logout must not discard a pending library write through Clear-Site-Data.
    document.addEventListener('click', (event) => {
        const link = event.target.closest?.('a[href="/logout"]');
        if (!link || !pending.size) return;
        event.preventDefault();
        flushAccountLibrary().then(() => window.location.assign('/logout')).catch((error) => {
            window.dispatchEvent(new CustomEvent('streamio:notice', { detail: error.message }));
        });
    }, true);
}
const accountStorage = {
    getItem: (key) => cinema && key === 'profile' ? readCinemaProfile(localStorage, location.origin) : localStorage.getItem(key),
    setItem: (key, value) => {
        if (enabled && localStorage.getItem('streamio-account') !== accountId) {
            window.location.reload();
            return;
        }
        const previous = enabled && LIBRARY_KEYS.has(key) ? itemsFrom(localStorage.getItem(key)) : null;
        localStorage.setItem(key, value);
        if (LIBRARY_KEYS.has(key)) window.dispatchEvent(new Event('streamio:library-updated'));
        if (!previous) return;
        for (const item of Object.values(itemsFrom(value))) {
            if (JSON.stringify(previous[item._id]) !== JSON.stringify(item)) pending.set(item._id, item);
        }
        if (pending.size) scheduleSave();
    },
    removeItem: (key) => {
        if (enabled && localStorage.getItem('streamio-account') !== accountId) {
            window.location.reload();
            return;
        }
        localStorage.removeItem(key);
        if (LIBRARY_KEYS.has(key)) window.dispatchEvent(new Event('streamio:library-updated'));
    },
};
module.exports = { accountStorage, prepareAccountStorage, flushAccountLibrary, mergeItems,
    isWebsiteAccount: () => enabled, getActiveAccountId: () => enabled ? accountId : null };
