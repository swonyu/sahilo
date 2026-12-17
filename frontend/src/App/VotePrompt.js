const React = require('react');
const { useTranslation } = require('react-i18next');
const { workspaceUiCopy, localizeUiMessage } = require('stremio/common/workspaceUiCopy');
const { useLocation } = require('react-router');
const { default: useWorkspaceAccess } = require('stremio/common/useWorkspaceAccess');
const Modal = require('stremio/router/Modal');
const styles = require('./VotePrompt.less');
const { shouldOffer, snooze, markShown, voteErrorMessage, createPreviewController } = require('./votePolicy');

function VotePrompt() {
    const { i18n } = useTranslation();
    const copy = workspaceUiCopy(i18n.language);
    const access = useWorkspaceAccess();
    const location = useLocation();
    const accountId = access?.accountId || '';
    const [poll, setPoll] = React.useState(null);
    const [playing, setPlaying] = React.useState(null);
    const [status, setStatus] = React.useState('');
    const [sending, setSending] = React.useState(null);
    const [done, setDone] = React.useState(false);
    const preview = React.useRef(null);
    const voteRequest = React.useRef(null);
    const returnFocus = React.useRef(null);
    const currentPath = React.useRef(location.pathname);
    currentPath.current = location.pathname;
    const visibleAccount = React.useRef(accountId);
    visibleAccount.current = accountId;

    const stopPreview = React.useCallback(() => preview.current?.stop(), []);
    const close = React.useCallback((later = true) => {
        voteRequest.current?.abort(); voteRequest.current = null;
        stopPreview();
        if (later) snooze(undefined, Date.now(), accountId);
        setPoll(null); setDone(false); setSending(null); setStatus('');
    }, [accountId, stopPreview]);

    React.useEffect(() => {
        preview.current = createPreviewController({ onState: (next) => { setPlaying(next.playing); if (next.message) setStatus(next.message); } });
        return () => { preview.current?.destroy(); voteRequest.current?.abort(); voteRequest.current = null; };
    }, []);
    React.useEffect(() => {
        if (poll || !returnFocus.current) return undefined;
        const target = returnFocus.current; returnFocus.current = null;
        const frame = requestAnimationFrame(() => { if (target.isConnected) target.focus(); });
        return () => cancelAnimationFrame(frame);
    }, [poll]);

    // Never interrupt video, another dialog, an open voice widget, or a background tab.
    React.useEffect(() => {
        close(false);
        if (!accountId) return undefined;
        const decision = shouldOffer({ path: currentPath.current, accountId });
        if (!decision.offer) return undefined;
        const controller = new AbortController();
        const available = () => !controller.signal.aborted && visibleAccount.current === accountId &&
            !currentPath.current.startsWith('/player') && !document.hidden && !document.querySelector('[role="dialog"], elevenlabs-convai');
        const timer = setTimeout(async () => {
            if (!available()) return;
            try {
                const response = await fetch('/votes/current.json', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal: controller.signal });
                if (!response.ok) return;
                const body = await response.json();
                if (!available() || !body.poll || body.vote || !Array.isArray(body.poll.nominees) || body.poll.nominees.length !== 3) return;
                markShown(undefined, accountId);
                returnFocus.current = document.activeElement;
                setPoll(body.poll);
            } catch { /* Disabled, offline or signed out: stay quiet. */ }
        }, decision.delayMs);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [accountId, close]);
    React.useEffect(() => { if (location.pathname.startsWith('/player')) close(false); }, [location.pathname, close]);
    React.useEffect(() => {
        const hidden = () => { if (document.hidden) stopPreview(); };
        document.addEventListener('visibilitychange', hidden);
        return () => document.removeEventListener('visibilitychange', hidden);
    }, [stopPreview]);

    const toggleSample = (nominee) => {
        if (playing === nominee.id) stopPreview();
        else { setStatus(''); preview.current?.start(nominee); }
    };
    const vote = async (nominee) => {
        if (sending || done || !poll) return;
        const identity = accountId;
        const controller = new AbortController();
        voteRequest.current = controller;
        const timeout = setTimeout(() => controller.abort(), 10000);
        setSending(nominee.id); setStatus('Saving…'); stopPreview();
        try {
            const response = await fetch('/votes/current', { method: 'POST', credentials: 'same-origin', cache: 'no-store',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify({ pollId: poll.id, nomineeId: nominee.id }), signal: controller.signal });
            const body = await response.json().catch(() => ({}));
            if (controller.signal.aborted || visibleAccount.current !== identity) return;
            if (response.ok || (response.status === 409 && body.code === 'already_voted')) {
                setDone(true); setStatus(response.ok ? 'Vote saved.' : 'You already voted.');
            } else setStatus(voteErrorMessage(response.status, body.code));
        } catch {
            if (voteRequest.current === controller && visibleAccount.current === identity) setStatus(voteErrorMessage(0, null));
        } finally {
            clearTimeout(timeout);
            if (voteRequest.current === controller) { voteRequest.current = null; setSending(null); }
        }
    };

    if (!poll) return null;
    return <Modal dir={copy.direction} className={styles['backdrop']} autoFocus role={'dialog'} aria-modal={'true'} aria-labelledby={'vote-title'}
        onKeyDown={(event) => { event.stopPropagation(); if (event.key === 'Escape') close(!done); }}>
        <section className={styles['panel']}>
            <header><h2 id={'vote-title'}>{poll.title}</h2><button type={'button'} className={styles['close']} aria-label={copy.closeVote} onClick={() => close(!done)}>×</button></header>
            <ul className={styles['nominees']}>
                {poll.nominees.map((nominee) => <li key={nominee.id} className={styles['nominee']}>
                    <div className={styles['meta']}><strong dir={'auto'}>{nominee.title}</strong><span dir={'auto'}>{nominee.artist}</span></div>
                    <div className={styles['buttons']}>
                        <button type={'button'} aria-pressed={playing === nominee.id} aria-label={copy.previewLabel(playing === nominee.id, nominee.title, nominee.artist)} disabled={Boolean(sending) || done} onClick={() => toggleSample(nominee)}>{playing === nominee.id ? copy.stop : copy.preview}</button>
                        <a href={nominee.openUrl} target={'_blank'} rel={'noopener noreferrer'} aria-label={copy.openNominee(nominee.title, nominee.artist)} onClick={stopPreview}>{copy.open}</a>
                        <button type={'button'} className={styles['vote']} aria-label={copy.voteNominee(nominee.title, nominee.artist)} disabled={Boolean(sending) || done} aria-busy={sending === nominee.id} onClick={() => vote(nominee)}>{sending === nominee.id ? copy.saving : copy.vote}</button>
                    </div>
                </li>)}
            </ul>
            {status ? <p className={styles['status']} role={'status'} aria-live={'polite'}>{localizeUiMessage(status, i18n.language)}</p> : <span role={'status'} aria-live={'polite'} />}
            <button type={'button'} className={styles['later']} onClick={() => close(!done)}>{done ? copy.done : copy.notNow}</button>
        </section>
    </Modal>;
}

module.exports = VotePrompt;
