// Simulated tests: fake gateway, fake widget element and fake SDK Conversation. No microphone or provider is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const { LIMITS, createVoiceSession, requestAssistantSession, queryMicPermission, validSignedUrl, rateLimitMessage } = require('../src/App/assistantSession');

const AGENT = 'agent_test1';
const URL_OK = `wss://api.elevenlabs.io/v1/convai/conversation?agent_id=${AGENT}&conversation_signature=sig&conversation_id=conv_1`;
function clock(t) {
    // Use the real session limits without racing wall-clock time under a busy build.
    // The real immediate drains async permission/request callbacks after each timer step.
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1000000 });
    return async (ms = 0) => {
        t.mock.timers.tick(ms);
        await new Promise(setImmediate);
    };
}

function harness(overrides = {}) {
    const log = { requests: 0, mounted: [], unmounted: [], stops: [], states: [], aborts: 0 };
    let release;
    const deps = {
        requestSession: (signal) => {
            log.requests += 1;
            signal.addEventListener('abort', () => { log.aborts += 1; });
            if (overrides.slowRequest) return new Promise((resolve) => { release = resolve; signal.addEventListener('abort', () => resolve({ ok: false, reason: 'cancelled' })); });
            return Promise.resolve(overrides.result || { ok: true, signedUrl: URL_OK, agentId: AGENT });
        },
        loadWidget: overrides.loadWidget || (() => Promise.resolve()),
        mountWidget: (options) => { const widget = { options, removed: false }; log.mounted.push(widget); return widget; },
        unmountWidget: (widget) => { widget.removed = true; log.unmounted.push(widget); },
        micPermission: overrides.micPermission || (async () => 'granted'),
        makeTools: (isCurrent) => ({ streamio_action: (input) => (isCurrent() ? { ok: true, input } : { ok: false, state: 'cancelled' }) }),
        onStop: (reason) => log.stops.push(reason),
        onChange: (state) => log.states.push(state.phase),
    };
    const session = createVoiceSession(deps);
    const call = (extra = {}) => {
        const widget = log.mounted[log.mounted.length - 1];
        return widget.options.onCall({ signedUrl: widget.options.signedUrl, ...extra });
    };
    return { session, log, call, release: (value) => release(value) };
}
const conversation = (status = 'connecting', mode = 'listening') => ({ status, mode, ended: 0, async endSession() { this.ended += 1; this.status = 'disconnected'; } });

test('normal voice session: ready, connecting, listening, speaking, ended, with timings', async (t) => {
    const advance = clock(t);
    const { session, log, call } = harness();
    const ready = await session.prepare();
    assert.equal(ready.phase, 'ready');
    assert.equal(log.mounted.length, 1);
    assert.match(log.mounted[0].options.userId, /^streamio-/, 'a random id replaces the widget fingerprint');
    assert.ok(Number.isFinite(ready.metrics.sessionMs) && Number.isFinite(ready.metrics.widgetMs));
    const config = call();
    assert.equal(session.getState().phase, 'connecting');
    assert.equal(typeof config.clientTools.streamio_action, 'function');
    const conv = conversation();
    config.onConversationCreated(conv);
    conv.status = 'connected';
    config.onConnect({ conversationId: 'conv_1' });
    assert.equal(session.getState().phase, 'listening');
    assert.ok(Number.isFinite(session.getState().metrics.connectMs));
    conv.mode = 'speaking';
    await advance(LIMITS.pollMs);
    assert.equal(session.getState().phase, 'speaking');
    conv.status = 'disconnected';
    await advance(LIMITS.pollMs);
    assert.equal(session.getState().phase, 'ended');
    session.stop();
    assert.equal(session.getState().phase, 'idle');
    assert.equal(log.unmounted.length, 1);
});

test('text-only sessions are labelled as chat and never check the microphone', async (t) => {
    const advance = clock(t);
    let checked = 0;
    const { session, call } = harness({ micPermission: async () => { checked += 1; return 'denied'; } });
    await session.prepare();
    const config = call({ textOnly: true });
    const conv = conversation('connected');
    await advance(LIMITS.micCheckMs + LIMITS.pollMs);
    config.onConversationCreated(conv);
    await advance(LIMITS.pollMs);
    assert.equal(session.getState().phase, 'text');
    assert.equal(checked, 0);
    session.stop();
});

