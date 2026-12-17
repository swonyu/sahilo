import React from 'react';
import { createPortal } from 'react-dom';
import styles from './NeonWinnerAnnouncement.less';
const { storageKey, claim, readSnapshot, transition, clockJump } = require('./announcementPolicy');
const { LOCK: SESSION_LOCK, browserSessionStore, claimAnnouncement, dismissSession, isComplete } = require('./neonSessionPrompt');

type Copy = {
    title: string; close: string; listen: string; listeners: string; simulated: string;
};
type Props = {
    enabled?: boolean;
    safeToPresent?: boolean;
    // Snapshot must come from the reviewed public endpoint, with no-store fetch.
    snapshot?: unknown;
    // performance.now() recorded when that response was received.
    receivedAt?: number;
    // performance.now() immediately before the no-store request began.
    requestStartedAt?: number;
    copy: Copy;
};

// Deliberately disabled by default. Mount once, outside the route subtree.
export default function NeonWinnerAnnouncement({
    enabled = false, safeToPresent = false, snapshot, receivedAt, requestStartedAt, copy
}: Props) {
    const dialog = React.useRef<HTMLDialogElement>(null);
    const [event, setEvent] = React.useState<ReturnType<typeof readSnapshot>>(null);
    const release = React.useRef<(() => void) | null>(null);
    const activeId = React.useRef<string | null>(null);
    const attempted = React.useRef(new Set<string>());
    const close = React.useCallback(() => {
        dialog.current?.close();
        release.current?.();
        release.current = null;
        activeId.current = null;
        setEvent(null);
    }, []);
    const userClose = React.useCallback(() => {
        dismissSession(browserSessionStore());
        close();
        window.dispatchEvent(new Event('streamio:neon-session-dismissed'));
    }, [close]);
    const inputs = React.useRef({ snapshot, receivedAt, requestStartedAt });
    inputs.current = { snapshot, receivedAt, requestStartedAt };
    const refresh = React.useRef<(() => void) | null>(null);
    const freshAfter = React.useRef(-1);
    React.useEffect(() => {
        if (!enabled || !safeToPresent) { close(); return; }
        if (!navigator.locks || typeof HTMLDialogElement === 'undefined' ||
            !HTMLDialogElement.prototype.showModal) return;
        let stopped = false;
        const sessionStore = browserSessionStore();
        let previousClock = { monotonic: performance.now(), wall: Date.now() };
        const otherModal = () => Array.from(document.querySelectorAll(
            'dialog[open], [aria-modal="true"], .modal-container, [data-neon-session-popup]'
        )).some((node) => node !== dialog.current && !dialog.current?.contains(node) &&
            (node as HTMLElement).getClientRects().length > 0);
        const invalidate = () => {
            freshAfter.current = performance.now();
            close();
        };
        const candidateNow = () => {
            const input = inputs.current;
            return readSnapshot(input.snapshot, {
                requestStartedAt: input.requestStartedAt, receivedAt: input.receivedAt,
                now: performance.now(), freshAfter: freshAfter.current
            });
        };
        const tick = () => {
            if (stopped) return;
            const sessionState = sessionStore.read();
            if (sessionState === 'dismissed' || (!activeId.current && isComplete(sessionState))) { close(); return; }
            const now = { monotonic: performance.now(), wall: Date.now() };
            if (clockJump(now.monotonic - previousClock.monotonic, now.wall - previousClock.wall)) invalidate();
            previousClock = now;
            if (document.visibilityState !== 'visible') { invalidate(); return; }
            const candidate = candidateNow();
            const action = transition(activeId.current, candidate);
            if (action === 'close' || otherModal()) { close(); return; }
            // Same-event polling refresh does not dismiss or reopen the dialog.
            if (action === 'keep' || !candidate) return;
            if (typeof inputs.current.receivedAt !== 'number' ||
                now.monotonic - inputs.current.receivedAt > 60000 ||
                attempted.current.has(candidate.eventId)) return;
            const key = storageKey(candidate.eventId);
            void navigator.locks.request(SESSION_LOCK, { ifAvailable: true }, async (lock) => {
                if (!lock || stopped) return;
                try {
                    if (localStorage.getItem(key)) return;
                    const current = candidateNow();
                    if (!current || current.eventId !== candidate.eventId || document.visibilityState !== 'visible' || otherModal()) return;
                    if (!claim(localStorage, current.eventId) || !claimAnnouncement(sessionStore)) return;
                    attempted.current.add(current.eventId);
                    activeId.current = current.eventId;
                    setEvent({ ...current, deadline: performance.now() + current.remainingMs });
                    await new Promise<void>((resolve) => { release.current = resolve; });
                } catch { close(); }
            }).catch(() => close());
        };
        const visibility = () => { invalidate(); tick(); };
        const pageShow = (event: PageTransitionEvent) => { if (event.persisted) invalidate(); tick(); };
        refresh.current = tick;
        tick();
        const timer = window.setInterval(tick, 500);
        document.addEventListener('visibilitychange', visibility);
        window.addEventListener('pagehide', invalidate);
        window.addEventListener('pageshow', pageShow);
        return () => {
            stopped = true;
            refresh.current = null;
            clearInterval(timer);
            document.removeEventListener('visibilitychange', visibility);
            window.removeEventListener('pagehide', invalidate);
            window.removeEventListener('pageshow', pageShow);
            close();
        };
    }, [enabled, safeToPresent, close]);
    React.useEffect(() => { refresh.current?.(); }, [snapshot, receivedAt, requestStartedAt]);

    React.useEffect(() => {
        if (!event) return;
        const node = dialog.current;
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const remaining = event.deadline - performance.now();
        if (remaining <= 0) { close(); return; }
        try { node?.showModal(); } catch { close(); return; }
        const timer = window.setTimeout(close, Math.max(0, event.deadline - performance.now()));
        return () => {
            clearTimeout(timer);
            node?.close();
            if (previous?.isConnected) previous.focus({ preventScroll: true });
        };
    }, [event, close]);

    if (!event || !enabled || !safeToPresent) return null;
    return createPortal(
        <dialog ref={dialog} className={styles.dialog} aria-labelledby="neon-announcement-title"
            aria-describedby="neon-announcement-basis" onCancel={(e) => { e.preventDefault(); userClose(); }} onClose={close}>
            <button className={styles.close} type="button" autoFocus onClick={userClose}>{copy.close}</button>
            <p className={styles.brand}>NEON &amp; CHAOS</p>
            <h2 id="neon-announcement-title">{copy.title}</h2>
            {event.artwork && <img className={styles.artwork} src={event.artwork} alt=""
                referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.hidden = true; }} />}
            <h3 dir="auto">{event.name}</h3>
            <p dir="auto">{event.artist}</p>
            <p id="neon-announcement-basis">
                {event.basis === 'simulated_panel' ? copy.simulated : copy.listeners}
            </p>
            <p dir="auto">{event.disclosure}</p>
            <a className={styles.listen} href={event.href} target="_blank"
                rel="noopener noreferrer" onClick={userClose}>{copy.listen}</a>
        </dialog>, document.body
    );
}
