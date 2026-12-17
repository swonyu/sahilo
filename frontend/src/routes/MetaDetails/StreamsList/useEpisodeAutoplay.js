// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const { useRouteActive } = require('stremio/common/useRouteFocused');
const { createEpisodeAutoplay, getBrowserPlaybackCapabilities } = require('stremio/common/episodeAutoplay');

const useEpisodeAutoplay = ({ enabled, requestKey, accountKey, streams, filters, loading, initialized, onSelect }) => {
    const [status, setStatus] = React.useState('idle');
    const active = useRouteActive();
    const controller = React.useRef(null);
    const requests = React.useRef(new Map());
    const currentRequest = React.useRef(null);
    currentRequest.current = { requestKey, accountKey, enabled, active, onSelect };
    const capabilities = React.useMemo(() => getBrowserPlaybackCapabilities(
        typeof document !== 'undefined' ? document.createElement('video') : null), []);
    React.useEffect(() => {
        let record = requests.current.get(requestKey);
        if (!active) {
            if (record) record.consumed = true;
            setStatus('idle'); return;
        }
        if (record && record.accountKey !== accountKey) record.consumed = true;
        if (!enabled || record?.consumed) { setStatus('idle'); return; }
        if (!record) {
            record = { accountKey, consumed: false };
            requests.current.set(requestKey, record);
            if (requests.current.size > 20) requests.current.delete(requests.current.keys().next().value);
        }
        const owner = createEpisodeAutoplay({ onSelect: (stream) => {
            record.consumed = true;
            const current = currentRequest.current;
            if (current.enabled && current.active && current.requestKey === requestKey && current.accountKey === accountKey) current.onSelect(stream);
        }, onStatus: (value) => {
            if (value === 'manual') record.consumed = true;
            setStatus(value);
        } });
        controller.current = owner;
        return () => { owner.dispose(); if (controller.current === owner) controller.current = null; };
    }, [enabled, requestKey, accountKey, active]);
    React.useEffect(() => {
        controller.current?.update({ streams, filters, capabilities, loading, initialized });
    }, [streams, filters, capabilities, loading, initialized, enabled, requestKey, accountKey, active]);
    const cancel = React.useCallback(() => {
        const current = currentRequest.current;
        if (current.enabled) {
            const record = requests.current.get(current.requestKey);
            if (record) record.consumed = true;
        }
        controller.current?.cancel();
    }, []);
    return { status, cancel };
};
module.exports = useEpisodeAutoplay;
