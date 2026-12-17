// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
function openShelf(identity) {
    if (!/^[a-f0-9]{64}$/i.test(identity)) throw new Error('Sign in to open your local shelf.');
    return new Promise((resolve, reject) => {
        const req = indexedDB.open('sahilo-reading-torrents-' + identity, 1);
        req.onupgradeneeded = () => {
            req.result.createObjectStore('files', { keyPath: 'id' });
            req.result.createObjectStore('content');
        };
        req.onerror = () => reject(req.error);
        req.onsuccess = () => resolve(req.result);
    });
}
async function transact(identity, mode, run, signal) {
    const db = await openShelf(identity);
    try {
        signal?.throwIfAborted();
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(['files', 'content'], mode);
            const abort = () => tx.abort();
            signal?.addEventListener('abort', abort, { once: true });
            let request;
            tx.oncomplete = () => { signal?.removeEventListener('abort', abort); resolve(request?.result); };
            tx.onabort = () => { signal?.removeEventListener('abort', abort); reject(tx.error || new Error('Save cancelled.')); };
            request = run(tx.objectStore('files'), tx.objectStore('content'));
        });
    } finally { db.close(); }
}
const list = (identity) => transact(identity, 'readonly', (files) => files.getAll());
const get = (identity, id) => transact(identity, 'readonly', (files) => files.get(id));
async function checkAccount(identity, signal, fetchImpl = fetch) {
    if (!/^[a-f0-9]{64}$/.test(identity)) throw new Error('Sign in to use reading downloads.');
    signal?.throwIfAborted();
    const res = await fetchImpl('/workspace-access.json', { headers: { Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal });
    if (!res.ok || (await res.json()).accountId !== identity) throw new Error('Your account changed. Close downloads and reopen the page.');
    signal?.throwIfAborted();
}
const load = (identity, id) => transact(identity, 'readonly', (_, content) => content.get(id));
const save = (identity, file, blob, signal) => transact(identity, 'readwrite', (files, content) => {
    content.put(blob, file.id); return files.put(file);
}, signal);
const remove = (identity, id) => transact(identity, 'readwrite', (files, content) => {
    content.delete(id); return files.delete(id);
});
module.exports = { list, get, load, save, remove, checkAccount };
