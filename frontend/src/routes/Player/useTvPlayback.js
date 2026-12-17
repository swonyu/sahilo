// Streamio TV playback additions, 2026. GPL-2.0; see frontend/LICENSE.md.

const React = require('react');
const { useServices } = require('stremio/services');
const { getNativeTvCapabilities, requestNativeTvPlayback, getTvPlaybackError, getTvSourceNotice } = require('./tvPlaybackPolicy');

const useTvPlayback = (containerRef, enabled) => {
    const { chromecast } = useServices();
    const [state, setState] = React.useState({ castAvailable: false, castStarting: false, castConnected: false,
        deviceName: '', airplay: false, remote: false, nativeConnected: false, sourceNotice: '' });
    const [pending, setPending] = React.useState(false);
    const [error, setError] = React.useState('');
    const request = React.useRef(0);
    const busy = React.useRef(false);
    const mounted = React.useRef(false);

    React.useEffect(() => {
        mounted.current = true;
        const attempts = request;
        return () => { mounted.current = false; attempts.current++; busy.current = false; };
    }, []);

    React.useEffect(() => {
        if (!enabled) return;
        let video = null;
        let transport = null;
        const nativeEvents = ['webkitcurrentplaybacktargetiswirelesschanged', 'webkitplaybacktargetavailabilitychanged', 'loadedmetadata', 'emptied'];
        const remoteEvents = ['connecting', 'connect', 'disconnect'];
        const castEvents = ['caststatechanged', 'sessionstatechanged'];
        const update = () => {
            const capabilities = getNativeTvCapabilities(video);
            let castConnected = false, deviceName = '';
            try {
                castConnected = Boolean(chromecast.active && transport?.getCastState() === 'CONNECTED');
                deviceName = castConnected ? String(transport.getCastDevice()?.friendlyName || 'TV').slice(0, 100) : '';
            } catch { /* SDK can disappear while a session is closing; show the unconnected state. */ }
            setState({ castAvailable: Boolean(chromecast.active && transport), castStarting: Boolean(chromecast.starting),
                castConnected, deviceName, airplay: capabilities.airplay, remote: capabilities.remote,
                nativeConnected: capabilities.connected, sourceNotice: getTvSourceNotice(video) });
        };
        const detachVideo = () => {
            nativeEvents.forEach((name) => video?.removeEventListener(name, update));
            remoteEvents.forEach((name) => video?.remote?.removeEventListener(name, update));
        };
        const bindVideo = () => {
            const next = containerRef.current?.querySelector('video') || null;
            if (next !== video) {
                detachVideo(); video = next;
                nativeEvents.forEach((name) => video?.addEventListener(name, update));
                remoteEvents.forEach((name) => video?.remote?.addEventListener(name, update));
            }
            update();
        };
        const bindCast = () => {
            castEvents.forEach((name) => transport?.off(name, update));
            transport = chromecast.active ? chromecast.transport : null;
            castEvents.forEach((name) => transport?.on(name, update));
            update();
        };
        chromecast.on('stateChanged', bindCast);
        bindCast(); bindVideo();
        const observer = typeof MutationObserver === 'function' ? new MutationObserver(bindVideo) : null;
        if (containerRef.current) observer?.observe(containerRef.current, { childList: true, subtree: true });
        return () => {
            observer?.disconnect(); detachVideo();
            chromecast.off('stateChanged', bindCast);
            castEvents.forEach((name) => transport?.off(name, update));
        };
    }, [chromecast, containerRef, enabled]);

    const choose = React.useCallback((kind) => {
        if (busy.current) return;
        const token = ++request.current;
        busy.current = true; setPending(true); setError('');
        let result;
        try {
            // Deliberately call before awaiting: browsers require transient user activation.
            if (kind === 'cast' && chromecast.active && chromecast.transport) result = chromecast.transport.requestSession();
            else if (kind === 'native') result = requestNativeTvPlayback(containerRef.current?.querySelector('video'));
            else throw Object.assign(new Error('TV picker unavailable'), { name: 'NotSupportedError' });
        } catch (failure) { result = Promise.reject(failure); }
        return Promise.resolve(result).catch((failure) => {
            if (mounted.current && token === request.current) setError(getTvPlaybackError(failure));
        }).finally(() => {
            if (mounted.current && token === request.current) { busy.current = false; setPending(false); }
        });
    }, [chromecast, containerRef]);

    const disconnectCast = React.useCallback(() => {
        setError('');
        try { if (chromecast.active) chromecast.transport?.endCurrentSession(true); }
        catch (failure) { setError(getTvPlaybackError(failure)); }
    }, [chromecast]);

    return { ...state, pending, error, choose, disconnectCast };
};

module.exports = useTvPlayback;