test('rapid prepare/stop never mounts a widget for a cancelled request and aborts the fetch', async (t) => {
    clock(t);
    const { session, log, release } = harness({ slowRequest: true });
    for (let i = 0; i < 10; i += 1) {
        const pending = session.prepare();
        const duplicate = session.prepare();
        session.stop();
        await Promise.all([pending, duplicate]);
    }
    assert.equal(log.requests, 10, 'a second prepare while preparing does not start another request');
    assert.equal(log.aborts, 10);
    assert.equal(log.mounted.length, 0);
    assert.equal(session.getState().phase, 'idle');
    const pending = session.prepare();
    release({ ok: true, signedUrl: URL_OK, agentId: AGENT });
    assert.equal((await pending).phase, 'ready');
    session.stop();
});

test('Stop while connecting ends a conversation that connects afterwards and disables its tools', async (t) => {
    const advance = clock(t);
    const { session, log, call } = harness();
    await session.prepare();
    const config = call();
    session.stop();
    assert.equal(log.unmounted.length, 1);
    const late = conversation('connected');
    config.onConversationCreated(late);
    await advance();
    assert.equal(late.ended, 1, 'the late conversation and its microphone are closed');
    assert.deepEqual(await config.clientTools.streamio_action({ action: 'pause' }), { ok: false, state: 'cancelled' });
    assert.ok(log.stops.includes('user'));
});

test('a denied microphone is reported with the text fallback and keeps the chat open', async (t) => {
    const advance = clock(t);
    const { session, log, call } = harness({ micPermission: async () => 'denied' });
    await session.prepare();
    call();
    await advance(LIMITS.micCheckMs + LIMITS.pollMs);
    assert.equal(session.getState().phase, 'error');
    assert.equal(session.getState().reason, 'mic_denied');
    assert.match(session.getState().message, /type your request/);
    assert.equal(log.unmounted.length, 0, 'the widget stays so the viewer can type');
    session.stop();
    assert.equal(log.unmounted.length, 1);
});

test('a start that never connects times out with a clear message', async (t) => {
    const advance = clock(t);
    const { session, call } = harness({ micPermission: async () => 'prompt' });
    await session.prepare();
    call();
    await advance(LIMITS.connectMs - 1);
    assert.equal(session.getState().phase, 'connecting');
    await advance(1);
    assert.equal(session.getState().reason, 'connect_timeout');
    assert.equal(session.getState().phase, 'error');
    session.stop();
});

test('starting again after a conversation ends replaces the single-use session', async (t) => {
    const advance = clock(t);
    const { session, log, call } = harness();
    await session.prepare();
    const first = call();
    const conv = conversation('connected');
    first.onConversationCreated(conv);
    conv.status = 'disconnected';
    await advance(LIMITS.pollMs);
    assert.equal(session.getState().phase, 'ended');
    call();
    await advance();
    assert.equal(log.mounted.length, 2);
    assert.equal(session.getState().phase, 'ready');
    assert.equal(log.requests, 2);
    assert.equal(log.mounted[0].removed, true);
    assert.match(session.getState().message, /fresh one is ready/);
    session.stop();
});

test('a connection from a used URL is closed even if it arrives during replacement', async (t) => {
    const advance = clock(t);
    const { session, log, call } = harness();
    await session.prepare();
    call();
    const replacement = call();
    const late = conversation('connected');
    replacement.onConversationCreated(late);
    await advance();
    assert.equal(log.mounted.length, 2);
    assert.equal(late.ended, 1);
    assert.equal(replacement.clientTools.streamio_action({ action: 'pause' }).state, 'cancelled');
    session.stop();
});

test('an already-cancelled session request never contacts the gateway', async () => {
    let fetched = false;
    const abort = new AbortController();
    abort.abort();
    const result = await requestAssistantSession({ signal: abort.signal, fetchImpl: async () => { fetched = true; return null; } });
    assert.equal(result.reason, 'cancelled');
    assert.equal(fetched, false);
});

test('an unused prepared session expires before the provider URL does', async (t) => {
    const advance = clock(t);
    const { session, log } = harness();
    await session.prepare();
    await advance(LIMITS.sessionTtlMs - 1);
    assert.equal(session.getState().phase, 'ready');
    await advance(1);
    assert.equal(session.getState().reason, 'expired');
    assert.equal(session.getState().phase, 'idle');
    assert.equal(log.mounted[0].removed, true);
});

