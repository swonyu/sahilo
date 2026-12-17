import React from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import useWorkspaceAccess from 'stremio/common/useWorkspaceAccess';
import { useRouteActive } from 'stremio/common/useRouteFocused';
import styles from './NeonRoundPanel.less';
const { createPoller } = require('./neonRoundClient');
const { readRoundState } = require('./roundStatePolicy');
const { clockJump } = require('./announcementPolicy');
const { LOCK, browserSessionStore, planPrompt, canPresent, claimPrompt, dismissSession } = require('./neonSessionPrompt');
const labels = {
    en: { title: 'Neon Chaos', intro: 'A little music discovery?', close: 'Close Neon Chaos', later: 'Not now', winner: 'Winner' },
    ar: { title: 'Neon Chaos', intro: 'هل تود اكتشاف موسيقى جديدة؟', close: 'إغلاق Neon Chaos', later: 'ليس الآن', winner: 'الفائز' }
};
type Candidate = { id: string; name: string; artist: string; url: string; albumCoverUrl: string | null };
// This component contributes no permanent Board row. It fails quiet without a safe session gate.
export default function NeonRoundPanel({ enabled = false }: { enabled?: boolean }) {
    const workspace = useWorkspaceAccess();
    const workspaceAccountId = workspace?.accountId;
    const routeActive = useRouteActive();
    const { i18n } = useTranslation();
    const ar = i18n.language?.startsWith('ar');
    const copy = ar ? labels.ar : labels.en;
    const [round, setRound] = React.useState<any>(null);
    const panel = React.useRef<HTMLElement>(null);
    const previousFocus = React.useRef<HTMLElement | null>(null);
    const close = React.useCallback(() => {
        dismissSession(browserSessionStore());
        const active = document.activeElement;
        if (active instanceof Node && panel.current?.contains(active) && previousFocus.current?.isConnected) {
            previousFocus.current.focus({ preventScroll: true });
        }
        setRound(null);
        window.dispatchEvent(new Event('streamio:neon-session-dismissed'));
    }, []);
    React.useEffect(() => {
        if (!enabled || !workspaceAccountId || !routeActive || !navigator.locks) return;
        let stopped = false, result: any, plan: any, shown = false, claiming = false;
        let freshAfter = -1;
        let previous = { monotonic: performance.now(), wall: Date.now() };
        const store = browserSessionStore();
        const bytes = crypto.getRandomValues(new Uint32Array(2));
        const owner = Array.from(bytes).join('-');
        const visible = () => document.visibilityState === 'visible';
        const safe = () => {
            const active = document.activeElement;
            if (document.fullscreenElement) return false;
            if (active instanceof HTMLElement && (active.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName))) return false;
            if (Array.from(document.querySelectorAll('video, audio')).some((node: any) => !node.paused && !node.ended)) return false;
            return !Array.from(document.querySelectorAll('dialog[open], [aria-modal="true"], [class*="modal-container"], [data-neon-session-popup]'))
                .some((node) => node !== panel.current && !panel.current?.contains(node) && (node as HTMLElement).getClientRects().length > 0);
        };
        const eligible = () => !stopped && visible();
        const tick = () => {
            if (stopped) return;
            const now = { monotonic: performance.now(), wall: Date.now() };
            if (clockJump(now.monotonic - previous.monotonic, now.wall - previous.wall)) { freshAfter = now.monotonic; result = undefined; }
            previous = now;
            const snapshot = readRoundState(result, now.monotonic, freshAfter);
            if (store.read() === 'dismissed' || !visible() || (shown && (!safe() || !snapshot?.round))) { setRound(null); return; }
            if (shown || claiming || !canPresent(plan, { now: now.monotonic, visible: visible(), safe: safe(), hasRound: !!snapshot?.round, session: store.read() })) return;
            claiming = true;
            void navigator.locks.request(LOCK, { ifAvailable: true }, (lock) => {
                const fresh = readRoundState(result, performance.now(), freshAfter);
                if (!lock || stopped || !visible() || !safe() || !fresh?.round || !claimPrompt(store, plan)) return;
                previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
                shown = true;
                setRound(fresh.round);
            }).finally(() => { claiming = false; });
        };
        const poller = createPoller({ enabled: true, eligible, publish: (value: any) => { result = value; tick(); } });
        const refresh = () => { if (!stopped && plan && !shown) void poller.refresh(); };
        void navigator.locks.request(LOCK, { ifAvailable: true }, (lock) => {
            if (lock && !stopped) plan = planPrompt(store, owner, performance.now());
        }).then(refresh).catch(() => { plan = undefined; });
        const poll = window.setInterval(refresh, 30000);
        const clock = window.setInterval(tick, 1000);
        const visibility = () => { if (!visible()) setRound(null); else refresh(); };
        const dismiss = () => { if (store.read() === 'dismissed') setRound(null); };
        window.addEventListener('online', refresh);
        window.addEventListener('focus', refresh);
        window.addEventListener('streamio:neon-session-dismissed', dismiss);
        document.addEventListener('visibilitychange', visibility);
        return () => {
            stopped = true; poller.stop(); clearInterval(poll); clearInterval(clock);
            window.removeEventListener('online', refresh);
            window.removeEventListener('focus', refresh);
            window.removeEventListener('streamio:neon-session-dismissed', dismiss);
            document.removeEventListener('visibilitychange', visibility);
            setRound(null);
        };
    }, [enabled, workspaceAccountId, routeActive]);
    React.useEffect(() => {
        if (!round) return;
        const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
        window.addEventListener('keydown', escape);
        return () => window.removeEventListener('keydown', escape);
    }, [round, close]);
    if (!round || !enabled || !workspace || !routeActive) return null;
    return createPortal(<section ref={panel} data-neon-session-popup role="dialog" aria-modal="false"
        aria-labelledby="neon-session-title" aria-describedby="neon-session-intro" className={styles.panel} dir={ar ? 'rtl' : 'ltr'}>
        <header className={styles.heading}><div><span className={styles.eyebrow}>NEON &amp; CHAOS</span>
            <h2 id="neon-session-title">{copy.title}</h2></div>
        <button className={styles.close} type="button" onClick={close} aria-label={copy.close}>×</button></header>
        <p id="neon-session-intro" className={styles.intro}>{copy.intro}</p>
        <ul className={styles.candidates}>{round.candidates.map((candidate: Candidate) =>
            <li key={candidate.id}>
                {candidate.albumCoverUrl && <img src={candidate.albumCoverUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />}
                <a href={candidate.url} target="_blank" rel="noopener noreferrer" onClick={close}>
                    <strong dir="auto">{candidate.name}</strong><span dir="auto">{candidate.artist}</span></a>
                {candidate.id === round.winnerId && <span className={styles.winner}>{copy.winner}</span>}
            </li>)}</ul>
        <footer className={styles.footer}><button type="button" onClick={close}>{copy.later}</button></footer>
    </section>, document.body);
}
