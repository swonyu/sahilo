// Streamio Assistant additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const { useTranslation } = require('react-i18next');
const { workspaceUiCopy, localizeUiMessage } = require('stremio/common/workspaceUiCopy');
const { createPortal } = require('react-dom');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { useNavigate, useLocation } = require('react-router');
const { useCore } = require('stremio/core');
const { default: useWorkspaceAccess } = require('stremio/common/useWorkspaceAccess');
const Modal = require('stremio/router/Modal');
const styles = require('./WorkspaceAccount.less');
const assistantStyles = require('./WorkspaceAssistant.less');
const { runAssistantAction, chooseAssistantSource, createActionGate } = require('./assistantActions');
const { createVoiceSession, requestAssistantSession, queryMicPermission, PHASE_TEXT } = require('./assistantSession');
const { collectAssistantSearch } = require('./assistantSearch');
const { createPlayback } = require('./assistantPlayback');
const { getSourcePreferenceKey, saveSourceQuality } = require('../routes/MetaDetails/StreamsList/streamListState');
const sourceLinks = () => [...document.querySelectorAll('a[data-streamio-source="true"]')]
    .map((link) => ({ link, resolution: Number(link.dataset.resolution), codec: link.dataset.codec,
        href: link.getAttribute('href'), target: link.target, visible: link.getClientRects().length > 0 }));
