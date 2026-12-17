const React = require('react');
const { INTERFACE_LANGUAGE } = require('stremio/common/interfaceLanguage');
const { useTranslation } = require('react-i18next');
const { sourceLanguage } = require('stremio/translations/sourceLanguage');
const { parseSnapshot, countdown } = require('./policy');
const styles = require('./styles.less');

function DeploymentWarning() {
    const { i18n } = useTranslation();
    const { t } = useTranslation('streamioSources', { lng: sourceLanguage(i18n.language) });
    const [snapshot, setSnapshot] = React.useState(null);
    const [elapsed, setElapsed] = React.useState(0);
    const [unavailable, setUnavailable] = React.useState(false);
    const [dismissed, setDismissed] = React.useState('');
    React.useEffect(() => {
        let stopped = false;
        let busy = false;
        let active;
        const poll = async () => {
            if (busy || stopped) return;
            busy = true;
            active = new AbortController();
            const timeout = setTimeout(() => active.abort(), 8000);
            try {
                const response = await fetch('/deployment-status.json', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal: active.signal });
                if (response.status === 401 || response.status === 403) {
                    if (!stopped) setSnapshot(null);
                    return;
                }
                if (!response.ok) throw new Error('Unavailable');
                const value = await response.json();
                const deployment = parseSnapshot(value);
                if (!stopped) {
                    setSnapshot(deployment ? { deployment, serverTime: value.serverTime, receivedAt: performance.now() } : null);
                    setElapsed(0);
                    setUnavailable(false);
                }
            } catch (_) { if (!stopped) setUnavailable(true); }
            finally { clearTimeout(timeout); busy = false; }
        };
        const visible = () => { if (!document.hidden) poll(); };
        poll();
        const timer = setInterval(visible, 15000);
        document.addEventListener('visibilitychange', visible);
        window.addEventListener('online', visible);
        return () => { stopped = true; clearInterval(timer); active?.abort(); document.removeEventListener('visibilitychange', visible); window.removeEventListener('online', visible); };
    }, []);
    React.useEffect(() => {
        if (!snapshot) return;
        const timer = setInterval(() => setElapsed(Math.max(0, performance.now() - snapshot.receivedAt)), 1000);
        return () => clearInterval(timer);
    }, [snapshot]);
    if (!snapshot) return null;
    const { deployment: d, serverTime } = snapshot;
    const now = serverTime + elapsed;
    const stale = unavailable || elapsed > 45000 || now >= d.expiresAt;
    const terminal = d.status === 'completed' || d.status === 'cancelled';
    const key = d.id + ':' + d.revision;
    if (terminal && (dismissed === key || now >= d.expiresAt)) return null;
    const title = stale ? t('deployment.unavailableTitle') :
        d.status === 'scheduled' ? (now >= d.scheduledAt ? t('deployment.waitingTitle') : t('deployment.scheduledTitle')) :
            d.status === 'maintenance' ? t('deployment.maintenanceTitle') :
                d.status === 'completed' ? t('deployment.completedTitle') : t('deployment.cancelledTitle');
    return <aside className={styles.banner} aria-label={t('deployment.label')}>
        <div role="status" aria-live="polite"><strong>{title}</strong></div>
        {(!terminal || stale) && <p>{stale ? t('deployment.unavailableDetail') : d.message}</p>}
        {!stale && d.status === 'scheduled' && now < d.scheduledAt && <p>{t('deployment.startsIn')} <span aria-live="off">{countdown(d.scheduledAt, now)}</span> · {new Date(d.scheduledAt).toLocaleString(INTERFACE_LANGUAGE)} · {d.targetVersion}</p>}
        {!stale && d.status === 'maintenance' && <p>{t('deployment.maintenanceDetail')}</p>}
        {terminal && <button type="button" onClick={() => setDismissed(key)}>{t('deployment.dismiss')}</button>}
    </aside>;
}
module.exports = DeploymentWarning;
