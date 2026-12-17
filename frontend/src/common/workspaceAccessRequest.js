// Coalesce callers without letting an earlier account response restore stale access.
let pending, cached, expires = 0, generation = 0;
function normalizeAccess(value) {
    return typeof value?.username === 'string' ? { username: value.username, atlas: value.atlas === true,
        accountId: value.accountId, avatar: value.avatar, release: value.release } : null;
}
function replacePending(nextValue) {
    const previous = pending;
    pending = undefined;
    if (!previous) return;
    clearTimeout(previous.timer);
    previous.controller.abort();
    // Do not wait for a transport that may ignore abort. Every old caller follows
    // the current request (or an authoritative value supplied by account storage).
    previous.resolve(Promise.resolve().then(nextValue));
}
function primeWorkspaceAccess(value) {
    generation += 1;
    cached = normalizeAccess(value);
    expires = Date.now() + 30000;
    const primed = cached;
    const primedGeneration = generation;
    replacePending(() => generation === primedGeneration ? primed : getWorkspaceAccess());
    return cached;
}
function clearWorkspaceAccess() {
    generation += 1;
    cached = undefined;
    expires = 0;
    replacePending(getWorkspaceAccess);
}
function getWorkspaceAccess() {
    if (cached && Date.now() < expires) return Promise.resolve(cached);
    if (pending) return pending.promise;
    const request = { generation, controller: new AbortController(), timer: undefined };
    request.promise = new Promise((resolve) => { request.resolve = resolve; });
    pending = request;
    const isCurrent = () => pending === request && generation === request.generation;
    const settle = (value) => {
        if (!isCurrent()) return;
        cached = normalizeAccess(value);
        expires = Date.now() + 30000;
        pending = undefined;
        clearTimeout(request.timer);
        request.resolve(cached);
    };
    Promise.resolve().then(async () => {
        // Several hook listeners can invalidate within one focus/visibility event.
        // Superseded requests never start a fetch; their callers join the last one.
        if (!isCurrent()) return;
        request.timer = setTimeout(() => {
            settle(null);
            request.controller.abort();
        }, 5000);
        try {
            const response = await fetch('/workspace-access.json', {
                credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' },
                signal: request.controller.signal,
            });
            settle(response.ok ? await response.json() : null);
        } catch { settle(null); }
        finally {
            // An obsolete transport must never clear a replacement request.
            clearTimeout(request.timer);
        }
    });
    return request.promise;
}
module.exports = { getWorkspaceAccess, primeWorkspaceAccess, peekWorkspaceAccess: () => cached,
    clearWorkspaceAccess };