test('the five-minute limit ends a connected session and its conversation', async (t) => {
    const advance = clock(t);
    const { session, log, call } = harness();
    await session.prepare();
    const config = call();
    const conv = conversation('connected');
    config.onConversationCreated(conv);
    config.onConnect({});
    await advance(LIMITS.callMs - 1);
    assert.equal(session.getState().phase, 'listening');
    assert.equal(conv.ended, 0);
    await advance(1);
    assert.equal(session.getState().phase, 'idle');
    assert.equal(session.getState().reason, 'time_limit');
    assert.equal(conv.ended, 1);
    assert.equal(log.mounted[0].removed, true);
    assert.ok(log.stops.includes('time_limit'));
});

test('stop clears every timer: nothing changes state after teardown', async (t) => {
    const advance = clock(t);
    const { session, log, call } = harness({ micPermission: async () => 'denied' });
    await session.prepare();
    call();
    session.stop();
    const count = log.states.length;
    await advance(LIMITS.sessionTtlMs * 2);
    assert.equal(log.states.length, count, 'no poll, expiry, connect or deadline timer fired after Stop');
});

test('gateway and network errors map to specific messages', async (t) => {
    const advance = clock(t);
    const response = (status, body, headers = {}) => async () => ({ ok: status < 300, status, json: async () => body, headers: { get: (key) => headers[key] ?? null } });
    const run = (fetchImpl, extra = {}) => requestAssistantSession({ fetchImpl, timeoutMs: 50, ...extra });
    assert.equal((await run(response(200, { signedUrl: URL_OK, agentId: AGENT }))).ok, true);
    assert.equal((await run(response(401, null))).reason, 'signed_out');
    assert.equal((await run(response(403, { code: 'owner_required' }))).reason, 'forbidden');
    const limited = await run(response(429, { code: 'rate_limited' }, { 'Retry-After': '900' }));
    assert.equal(limited.reason, 'rate_limited');
    assert.match(limited.message, /15 minutes/);
    assert.equal((await run(response(503, { code: 'setup_required' }))).reason, 'setup_required');
    assert.equal((await run(response(502, { code: 'assistant_unavailable' }))).reason, 'provider');
    assert.equal((await run(response(200, { signedUrl: 'wss://evil.example/v1/convai/conversation', agentId: AGENT }))).reason, 'provider');
    assert.equal((await run(async () => { throw new TypeError('Failed to fetch'); })).reason, 'network');
    assert.equal((await run(() => Promise.reject(new TypeError('offline')), { online: false })).reason, 'offline');
    const hanging = (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    const timedOut = run(hanging);
    await advance(50);
    assert.equal((await timedOut).reason, 'timeout');
    const controller = new AbortController();
    const cancelled = run(hanging, { signal: controller.signal, timeoutMs: 5000 });
    controller.abort();
    assert.equal((await cancelled).reason, 'cancelled');
    assert.match(rateLimitMessage(null), /later/);
});

test('failed session requests and script loads return to idle with the reason', async () => {
    const denied = harness({ result: { ok: false, reason: 'rate_limited', message: 'Too many' } });
    assert.equal((await denied.session.prepare()).reason, 'rate_limited');
    assert.equal(denied.log.mounted.length, 0);
    const broken = harness({ loadWidget: () => Promise.reject(Error()) });
    const state = await broken.session.prepare();
    assert.equal(state.reason, 'script');
    assert.equal(state.phase, 'idle');
});

test('signed URL validation and microphone permission detection', async () => {
    assert.equal(validSignedUrl(URL_OK, AGENT), true);
    assert.equal(validSignedUrl(URL_OK, 'agent_other'), false);
    assert.equal(validSignedUrl(URL_OK.replace('wss:', 'ws:'), AGENT), false);
    assert.equal(validSignedUrl(URL_OK.replace('&conversation_id=conv_1', ''), AGENT), false);
    const nav = (state) => ({ mediaDevices: { getUserMedia() { return undefined; } }, permissions: { query: async () => ({ state }) } });
    assert.equal(await queryMicPermission(nav('denied'), true), 'denied');
    assert.equal(await queryMicPermission(nav('granted'), true), 'granted');
    assert.equal(await queryMicPermission({ mediaDevices: { getUserMedia() { return undefined; } }, permissions: { query: async () => { throw TypeError(); } } }, true), 'unknown');
    assert.equal(await queryMicPermission({}, true), 'unsupported');
    assert.equal(await queryMicPermission(nav('granted'), false), 'unsupported');
});
