// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const PropTypes = require('prop-types');
const { useLocation } = require('react-router');
const { default: useWorkspaceAccess } = require('stremio/common/useWorkspaceAccess');
const { startCelebration, readEntryMarker } = require('./celebrationClient');
const { animateHearts } = require('./hearts');
const styles = require('./styles.less');

const LoginCelebration = ({ blocked = false, isCasting = () => false }) => {
    const workspace = useWorkspaceAccess(), location = useLocation();
    const accountId = workspace?.accountId;
    const entryId = readEntryMarker(location.search);
    const [event, setEvent] = React.useState(null);
    const canvas = React.useRef(null), cancel = React.useRef(() => undefined);
    const state = React.useRef(null); state.current = { blocked, isCasting, path: location.pathname };
    const previousPath = React.useRef(location.pathname);
    React.useEffect(() => {
        if (!accountId || !entryId) return;
        const currentAccount = () => { try { return localStorage.getItem('streamio-account'); } catch { return null; } };
        const canDisplay = () => !state.current.blocked && !state.current.isCasting() &&
            !state.current.path.startsWith('/player') && document.visibilityState === 'visible' && !document.fullscreenElement &&
            !Array.from(document.querySelectorAll('video, audio')).some((media) => !media.paused && !media.ended) &&
            !Array.from(document.querySelectorAll('dialog[open], [aria-modal="true"], [role="dialog"], [class*="modal-container"], [data-neon-session-popup]'))
                .some((node) => node.getClientRects().length > 0);
        const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
        const session = startCelebration({ accountId, entryId, currentAccount, canDisplay,
            navigationType: performance.getEntriesByType('navigation')[0]?.type,
            reducedMotion: motion?.matches !== false, locks: navigator.locks, publish: setEvent });
        cancel.current = session.stop;
        const check = () => { if (currentAccount() !== accountId || !canDisplay()) session.stop(); };
        const key = (event) => { if (event.key === 'Escape') session.stop(); };
        const leaving = (event) => { if (event.target.closest?.('a[href="/logout"], form[action="/logout"]')) session.stop(); };
        const interval = setInterval(check, 200);
        const windowEvents = ['pagehide', 'resize', 'streamio:login-celebration-updated'];
        windowEvents.forEach((name) => window.addEventListener(name, session.stop));
        window.addEventListener('storage', check); window.addEventListener('streamio:account-updated', check);
        document.addEventListener('visibilitychange', check); document.addEventListener('fullscreenchange', check);
        document.addEventListener('play', check, true); document.addEventListener('keydown', key);
        document.addEventListener('click', leaving, true); document.addEventListener('submit', leaving, true);
        motion?.addEventListener?.('change', session.stop);
        const cleanup = () => {
            clearInterval(interval); windowEvents.forEach((name) => window.removeEventListener(name, session.stop));
            window.removeEventListener('storage', check); window.removeEventListener('streamio:account-updated', check);
            document.removeEventListener('visibilitychange', check); document.removeEventListener('fullscreenchange', check);
            document.removeEventListener('play', check, true); document.removeEventListener('keydown', key);
            document.removeEventListener('click', leaving, true); document.removeEventListener('submit', leaving, true);
            motion?.removeEventListener?.('change', session.stop);
        };
        void session.finished.finally(cleanup);
        return () => { cleanup(); session.stop(); };
    }, [accountId, entryId]);
    React.useEffect(() => {
        if (previousPath.current !== location.pathname || blocked) cancel.current();
        previousPath.current = location.pathname;
    }, [location.pathname, blocked]);
    React.useEffect(() => {
        if (event && !event.reducedMotion && canvas.current) return animateHearts(canvas.current);
    }, [event]);
    if (!event) return null;
    return <div className={styles['celebration']} data-login-celebration={true}>
        {event.reducedMotion ? <span className={styles['static-hearts']} aria-hidden={true}>♥ ♥ ♥</span>
            : <canvas ref={canvas} aria-hidden={true} />}
        <div className={styles['welcome']}>
            <p role={'status'}>Welcome back <span aria-hidden={true}>♥</span></p>
            <button type={'button'} onClick={() => cancel.current()}>Skip celebration</button>
        </div>
    </div>;
};
LoginCelebration.propTypes = { blocked: PropTypes.bool, isCasting: PropTypes.func };
module.exports = LoginCelebration;
