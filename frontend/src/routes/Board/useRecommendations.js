// Streamio Home additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const { getActiveAccountId } = require('stremio/core/accountStorage');
const { HISTORY_EVENT, readWatchHistory } = require('./watchHistory');
const { rankRecommendations } = require('./recommendationPolicy');
const read = () => {
    try { return readWatchHistory(window.localStorage, getActiveAccountId()); }
    catch (_) { return { owner: null, items: [], signature: 'unavailable' }; }
};
function useRecommendations(items) {
    const [history, setHistory] = React.useState(read);
    React.useEffect(() => {
        let timer;
        const refresh = () => {
            clearTimeout(timer);
            const next = read();
            setHistory((previous) => previous.signature === next.signature ? previous : next);
        };
        const schedule = () => { clearTimeout(timer); timer = setTimeout(refresh, 1000); };
        const storage = (event) => {
            if (event.key === null || event.key === 'streamio-account') refresh();
            else if (['library', 'library_recent'].includes(event.key)) schedule();
        };
        const visibility = () => { if (!document.hidden) refresh(); };
        window.addEventListener(HISTORY_EVENT, schedule);
        window.addEventListener('streamio:account-updated', refresh);
        window.addEventListener('storage', storage);
        window.addEventListener('focus', refresh);
        document.addEventListener('visibilitychange', visibility);
        refresh();
        return () => {
            clearTimeout(timer);
            window.removeEventListener(HISTORY_EVENT, schedule);
            window.removeEventListener('streamio:account-updated', refresh);
            window.removeEventListener('storage', storage);
            window.removeEventListener('focus', refresh);
            document.removeEventListener('visibilitychange', visibility);
        };
    }, []);
    return React.useMemo(() => rankRecommendations(items, history.items), [items, history]);
}
module.exports = useRecommendations;
