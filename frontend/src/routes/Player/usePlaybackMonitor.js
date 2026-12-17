const React = require('react');
const { collectPlaybackReport } = require('./playbackTelemetry');

function usePlaybackMonitor(input) {
    const current = React.useRef(input);
    current.current = input;
    React.useEffect(() => {
        if (!input.routeFocused) return;
        const tabId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('');
        let active = true, timer, controller, gatewayRttMs = null;
        const close = () => {
            fetch('/playback/heartbeat', { method: 'POST', credentials: 'same-origin', keepalive: true,
                headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tabId, state: 'closed' }) }).catch(() => undefined);
        };
        const report = async () => {
            if (!active) return;
            let delay = 10000;
            controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 5000);
            try {
                const latest = current.current;
                const body = collectPlaybackReport({ ...latest, tabId, gatewayRttMs,
                    media: latest.video.containerRef.current?.querySelector('video'),
                    navigatorInfo: navigator, screenInfo: screen, visibility: document.visibilityState });
                const started = performance.now();
                const response = await fetch('/playback/heartbeat', { method: 'POST', credentials: 'same-origin',
                    signal: controller.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
                gatewayRttMs = response.ok ? performance.now() - started : null;
                if (!response.ok) delay = 30000;
            } catch { delay = 30000; gatewayRttMs = null; }
            finally { clearTimeout(timeout); }
            if (active) timer = setTimeout(report, delay);
        };
        report();
        window.addEventListener('pagehide', close);
        return () => {
            active = false; clearTimeout(timer); controller?.abort();
            window.removeEventListener('pagehide', close); close();
        };
    }, [input.routeFocused]);
}
module.exports = usePlaybackMonitor;
