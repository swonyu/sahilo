// Lifecycle of one Brit. Sal voice/text session around the pinned ElevenLabs widget.
// Pure logic with injected dependencies so it can be tested without a browser, microphone or provider.
//
// Facts this relies on (checked against @elevenlabs/convai-widget-embed 0.22.2 and the provider docs):
// - The gateway mints signed URLs with include_conversation_id, so each URL starts exactly one
//   conversation and expires after 15 minutes. A second Start in the same widget cannot succeed.
// - The widget dispatches `elevenlabs-convai:call` synchronously with the startSession config. It overrides
//   onStatusChange/onModeChange/onDisconnect, but passes onConversationCreated, onConnect and onError through.
// - The widget ends a session on unmount only if it has already connected. A Stop pressed while connecting
//   would otherwise leave the conversation and microphone running, so stale conversations are ended here.
// Nothing here stores audio, transcripts or messages.

const ignore = () => undefined;

const LIMITS = {
    requestMs: 15000,
    sessionTtlMs: 14 * 60 * 1000,
    callMs: 5 * 60 * 1000,
    connectMs: 20000,
    micCheckMs: 700,
    pollMs: 400,
};

const ERRORS = {
    offline: 'You appear to be offline. Reconnect, then prepare the assistant again.',
    network: 'Could not reach Sahilo. Check your connection and try again.',
    timeout: 'Preparing the assistant timed out. Try again in a moment.',
    signed_out: 'Your Sahilo sign-in has expired. Reload the page and sign in again.',
    forbidden: 'This account cannot use the assistant.',
    setup_required: 'The assistant is not configured on the server yet.',
    provider: 'The voice service did not respond. Try again shortly.',
    script: 'The assistant component could not be loaded. Reload the page and try again.',
    mic_denied: 'Microphone access is blocked for this site. Allow it in your browser’s site settings, or type your request in the chat box instead.',
    mic_unsupported: 'Voice is not available in this browser. You can still type your request in the chat box.',
    connect_timeout: 'The conversation did not start. If a microphone prompt appeared, allow it and press Start again, or type instead.',
};

function rateLimitMessage(retryAfter) {
    const seconds = Number.parseInt(retryAfter, 10);
    const minutes = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds / 60) : null;
    return `Too many assistant sessions were started recently. Try again${minutes ? ` in about ${minutes} minute${minutes === 1 ? '' : 's'}` : ' later'}.`;
}

function validSignedUrl(value, agentId) {
    try {
        const url = new URL(value);
        return url.protocol === 'wss:' && url.hostname === 'api.elevenlabs.io' && !url.port && !url.username && !url.password &&
            !url.hash && url.pathname === '/v1/convai/conversation' && typeof agentId === 'string' && Boolean(agentId) &&
            url.searchParams.get('agent_id') === agentId &&
            Boolean(url.searchParams.get('conversation_signature')) && Boolean(url.searchParams.get('conversation_id'));
    } catch { return false; }
}

// One POST to the gateway. Never throws; returns { ok, signedUrl, agentId } or { ok: false, reason, message }.
async function requestAssistantSession({ fetchImpl, signal, timeoutMs = LIMITS.requestMs, online = true }) {
    if (signal?.aborted) return { ok: false, reason: 'cancelled', message: '' };
    if (online === false) return { ok: false, reason: 'offline', message: ERRORS.offline };
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    try {
        let response;
        try {
            response = await fetchImpl('/assistant/session', { method: 'POST', credentials: 'same-origin', cache: 'no-store',
                redirect: 'error', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: '{}',
                signal: controller.signal });
        } catch {
            if (signal?.aborted) return { ok: false, reason: 'cancelled', message: '' };
            return timedOut ? { ok: false, reason: 'timeout', message: ERRORS.timeout } : { ok: false, reason: 'network', message: ERRORS.network };
        }
        let body = null;
        try { body = await response.json(); } catch { body = null; }
        if (signal?.aborted) return { ok: false, reason: 'cancelled', message: '' };
        if (timedOut) return { ok: false, reason: 'timeout', message: ERRORS.timeout };
        if (!response.ok) {
            const code = body && typeof body.code === 'string' ? body.code : null;
            if (response.status === 401) return { ok: false, reason: 'signed_out', message: ERRORS.signed_out };
            if (response.status === 403) return { ok: false, reason: 'forbidden', message: code === 'owner_required' ? ERRORS.forbidden : ERRORS.signed_out };
            if (response.status === 429) return { ok: false, reason: 'rate_limited', message: rateLimitMessage(response.headers?.get?.('Retry-After')) };
            if (code === 'setup_required') return { ok: false, reason: 'setup_required', message: ERRORS.setup_required };
            return { ok: false, reason: 'provider', message: ERRORS.provider };
        }
        if (!body || !validSignedUrl(body.signedUrl, body.agentId)) return { ok: false, reason: 'provider', message: ERRORS.provider };
        return { ok: true, signedUrl: body.signedUrl, agentId: body.agentId };
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
    }
}

