// Streamio Services additions, 2026. GPL-2.0; see frontend/LICENSE.md.

const React = require('react');
const { default: useCore } = require('stremio/core/useCore');
const { getActiveAccountId } = require('stremio/core/accountStorage');
const { useRouteActive } = require('stremio/common/useRouteFocused');
const { getServicesView } = require('./movieCollections');
const { LIBRARY_KEYS, profileId, getLibraryOwner, createLibraryReader, createCollectionSaver } = require('./collectionLibrary');

const readStorage = { getItem: (key) => window.localStorage.getItem(key) };
const readOwner = (uid) => getLibraryOwner(readStorage, getActiveAccountId(), uid);

const collectionIsCurrent = (id) => {
    const hash = window.location.hash;
    if (!/^#\/?services\/?\?/i.test(hash)) return false;
    return getServicesView(new URLSearchParams(hash.slice(hash.indexOf('?') + 1).split('#', 1)[0])).collection?.id === id;
};

const sameIds = (a, b) => a === b || (a && b && a.size === b.size && [...a].every((id) => b.has(id)));

const useCollectionLibrary = (collection, profile) => {
    const core = useCore();
    const routeActive = useRouteActive();
    const uid = profileId(profile);
    const controller = React.useRef(null);
    const [library, setLibrary] = React.useState({ owner: null, saved: null });
    const [progress, setProgress] = React.useState(null);

    React.useLayoutEffect(() => {
        if (!routeActive) return;
        let mounted = true;
        const owner = () => readOwner(uid);
        const read = createLibraryReader(readStorage, collection.films.map(({ id }) => id));
        const snapshot = () => owner() ? read(uid) : null;
        const refresh = () => {
            const next = { owner: owner(), saved: snapshot() };
            setLibrary((previous) => previous.owner === next.owner && sameIds(previous.saved, next.saved) ? previous : next);
        };
        const saver = createCollectionSaver({
            core, isActive: () => mounted && collectionIsCurrent(collection.id),
            readOwner: owner, readLibrary: snapshot,
            onProgress: (next) => { setProgress({ ...next, owner: owner() }); refresh(); },
        });
        controller.current = saver;
        setProgress(null);
        const onAccountChange = () => { saver.cancel(true); setProgress(null); refresh(); };
        const onStorage = ({ key }) => {
            if (key === null || key === 'streamio-account') onAccountChange();
            else if (LIBRARY_KEYS.includes(key)) refresh();
        };
        const onHashChange = () => { if (!collectionIsCurrent(collection.id)) saver.cancel(true); };
        const onPageHide = () => saver.cancel(true);
        const onLogout = (event) => {
            if (event.target.closest?.('a[href="/logout"]')) onPageHide();
        };
        window.addEventListener('streamio:library-updated', refresh);
        window.addEventListener('streamio:account-updated', onAccountChange);
        window.addEventListener('storage', onStorage);
        window.addEventListener('focus', refresh);
        window.addEventListener('hashchange', onHashChange);
        window.addEventListener('pagehide', onPageHide);
        document.addEventListener('click', onLogout, true);
        refresh();
        return () => {
            mounted = false;
            saver.cancel(true);
            controller.current = null;
            window.removeEventListener('streamio:library-updated', refresh);
            window.removeEventListener('streamio:account-updated', onAccountChange);
            window.removeEventListener('storage', onStorage);
            window.removeEventListener('focus', refresh);
            window.removeEventListener('hashchange', onHashChange);
            window.removeEventListener('pagehide', onPageHide);
            document.removeEventListener('click', onLogout, true);
        };
    }, [collection, core, routeActive, uid]);

    const activeOwner = readOwner(uid);
    return {
        saved: activeOwner && activeOwner === library.owner ? library.saved : null,
        progress: activeOwner && activeOwner === progress?.owner ? progress : null,
        save: (ids) => { void controller.current?.run(ids); },
        cancel: () => controller.current?.cancel(),
    };
};

module.exports = useCollectionLibrary;
