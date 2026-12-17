// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const { getActiveAccountId } = require('stremio/core/accountStorage');
const { readLibrary, keyFor, loadLibraryMetadata } = require('./libraryTools');
const snapshot = () => {
    try { return { owner: getActiveAccountId(), items: readLibrary(window.localStorage, getActiveAccountId()) }; }
    catch (_) { return { owner: null, items: [] }; }
};
function usePersonalLibrary() {
    const [library, setLibrary] = React.useState(snapshot);
    const [loaded, setLoaded] = React.useState({ owner: library.owner, metadata: {}, failures: 0, busy: false });
    const requestRef = React.useRef(null);
    React.useEffect(() => {
        const refresh = () => setLibrary(snapshot());
        const events = ['storage', 'streamio:account-updated', 'streamio:library-updated', 'focus'];
        events.forEach((event) => window.addEventListener(event, refresh));
        return () => { events.forEach((event) => window.removeEventListener(event, refresh)); requestRef.current?.abort(); };
    }, []);
    React.useEffect(() => {
        requestRef.current?.abort();
        setLoaded({ owner: library.owner, metadata: {}, failures: 0, busy: false });
    }, [library.owner]);
    const metadata = loaded.owner === library.owner ? loaded.metadata : {};
    const missing = library.items.filter((item) => /^tt\d{1,12}$/.test(item._id) && !metadata[keyFor(item)]);
    const loadMore = async () => {
        requestRef.current?.abort();
        const controller = new AbortController();
        requestRef.current = controller;
        const owner = library.owner;
        setLoaded({ owner, metadata, failures: 0, busy: true });
        const result = await loadLibraryMetadata(missing, { signal: controller.signal });
        if (!controller.signal.aborted && getActiveAccountId() === owner) {
            setLoaded({ owner, metadata: { ...metadata, ...result.metadata }, failures: result.failures, busy: false });
        }
    };
    return { ...library, metadata, missing: missing.length, loadMore, busy: loaded.owner === library.owner && loaded.busy,
        failures: loaded.owner === library.owner ? loaded.failures : 0 };
}
module.exports = usePersonalLibrary;
