// Streamio TV playback additions, 2026. GPL-2.0; see frontend/LICENSE.md.

const React = require('react');
const PropTypes = require('prop-types');
const classNames = require('classnames');
const useTvPlayback = require('./useTvPlayback');
const styles = require('./TvPlaybackMenu.less');

// English interface copy is kept separate from media language and captions.
const copy = Object.freeze({
    heading: 'Play on TV',
    network: 'Keep this device and your TV on the same Wi-Fi or wired network.',
    unsupported: 'This source cannot be sent to a TV. Choose another source to try again.',
    refresh: 'Refresh devices',
    chooseCast: 'Choose Google Cast device',
    stopCast: 'Stop Google Cast',
    help: 'TV not showing or playback not working?',
    tips: [
        'Turn on your TV and enable Google Cast or AirPlay in its settings.',
        'Use the same network. Guest Wi-Fi, device isolation or a VPN can prevent discovery.',
        'If your browser asks, allow access to devices on your local network.',
        'Arabic and other captions shown on this screen may not transfer to the TV. Check subtitles on the TV before continuing.',
        'For screen mirroring, use your device’s system controls. This website cannot pair every TV.',
    ],
});

const TvPlaybackMenu = React.forwardRef(({ className, containerRef, shell, devices, loading, shellSupported,
    connecting, connected, stopping, nativeError, onDeviceSelected, onRefresh, onStop, onClose }, ref) => {
    const tv = useTvPlayback(containerRef, !shell);
    const heading = React.useRef(null);
    React.useEffect(() => {
        const previous = document.activeElement;
        const panel = heading.current?.closest('[role="dialog"]');
        heading.current?.focus();
        return () => {
            if (previous?.isConnected && (panel?.contains(document.activeElement) || document.activeElement === document.body)) previous.focus?.();
        };
    }, []);
    React.useEffect(() => {
        // A browser device picker may return focus to the page rather than to
        // this panel. Consume Escape before the player's global Back shortcut.
        const closeOnEscape = (event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation(); onClose();
        };
        window.addEventListener('keydown', closeOnEscape, true);
        return () => window.removeEventListener('keydown', closeOnEscape, true);
    }, [onClose]);
    const busy = connecting || stopping || tv.pending;
    return <section id="streamio-tv-controls" ref={ref} className={classNames(className, styles['tv-menu'])} role="dialog" aria-label="Play on TV"
        onMouseDown={(event) => { event.nativeEvent.castDevicesMenuClosePrevented = true; }}
        onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Escape') { event.preventDefault(); onClose(); }
        }}>
        <header><h2 ref={heading} tabIndex={-1}>{copy.heading}</h2><button type="button" onClick={onClose} aria-label="Close TV controls">×</button></header>
        <p className={styles['hint']}>{copy.network}</p>
        <div role="status" aria-live="polite" className={styles['status']}>
            {stopping ? 'Stopping TV playback…' : connecting ? 'Connecting to TV…' : tv.pending ? 'Choose a device in the system picker.' :
                connected ? 'Playing on TV' : tv.castConnected ? `Connected to ${tv.deviceName}` :
                    tv.nativeConnected ? 'Connected through AirPlay or remote playback' : ''}
        </div>
        {(nativeError || tv.error) && <p role="alert" className={styles['error']}>{nativeError || tv.error}</p>}
        {shell ? <div className={styles['actions']}>
            {devices.map(({ id, name }) => <button type="button" key={id} disabled={busy || connected || !shellSupported}
                onClick={() => onDeviceSelected(id)}><span aria-hidden="true">▣</span><span dir="auto">{name}</span></button>)}
            {!devices.length && <p>{loading ? 'Looking for TVs…' : 'No TVs found yet.'}</p>}
            {!shellSupported && <p>{copy.unsupported}</p>}
            <button type="button" disabled={loading || busy} onClick={onRefresh}>{copy.refresh}</button>
            {(connecting || connected) && <button type="button" onClick={onStop}>{connecting ? 'Cancel connection' : 'Stop TV playback'}</button>}
        </div> : <div className={styles['actions']}>
            {tv.castAvailable && <button type="button" disabled={busy} onClick={() => tv.choose('cast')}>{copy.chooseCast}</button>}
            {(tv.airplay || (tv.remote && !tv.castAvailable)) && <button type="button" disabled={busy} onClick={() => tv.choose('native')}>
                {tv.airplay ? 'Choose AirPlay device' : 'Choose remote playback device'}</button>}
            {tv.castConnected && <button type="button" onClick={tv.disconnectCast}>{copy.stopCast}</button>}
            {!tv.castAvailable && !tv.airplay && !tv.remote && <p>{tv.castStarting ? 'Preparing Google Cast…' :
                'TV casting is not available in this browser. Try Chrome for Google Cast, or Safari for AirPlay.'}</p>}
        </div>}
        <details><summary>{copy.help}</summary>
            <ul>{copy.tips.map((tip) => <li key={tip}>{tip}</li>)}
                <li>{tv.sourceNotice || 'The TV must support the selected video, audio and subtitle formats.'}</li></ul>
        </details>
    </section>;
});

TvPlaybackMenu.propTypes = {
    className: PropTypes.string, containerRef: PropTypes.object.isRequired, shell: PropTypes.bool,
    devices: PropTypes.array.isRequired, loading: PropTypes.bool, shellSupported: PropTypes.bool,
    connecting: PropTypes.bool, connected: PropTypes.bool, stopping: PropTypes.bool, nativeError: PropTypes.string,
    onDeviceSelected: PropTypes.func.isRequired, onRefresh: PropTypes.func.isRequired,
    onStop: PropTypes.func, onClose: PropTypes.func.isRequired,
};

module.exports = TvPlaybackMenu;
