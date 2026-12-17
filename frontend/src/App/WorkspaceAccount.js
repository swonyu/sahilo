const React = require('react');
const { useTranslation } = require('react-i18next');
const { workspaceUiCopy, localizeUiMessage } = require('stremio/common/workspaceUiCopy');
const Modal = require('stremio/router/Modal');
const styles = require('./WorkspaceAccount.less');
const websiteAvatar = require('../common/websiteAvatar');
const RecoveryNotice = require('./RecoveryNotice');
const { useLocation } = require('react-router');
const { default: useWorkspaceAccess } = require('stremio/common/useWorkspaceAccess');
const request = async (url, options = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try { return await fetch(url, { ...options, credentials: 'same-origin', signal: controller.signal }); }
    finally { clearTimeout(timer); }
};

function WorkspaceAccount() {
    const { i18n } = useTranslation();
    const copy = workspaceUiCopy(i18n.language);
    const workspace = useWorkspaceAccess();
    const location = useLocation();
    const accountId = typeof workspace?.accountId === 'string' ? workspace.accountId : '';
    const inPlayer = location.pathname.startsWith('/player');
    const [open, setOpen] = React.useState(false);
    const [loadedProfile, setProfile] = React.useState(null);
    const profile = accountId && loadedProfile?.accountId === accountId ? loadedProfile : null;
    const [message, setMessage] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [notice, setNotice] = React.useState('');
    const returnFocus = React.useRef(null);
    const dialogGeneration = React.useRef(0);
    const passwordRequest = React.useRef(null);
    const visible = React.useRef({ open, accountId });
    visible.current = { open, accountId };
    const close = () => {
        dialogGeneration.current += 1;
        passwordRequest.current = null;
        visible.current.open = false;
        setOpen(false);
    };
    React.useEffect(() => {
        if (open || !returnFocus.current) return;
        const target = returnFocus.current;
        returnFocus.current = null;
        // Restore after the modal focus lock has been removed.
        const frame = requestAnimationFrame(() => { if (target.isConnected) target.focus(); });
        return () => cancelAnimationFrame(frame);
    }, [open]);
    React.useEffect(() => {
        const show = () => {
            if (visible.current.open) return;
            dialogGeneration.current += 1;
            passwordRequest.current = null;
            visible.current.open = true;
            returnFocus.current = document.activeElement;
            setBusy(false); setMessage(''); setProfile(null); setOpen(true);
        };
        const notify = (event) => setNotice(typeof event.detail === 'string' ? event.detail : '');
        window.addEventListener('streamio:account-open', show);
        window.addEventListener('streamio:notice', notify);
        return () => { window.removeEventListener('streamio:account-open', show); window.removeEventListener('streamio:notice', notify); };
    }, []);
    React.useEffect(() => {
        if (!notice) return;
        const timer = setTimeout(() => setNotice(''), 6000);
        return () => clearTimeout(timer);
    }, [notice]);
    React.useEffect(() => {
        const generation = ++dialogGeneration.current;
        passwordRequest.current = null;
        setBusy(false); setProfile(null);
        if (!open) return undefined;
        setMessage('');
        if (!accountId) { setMessage('Please sign in again.'); return undefined; }
        let active = true;
        const current = () => active && dialogGeneration.current === generation &&
            visible.current.open && visible.current.accountId === accountId;
        request('/account/profile.json', { cache: 'no-store', headers: { Accept: 'application/json' } })
            .then((response) => { if (!response.ok) throw Error('Please sign in again.'); return response.json(); })
            .then((value) => {
                if (!current()) return;
                if (value?.accountId !== accountId) throw Error('Your account changed. Reload to continue.');
                setProfile(value);
            })
            .catch((error) => {
                if (current()) setMessage(['Please sign in again.', 'Your account changed. Reload to continue.'].includes(error.message)
                    ? error.message : 'Could not load your account. Please retry.');
            });
        return () => {
            active = false;
            if (dialogGeneration.current === generation) {
                dialogGeneration.current += 1;
                passwordRequest.current = null;
            }
        };
    }, [open, accountId]);
    const changePassword = async (event) => {
        event.preventDefault();
        if (!profile || passwordRequest.current || !visible.current.open || visible.current.accountId !== profile.accountId) return;
        const form = event.currentTarget;
        const operation = { generation: dialogGeneration.current, accountId: profile.accountId };
        passwordRequest.current = operation;
        const current = () => passwordRequest.current === operation && dialogGeneration.current === operation.generation &&
            visible.current.open && visible.current.accountId === operation.accountId;
        const values = new FormData(form);
        values.set('accountId', operation.accountId);
        setBusy(true); setMessage('');
        try {
            const response = await request('/account/password.json', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams(values) });
            const value = await response.json();
            if (!current()) return;
            setMessage(value.message || 'The password could not be changed.');
            if (response.ok) form.reset();
        } catch { if (current()) setMessage('Could not reach the website. Please retry.'); }
        finally { if (current()) { passwordRequest.current = null; setBusy(false); } }
    };
    return <React.Fragment>
        {accountId ? <RecoveryNotice key={accountId} accountId={accountId} inPlayer={inPlayer} /> : null}
        {notice ? <div dir={copy.direction} className={styles['notice']} role={'status'}>{localizeUiMessage(notice, i18n.language)}</div> : null}
        {open ? <Modal dir={copy.direction} className={styles['backdrop']} autoFocus role={'dialog'} aria-modal={'true'} aria-labelledby={'website-account-title'}
            onKeyDown={(event) => { event.stopPropagation(); if (event.key === 'Escape') close(); }}>
            <section className={styles['panel']}>
                <header><h2 id={'website-account-title'}>{copy.yourAccount}</h2><button type={'button'} className={styles['close']} aria-label={copy.closeAccount} onClick={close}>×</button></header>
                {profile ? <React.Fragment>
                    <div className={styles['identity']}><span className={styles['avatar']} style={websiteAvatar(profile.avatar)} aria-hidden={'true'} /><div><strong dir={'auto'}>{profile.username}</strong><p>{profile.owner ? copy.admin : copy.viewer}</p></div></div>
                    <nav className={styles['account-links']} aria-label={copy.accountSettings}>
                        <a href={'/account/pictures'}>{copy.picture}</a>
                        <a href={'/account/recovery'}>{copy.security}</a>
                    </nav>
                    <details className={styles['section']}><summary>{copy.changePassword}</summary><form onSubmit={changePassword} aria-describedby={message ? 'account-password-feedback' : undefined}>
                        <input type={'hidden'} name={'accountId'} value={profile.accountId}/>
                        <label htmlFor={'account-username'}>{copy.username}</label><input id={'account-username'} autoComplete={'section-account username'} value={profile.username} readOnly/>
                        <label htmlFor={'account-current-password'}>{copy.currentPassword}</label><input id={'account-current-password'} type={'password'} name={'currentPassword'} autoComplete={'section-account current-password'} aria-describedby={message ? 'account-password-feedback' : undefined} required maxLength={256}/>
                        <label htmlFor={'account-new-password'}>{copy.newPassword}</label><input id={'account-new-password'} type={'password'} name={'newPassword'} autoComplete={'section-account new-password'} aria-describedby={message ? 'account-password-hint account-password-feedback' : 'account-password-hint'} required minLength={14} maxLength={256}/>
                        <p id={'account-password-hint'} className={styles['hint']}>{copy.passwordHint}</p><button className={styles['primary']} type={'submit'} disabled={busy} aria-busy={busy}>{busy ? copy.saving : copy.savePassword}</button>
                    </form></details>
                    <nav className={styles['account-links']} aria-label={copy.workspaceSettings}>
                        {profile.owner ? <a href={'/atlas/users'}>{copy.manageUsers}</a> : null}
                        {profile.owner ? <a href={'/atlas/#monitor'}>{copy.playbackMonitor}</a> : null}
                        <a href={'/feeds/'}>{copy.feeds}</a>
                    </nav>
                    <a href={'/logout'} className={styles['signout']}>{copy.signOut}</a>
                    {profile.release?.label ? <p className={styles['hint']} aria-label={copy.release}>{profile.release.label}</p> : null}
                </React.Fragment> : !message ? <p>{copy.loadingAccount}</p> : null}
                {message ? <p id={'account-password-feedback'} role={'status'} className={styles['feedback']}>{localizeUiMessage(message, i18n.language)}</p> : null}
            </section>
        </Modal> : null}
    </React.Fragment>;
}
module.exports = WorkspaceAccount;
