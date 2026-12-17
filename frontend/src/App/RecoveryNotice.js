const React = require('react');
const { useTranslation } = require('react-i18next');
const { workspaceUiCopy } = require('stremio/common/workspaceUiCopy');
const PropTypes = require('prop-types');
const { claimNotice, noticeCopy } = require('./recoveryNoticePolicy');
const styles = require('./RecoveryNotice.less');

function RecoveryNotice({ accountId, inPlayer }) {
    const { i18n } = useTranslation();
    const copy = workspaceUiCopy(i18n.language);
    const [notice, setNotice] = React.useState(null);
    const panelRef = React.useRef(null);
    const visible = React.useRef({ accountId, inPlayer });
    visible.current = { accountId, inPlayer };
    const shown = !inPlayer && Boolean(accountId) && notice?.accountId === accountId;
    React.useLayoutEffect(() => {
        const panel = panelRef.current;
        const app = document.getElementById('app');
        if (!shown || !panel || !app) return undefined;
        const property = '--recovery-notice-height';
        const previous = app.style.getPropertyValue(property);
        const priority = app.style.getPropertyPriority(property);
        let active = true;
        const measure = () => { if (active) app.style.setProperty(property, `${panel.offsetHeight}px`); };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(panel);
        return () => {
            active = false; observer.disconnect();
            if (previous) app.style.setProperty(property, previous, priority);
            else app.style.removeProperty(property);
        };
    }, [shown]);
    React.useEffect(() => {
        setNotice(null);
        if (!accountId || inPlayer) return undefined;
        let active = true;
        let pageHidden = false;
        let controller;
        let timer;
        let currentKey;
        const available = () => active && !pageHidden && !document.hidden &&
            visible.current.accountId === accountId && !visible.current.inPlayer;
        const check = async () => {
            if (!available()) return;
            if (controller) controller.abort();
            clearTimeout(timer);
            controller = new AbortController();
            const pending = controller;
            const current = () => available() && controller === pending && !pending.signal.aborted;
            timer = setTimeout(() => pending.abort(), 8000);
            try {
                const response = await fetch('/account/profile.json', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal: pending.signal });
                if (!response.ok) { if (current()) setNotice(null); return; }
                const profile = await response.json();
                if (!current()) return;
                if (profile.accountId !== accountId) { setNotice(null); return; }
                const recovery = profile.recovery;
                const key = recovery?.noticeKey;
                if (key === currentKey) {
                    setNotice((previous) => previous && noticeCopy(recovery) ? { accountId, username: profile.username, recovery } : null);
                    return;
                }
                currentKey = key;
                let storage;
                try { storage = window.sessionStorage; } catch { /* memory fallback */ }
                setNotice(claimNotice(recovery, storage) ? { accountId, username: profile.username, recovery } : null);
            } catch { if (current()) setNotice(null); }
            finally { if (controller === pending) clearTimeout(timer); }
        };
        const hide = () => { pageHidden = true; controller?.abort(); clearTimeout(timer); setNotice(null); };
        const show = () => { pageHidden = false; check(); };
        check();
        window.addEventListener('focus', check);
        window.addEventListener('pagehide', hide);
        window.addEventListener('pageshow', show);
        document.addEventListener('visibilitychange', check);
        return () => {
            active = false; controller?.abort(); clearTimeout(timer);
            window.removeEventListener('focus', check);
            window.removeEventListener('pagehide', hide);
            window.removeEventListener('pageshow', show);
            document.removeEventListener('visibilitychange', check);
        };
    }, [accountId, inPlayer]);
    if (!shown) return null;
    return <section ref={panelRef} dir={copy.direction} className={styles['notice']} role={'status'} aria-labelledby={'recovery-notice-title'}>
        <div><h2 id={'recovery-notice-title'}>{copy.recoveryTitle(notice.username)}</h2><p>{noticeCopy(notice.recovery, i18n.language)}</p>
            <a href={'/account/recovery'}>{copy.recoveryOpen}</a></div>
        <button type={'button'} aria-label={copy.recoveryDismiss} onClick={() => setNotice(null)}>{copy.dismiss}</button>
    </section>;
}

RecoveryNotice.propTypes = {
    accountId: PropTypes.string.isRequired,
    inPlayer: PropTypes.bool.isRequired,
};

module.exports = RecoveryNotice;