const streamListMessage = () => {
    const node = document.querySelector('[class*="streams-list-container"] [class*="message-container"] [class*="label"], [class*="streams-list-container"] [class*="quality-empty"]');
    const text = node?.textContent?.replace(/\s+/g, ' ').trim();
    return text ? text.slice(0, 220) : null;
};
const SCRIPT_ID = 'streamio-assistant-script';
const WIDGET_ID = 'streamio-assistant-widget';
let scriptPromise;
function loadWidgetScript() {
    if (customElements.get('elevenlabs-convai')) return Promise.resolve();
    if (scriptPromise) return scriptPromise;
    scriptPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.id = SCRIPT_ID;
        script.src = '/assistant-assets/index.js';
        const timer = setTimeout(() => { script.remove(); scriptPromise = null; reject(Error()); }, 20000);
        script.onload = () => {
            clearTimeout(timer);
            if (customElements.get('elevenlabs-convai')) resolve();
            else { script.remove(); scriptPromise = null; reject(Error()); }
        };
        script.onerror = () => { clearTimeout(timer); script.remove(); scriptPromise = null; reject(Error()); };
        document.head.appendChild(script);
    });
    return scriptPromise;
}
function mountWidget({ signedUrl, userId, onCall }) {
    const widget = document.createElement('elevenlabs-convai');
    widget.id = WIDGET_ID;
    widget.setAttribute('signed-url', signedUrl);
    // A random per-session id stops the widget fingerprinting the browser and persisting a visitor id.
    widget.setAttribute('user-id', userId);
    widget.setAttribute('text-input', 'true');
    widget.setAttribute('transcript', 'true');
    widget.setAttribute('mic-muting', 'true');
    widget.setAttribute('markdown-link-allowed-hosts', window.location.hostname);
    widget.setAttribute('markdown-link-allow-http', 'false');
    widget.setAttribute('action-text', 'Brit. Sal');
    widget.setAttribute('placement', 'bottom-right');
    widget.setAttribute('variant', 'tiny');
    widget.setAttribute('dynamic-variables', JSON.stringify({ streamio_available: true, harness_available: false }));
    widget.addEventListener('elevenlabs-convai:call', (event) => {
        if (event.detail && event.detail.config) event.detail.config = onCall(event.detail.config);
    });
    document.body.appendChild(widget);
    return widget;
}
function WorkspaceAssistant() {
    const { i18n } = useTranslation();
    const copy = workspaceUiCopy(i18n.language);
    const core = useCore();
    const access = useWorkspaceAccess();
    const preferenceKey = getSourcePreferenceKey(access?.accountId);
    const navigate = useNavigate();
    const location = useLocation();
    const inPlayer = location.pathname.startsWith('/player/');
    const [open, setOpen] = React.useState(false);
    const [session, setSession] = React.useState({ phase: 'idle', message: '', reason: null, metrics: {} });
    const [mic, setMic] = React.useState('unknown');
    const launcher = React.useRef(null);
    const mounted = React.useRef(true);
    const searchAbort = React.useRef(null);
    const gate = React.useRef(null);
    if (!gate.current) gate.current = createActionGate();
    const searchResults = React.useCallback(async (query, signal) => {
        searchAbort.current?.abort();
        const controller = new AbortController();
        searchAbort.current = controller;
        const cancel = () => controller.abort();
        signal?.addEventListener('abort', cancel, { once: true });
        if (signal?.aborted) cancel();
        try {
            return await collectAssistantSearch(query, { core, origin: window.location.origin, signal: controller.signal });
        } finally {
            signal?.removeEventListener('abort', cancel);
            if (searchAbort.current === controller) searchAbort.current = null;
        }
    }, [core]);
    const executeAction = React.useCallback((input, signal) => {
        const playback = createPlayback({
            // Open the search so the core loads this exact query, then read enough results to see both movies and series.
            search: (query) => {
                navigate('/search?search=' + encodeURIComponent(query));
                return collectAssistantSearch(query, { core, origin: window.location.origin, signal, limit: 40, timeoutMs: 10000, settleMs: 5000 });
            },
            navigate, getState: (model) => core.transport.getState(model), getLinks: sourceLinks,
            getVideo: () => document.querySelector('video'), getRoute: () => window.location.hash,
            chooseSource: chooseAssistantSource, listMessage: streamListMessage, signal,
            playerError: () => document.querySelector('[class*="error-label"][role="alert"]')?.textContent?.trim().slice(0, 200) || null,
        });
        return runAssistantAction(input, {
            navigate, video: document.querySelector('video'), route: window.location.hash, searchResults: (query) => searchResults(query, signal), playback,
            quality: (value) => saveSourceQuality({ managed: true, preferenceKey,
                localStorage: { getItem: (key) => localStorage.getItem(key), setItem: (key, entry) => localStorage.setItem(key, entry) },
                notifyQuality: (detail) => window.dispatchEvent(new CustomEvent('streamio:quality-change', { detail })),
            }, value),
        });
    }, [core, navigate, searchResults, preferenceKey]);
    const executeRef = React.useRef(executeAction);
    executeRef.current = executeAction;
    const clientAction = React.useCallback((input) => {
        const started = Date.now();
        return gate.current.run(input, (signal) => executeRef.current(input, signal)).then((result) => {
            const kind = input && typeof input === 'object' ? String(input.action).slice(0, 20) : 'invalid';
            if (mounted.current) setSession((value) => ({ ...value, metrics: { ...value.metrics, lastAction: kind, lastActionMs: Date.now() - started } }));
            return result;
        });
    }, []);
    const controller = React.useRef(null);
    if (!controller.current) {
        controller.current = createVoiceSession({
            requestSession: (signal) => requestAssistantSession({ fetchImpl: (...args) => fetch(...args), signal, online: navigator.onLine }),
            loadWidget: loadWidgetScript,
            mountWidget,
            unmountWidget: (widget) => widget.remove(),
            micPermission: () => queryMicPermission(),
            makeTools: (isCurrent) => ({
                // A tool call from an ended or replaced session must not act on the page.
                streamio_action: (input) => (isCurrent() ? clientAction(input) : { ok: false, state: 'cancelled', message: 'This assistant session has ended.' }),
                ask_harness: () => ({ ok: false, message: 'Harness is available only in the local companion, not this website.' }),
            }),
            onStop: () => { gate.current.cancel(); searchAbort.current?.abort(); },
            onChange: (state) => { if (mounted.current) setSession(state); },
        });
    }
    const stop = React.useCallback(() => controller.current.stop('user'), []);
    // Local acceptance testing only: loopback origin, owner session and an explicit opt-in flag.
    React.useEffect(() => {
        let enabled = false;
        try {
            enabled = Boolean(access?.atlas) && ['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname) &&
                localStorage.getItem('streamio-assistant-test') === '1';
        } catch { enabled = false; }
        if (!enabled) return undefined;
        window.__streamioAssistantTest = clientAction;
        return () => { delete window.__streamioAssistantTest; };
    }, [access?.atlas, clientAction]);
    const focus = React.useRef(null);
    const close = () => {
        if (controller.current.getState().phase === 'preparing') controller.current.stop('cancelled');
        setOpen(false);
        focus.current?.focus();
    };
    const show = React.useCallback(() => {
        focus.current = document.activeElement; setOpen(true);
        queryMicPermission().then((permission) => { if (mounted.current) setMic(permission); });
    }, []);
    React.useEffect(() => {
        window.addEventListener('streamio:assistant-open', show);
        return () => window.removeEventListener('streamio:assistant-open', show);
    }, [show]);
    // Leaving the page, or unmounting, ends the conversation and releases the microphone.
    React.useEffect(() => {
        mounted.current = true;
        const leave = () => controller.current.stop('pagehide');
        window.addEventListener('pagehide', leave);
        return () => { mounted.current = false; window.removeEventListener('pagehide', leave); controller.current.stop('unmount'); };
    }, []);
    // Access confirmed as removed (not merely unknown during a network blip): close the session.
    React.useEffect(() => {
        if (access && !access.atlas) { controller.current.stop('access'); setOpen(false); }
    }, [access]);
    React.useEffect(() => {
        const widget = document.getElementById(WIDGET_ID);
        if (widget) {
            widget.className = `${assistantStyles['widget']} ${inPlayer ? assistantStyles['player-widget'] : ''}`;
            widget.setAttribute('dir', copy.direction);
            widget.setAttribute('placement', copy.direction === 'rtl' ? 'bottom-left' : 'bottom-right');
        }
    }, [inPlayer, session.phase, copy.direction]);
    const prepare = async () => {
        if (!access?.atlas) return;
        if (controller.current.getState().phase === 'preparing') return;
        if (controller.current.isActive()) {
            setOpen(false);
            return;
        }
        const state = await controller.current.prepare();
        if (state.phase === 'ready') { setOpen(false); launcher.current?.focus(); }
    };
    if (!access?.atlas) return null;
    const { phase, message, reason } = session;
    const loaded = controller.current.isActive();
    const busy = phase === 'preparing';
    const needsAttention = phase === 'error' || (phase === 'idle' && reason && reason !== 'time_limit');
    return <React.Fragment>
        {createPortal(<div dir={copy.direction} className={`${assistantStyles['launcher']} ${inPlayer ? assistantStyles['player'] : ''}`} onClick={(event) => event.stopPropagation()}>
            <p className={needsAttention ? assistantStyles['status-note'] : assistantStyles['announcement']} role={needsAttention ? 'alert' : 'status'} aria-live={needsAttention ? 'assertive' : 'polite'}>{localizeUiMessage(message, i18n.language)}</p>
            {!loaded ? <button ref={launcher} type={'button'} aria-label={copy.openAssistantLabel} aria-haspopup={'dialog'} aria-expanded={open} onClick={show}>
                <span className={assistantStyles['voice-mark']} aria-hidden={'true'}><Icon name={'volume-high'} /></span>
                <span className={assistantStyles['button-label']}><strong>Brit. Sal</strong><span>{copy.voiceChat}</span></span>
            </button> : <button ref={launcher} type={'button'} className={assistantStyles['stop']} aria-label={copy.stopAssistantLabel} onClick={stop}>
                <span className={assistantStyles['voice-mark']} aria-hidden={'true'}><Icon name={'close'} /></span>
                <span className={assistantStyles['button-label']}><strong>{busy ? copy.cancel : copy.stopAssistant}</strong><span>{localizeUiMessage(PHASE_TEXT[phase], i18n.language) || copy.voiceChat}</span></span>
            </button>}
        </div>, document.body)}
        {open ? <Modal dir={copy.direction} className={styles['backdrop']} autoFocus role={'dialog'} aria-modal={'true'} aria-labelledby={'assistant-title'} aria-describedby={'assistant-description'}
            onKeyDown={(event) => { event.stopPropagation(); if (event.key === 'Escape') close(); }}>
            <section className={`${styles['panel']} ${assistantStyles['panel']}`}>
                <header>
                    <div className={assistantStyles['intro']}><span className={assistantStyles['voice-mark']} aria-hidden={'true'}><Icon name={'volume-high'} /></span><h2 id={'assistant-title'}>Brit. Sal</h2></div>
                    <button type={'button'} className={styles['close']} aria-label={copy.closeAssistant} onClick={close}><Icon name={'close'} /></button>
                </header>
                <p id={'assistant-description'} className={assistantStyles['description']}>{copy.assistantDescription}</p>
                <p className={assistantStyles['session-note']}>{copy.micNote}</p>
                {mic === 'denied' ? <p className={assistantStyles['feedback']}>{copy.micBlocked}</p> : null}
                {mic === 'unsupported' ? <p className={assistantStyles['feedback']}>{copy.voiceUnavailable}</p> : null}
                <button type={'button'} className={assistantStyles['primary-action']} disabled={busy} aria-busy={busy} onClick={prepare}>
                    {busy ? copy.opening : copy.openVoiceChat}<Icon name={'chevron-forward'} />
                </button>
                {message ? <p className={assistantStyles['feedback']}>{localizeUiMessage(message, i18n.language)}</p> : null}
                <p className={assistantStyles['privacy-note']}>{copy.privacyNote}</p>
            </section>
        </Modal> : null}
    </React.Fragment>;
}
module.exports = WorkspaceAssistant;
