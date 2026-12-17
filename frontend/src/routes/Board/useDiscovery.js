const React = require('react');
const { loadDiscovery } = require('./discoveryClient');
let cached = null;
const CACHE_MS = 15 * 60 * 1000;
const useDiscovery = () => {
    const [attempt, setAttempt] = React.useState(0);
    React.useEffect(() => {
        let lastAttemptAt = 0;
        const refreshIfStale = () => {
            if (document.hidden || Date.now() - lastAttemptAt < CACHE_MS) return;
            if (!cached || Date.now() - cached.fetchedAt >= CACHE_MS) {
                lastAttemptAt = Date.now();
                setAttempt((value) => value + 1);
            }
        };
        const timer = setInterval(refreshIfStale, 60000);
        window.addEventListener('focus', refreshIfStale);
        document.addEventListener('visibilitychange', refreshIfStale);
        return () => {
            clearInterval(timer);
            window.removeEventListener('focus', refreshIfStale);
            document.removeEventListener('visibilitychange', refreshIfStale);
        };
    }, []);
    const [state, setState] = React.useState(() => cached && Date.now() - cached.fetchedAt < CACHE_MS
        ? cached : { items: [], loading: true, failures: 0 });
    React.useEffect(() => {
        if (!attempt && cached && Date.now() - cached.fetchedAt < CACHE_MS) { setState(cached); return undefined; }
        const controller = new AbortController();
        const retained = attempt && cached && Date.now() - cached.fetchedAt < CACHE_MS ? cached : null;
        const previousItems = cached?.items || [];
        setState({ items: previousItems, loading: true, failures: 0 });
        loadDiscovery({ signal: controller.signal, existingItems: retained?.items || [], onProgress: (progress) => {
            const freshKeys = new Set(progress.items.map((item) => `${item.type}:${item.id}`));
            setState({ ...progress, items: [...progress.items, ...previousItems.filter((item) => !freshKeys.has(`${item.type}:${item.id}`))] });
        } }).then((loaded) => {
            // Retrying missing titles never extends the lifetime of older ratings.
            const result = retained ? { ...loaded, fetchedAt: retained.fetchedAt } : loaded;
            if (controller.signal.aborted) return;
            if (result.items.length) cached = result;
            setState(result.items.length ? result : { ...result, items: previousItems });
        });
        return () => controller.abort();
    }, [attempt]);
    const retry = React.useCallback(() => setAttempt((value) => value + 1), []);
    return { ...state, retry };
};
module.exports = useDiscovery;