const PHASE_TEXT = {
    idle: '', preparing: 'Opening…', ready: 'Voice & chat ready', connecting: 'Connecting…',
    listening: 'Listening', speaking: 'Speaking', text: 'Chat connected', ended: 'Conversation ended', error: 'Needs attention',
};

// deps:
//   requestSession(signal) -> result of requestAssistantSession
//   loadWidget() -> Promise, rejects if the widget script cannot load
//   mountWidget({ signedUrl, userId, onCall(config) }) -> handle
//   unmountWidget(handle)
//   micPermission() -> Promise<'granted'|'denied'|'prompt'|'unknown'|'unsupported'>
//   makeTools(isCurrent) -> clientTools object
//   onStop(reason) -> called whenever a session is torn down (cancel in-flight client actions)
//   onChange(state)
function createVoiceSession(deps) {
    const { requestSession, loadWidget, mountWidget, unmountWidget, makeTools, micPermission = async () => 'unknown',
        onStop = ignore, onChange = ignore, now = () => Date.now(), randomId = () => globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2) } = deps;
    const limits = { ...LIMITS, ...deps.limits };
    let generation = 0;
    let current = null;
    let state = { phase: 'idle', message: '', reason: null, textOnly: false, metrics: {} };

    const set = (patch) => { state = { ...state, ...patch }; onChange(state); };
    const isCurrent = (gen) => gen === generation && current !== null && current.gen === gen;

    function clearTimers(session) {
        clearTimeout(session.expiry); clearTimeout(session.deadline); clearInterval(session.poll);
        session.expiry = session.deadline = session.poll = null;
    }

    // Ends everything belonging to the current generation. Safe to call repeatedly.
    function teardown(reason) {
        const session = current;
        generation += 1;
        current = null;
        if (!session) return false;
        session.abort.abort();
        clearTimers(session);
        const conversation = session.conversation;
        session.conversation = null;
        if (conversation) Promise.resolve().then(() => conversation.endSession()).catch(ignore);
        if (session.widget) { try { unmountWidget(session.widget); } catch { /* already removed */ } }
        try { onStop(reason); } catch { /* listener errors must not block cleanup */ }
        return true;
    }

    function fail(reason, message, keepWidget) {
        if (!keepWidget) teardown(reason);
        else if (current) { clearInterval(current.poll); current.poll = null; }
        set({ phase: keepWidget ? 'error' : 'idle', reason, message });
    }

    function poll(gen) {
        if (!isCurrent(gen)) return;
        const session = current;
        const conversation = session.conversation;
        if (!conversation) {
            const waited = now() - session.callAt;
            if (!session.textOnly && !session.micChecked && waited >= limits.micCheckMs) {
                session.micChecked = true;
                Promise.resolve().then(micPermission).catch(() => 'unknown').then((permission) => {
                    if (!isCurrent(gen) || session.conversation) return;
                    if (permission === 'denied') fail('mic_denied', ERRORS.mic_denied, true);
                    else if (permission === 'unsupported') fail('mic_unsupported', ERRORS.mic_unsupported, true);
                });
            }
            if (waited >= limits.connectMs) fail('connect_timeout', ERRORS.connect_timeout, true);
            return;
        }
        const status = conversation.status;
        if (status === 'connected') {
            const phase = session.textOnly ? 'text' : conversation.mode === 'speaking' ? 'speaking' : 'listening';
            if (state.phase !== phase) set({ phase, reason: null, message: PHASE_TEXT[phase] });
        } else if (status === 'disconnecting' || status === 'disconnected') {
            clearInterval(session.poll); clearTimeout(session.deadline);
            session.poll = session.deadline = null;
            session.conversation = null;
            set({ phase: 'ended', reason: null, message: 'Conversation ended. Press Start for a new one, or Stop to close.' });
        } else if (state.phase !== 'connecting') {
            set({ phase: 'connecting', message: PHASE_TEXT.connecting });
        }
    }

    // Synchronous: the widget awaits nothing between dispatching the event and starting the session.
    function handleCall(gen, config) {
        if (!isCurrent(gen) || !config || typeof config !== 'object') return config;
        const session = current;
        const used = session.calls > 0 || now() - session.preparedAt >= limits.sessionTtlMs;
        session.calls += 1;
        if (used) {
            // The URL is single-use or expired; this start would fail. Replace the widget with a fresh session.
            // Even if it connects before replacement finishes, never leave an orphan conversation running.
            config.clientTools = makeTools(() => false);
            config.onConversationCreated = (conversation) => Promise.resolve().then(() => conversation?.endSession?.()).catch(ignore);
            config.onConnect = ignore;
            config.onError = ignore;
            setTimeout(() => { if (isCurrent(gen)) refresh(); }, 0);
            return config;
        }
        clearTimeout(session.expiry); session.expiry = null;
        session.callAt = now();
        session.textOnly = config.textOnly === true;
        session.micChecked = false;
        config.clientTools = makeTools(() => isCurrent(gen));
        config.onConversationCreated = (conversation) => {
            if (!isCurrent(gen)) { Promise.resolve().then(() => conversation?.endSession?.()).catch(ignore); return; }
            session.conversation = conversation;
        };
        config.onConnect = () => {
            if (!isCurrent(gen)) return;
            set({ metrics: { ...state.metrics, connectMs: now() - session.callAt } });
            // A delayed microphone grant can connect after the initial warning stopped polling.
            if (!session.poll) session.poll = setInterval(() => poll(gen), limits.pollMs);
            poll(gen);
            clearTimeout(session.deadline);
            session.deadline = setTimeout(() => {
                if (!isCurrent(gen)) return;
                teardown('time_limit');
                set({ phase: 'idle', reason: 'time_limit', message: 'The assistant stopped after 5 minutes. Prepare it again to continue.' });
            }, limits.callMs);
        };
        config.onError = () => {
            // Details can include provider internals; the visible status comes from the conversation itself.
            if (isCurrent(gen)) set({ metrics: { ...state.metrics, providerErrors: (state.metrics.providerErrors || 0) + 1 } });
        };
        set({ phase: 'connecting', reason: null, textOnly: session.textOnly, message: PHASE_TEXT.connecting });
        clearInterval(session.poll);
        session.poll = setInterval(() => poll(gen), limits.pollMs);
        return config;
    }

    async function prepare({ refreshing = false } = {}) {
        if (current) {
            if (state.phase === 'preparing') return state;
            return state;
        }
        const gen = ++generation;
        const session = { gen, abort: new AbortController(), widget: null, preparedAt: 0, calls: 0, conversation: null,
            callAt: 0, textOnly: false, micChecked: false, expiry: null, deadline: null, poll: null };
        current = session;
        set({ phase: 'preparing', reason: null, textOnly: false, message: refreshing ? 'Starting a fresh session…' : PHASE_TEXT.preparing });
        const started = now();
        const result = await requestSession(session.abort.signal);
        if (!isCurrent(gen)) return state;
        if (!result.ok) {
            if (result.reason === 'cancelled') { teardown('cancelled'); set({ phase: 'idle', reason: null, message: '' }); return state; }
            fail(result.reason, result.message, false);
            return state;
        }
        const fetched = now();
        try { await loadWidget(); } catch {
            if (isCurrent(gen)) fail('script', ERRORS.script, false);
            return state;
        }
        if (!isCurrent(gen)) return state;
        try {
            session.widget = mountWidget({ signedUrl: result.signedUrl, userId: `streamio-${randomId()}`, onCall: (config) => handleCall(gen, config) });
        } catch {
            fail('script', ERRORS.script, false);
            return state;
        }
        session.preparedAt = now();
        session.expiry = setTimeout(() => {
            if (!isCurrent(gen) || session.calls > 0) return;
            teardown('expired');
            set({ phase: 'idle', reason: 'expired', message: 'The prepared session expired unused. Prepare the assistant again when you need it.' });
        }, limits.sessionTtlMs);
        set({ phase: 'ready', reason: null,
            metrics: { ...state.metrics, sessionMs: fetched - started, widgetMs: session.preparedAt - fetched, connectMs: undefined },
            message: refreshing ? 'The previous session was used up, so a fresh one is ready. Press Start again, or type.' :
                'Ready. Press Start in the chat panel for voice, or type your request.' });
        return state;
    }

    function refresh() {
        teardown('refresh');
        return prepare({ refreshing: true });
    }

    function stop(reason = 'user') {
        const had = teardown(reason);
        set({ phase: 'idle', reason: null, textOnly: false, message: had && reason === 'user' ? 'Assistant stopped. The microphone is off.' : state.message });
    }

    return { prepare, stop, refresh, getState: () => state, isActive: () => current !== null,
        // Exposed for tests and diagnostics only.
        _handleCall: (config) => (current ? handleCall(current.gen, config) : config) };
}

async function queryMicPermission(nav = typeof navigator === 'undefined' ? undefined : navigator, secure = typeof window === 'undefined' ? true : window.isSecureContext) {
    if (!nav?.mediaDevices?.getUserMedia || secure === false) return 'unsupported';
    try {
        const status = await nav.permissions.query({ name: 'microphone' });
        return ['granted', 'denied', 'prompt'].includes(status?.state) ? status.state : 'unknown';
    } catch { return 'unknown'; }
}

module.exports = { LIMITS, ERRORS, PHASE_TEXT, validSignedUrl, requestAssistantSession, createVoiceSession, queryMicPermission, rateLimitMessage };
