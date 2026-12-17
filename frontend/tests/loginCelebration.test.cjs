const test = require('node:test');
const assert = require('node:assert/strict');
const { startCelebration, celebrationRequest, readEntryMarker } = require('../src/App/LoginCelebration/celebrationClient');
const { animateHearts } = require('../src/App/LoginCelebration/hearts');
const { LOCK } = require('../src/App/NeonWinnerAnnouncement/neonSessionPrompt');
const owner = 'a'.repeat(64), eventId = '01234567-89ab-4cde-8fab-0123456789ab';
const flush = async () => { for (let n = 0; n < 10; n++) await Promise.resolve(); };

function harness(options = {}) {
    let account = owner, safe = true, unlocked = false, nextTimer = 0, lockRequests = 0;
    const publications = [], requests = [], timers = new Map();
    const h = startCelebration({ accountId: owner, entryId: eventId, navigationType: 'navigate', currentAccount: () => account,
        canDisplay: () => safe, reducedMotion: false,
        locks: { async request(name, policy, fn) { lockRequests++; assert.equal(name, LOCK); assert.equal(policy.ifAvailable, true); try { await fn({}); } finally { unlocked = true; } } },
        publish: value => publications.push(value),
        fetchImpl: async (url, request) => { requests.push({ url, ...request }); return { ok: true, json: async () => ({ accountId: owner, eventId }) }; },
        setTimer: (fn, ms) => { const id = ++nextTimer; timers.set(id, { fn, ms }); return id; }, clearTimer: id => timers.delete(id),
        ...options });
    return { ...h, publications, requests, timers, get unlocked() { return unlocked; }, get lockRequests() { return lockRequests; },
        account(value) { account = value; }, unsafe() { safe = false; } };
}

test('login event holds the existing Neon lock, runs for five seconds, then releases all resources', async () => {
    const h = harness(); await flush();
    assert.equal(h.requests.length, 1); assert.equal(JSON.parse(h.requests[0].body).display, true);
    assert.equal(JSON.parse(h.requests[0].body).entryId, eventId);
    assert.deepEqual(h.publications, [{ id: eventId, reducedMotion: false }]);
    assert.equal(h.unlocked, false); assert.equal(h.timers.size, 1);
    const timer = [...h.timers.values()][0]; assert.equal(timer.ms, 5000); timer.fn(); await h.finished; await flush();
    assert.equal(h.publications.at(-1), null); assert.equal(h.unlocked, true); assert.equal(h.timers.size, 0);
    assert.equal(h.requests[0].signal.aborted, true);
});

test('only one valid navigation marker is accepted; unmarked and malformed tabs make no claim', async () => {
    assert.equal(readEntryMarker('?other=kept&loginCelebration=' + eventId), eventId);
    for (const search of ['', '?loginCelebration=invalid', '?loginCelebration=' + eventId + '&loginCelebration=' + eventId]) {
        assert.equal(readEntryMarker(search), null);
        const h = harness({ entryId: readEntryMarker(search) }); await h.finished;
        assert.equal(h.requests.length, 0); assert.equal(h.lockRequests, 0); assert.equal(h.publications.some(Boolean), false);
    }
});

test('reduced motion uses a two-second static welcome and Skip completes immediately', async () => {
    const h = harness({ reducedMotion: true }); await flush();
    assert.deepEqual(h.publications[0], { id: eventId, reducedMotion: true });
    assert.equal([...h.timers.values()][0].ms, 2000);
    h.stop(); await h.finished; await flush();
    assert.equal(h.unlocked, true); assert.equal(h.timers.size, 0);
});

test('ordinary-account null claims never acquire or delay the Neon presentation lock', async () => {
    let resolve, lockRequests = 0;
    const h = harness({ fetchImpl: () => new Promise(done => { resolve = done; }),
        locks: { async request(_, __, fn) { lockRequests++; await fn({}); } } });
    await flush();
    assert.equal(lockRequests, 0, 'an unvalidated request must not block Neon planning');
    resolve({ ok: true, json: async () => ({ accountId: owner, eventId: null }) }); await h.finished;
    assert.equal(lockRequests, 0); assert.equal(h.publications.some(Boolean), false); assert.equal(h.timers.size, 0);
});

test('reload, history restore, unavailable locks and blocked presentation consume without showing', async () => {
    for (const options of [{ navigationType: 'reload' }, { navigationType: 'back_forward' }, { navigationType: undefined },
        { locks: undefined }, { canDisplay: () => false }]) {
        const h = harness(options); await h.finished;
        assert.equal(JSON.parse(h.requests[0].body).display, false);
        assert.equal(h.publications.some(Boolean), false); assert.equal(h.timers.size, 0);
    }
});

test('a real event contending with Neon is consumed once without overlap or a delayed popup', async () => {
    let lockRequests = 0;
    const h = harness({ locks: { async request(name, policy, fn) {
        lockRequests++; assert.equal(name, LOCK); assert.equal(policy.ifAvailable, true); await fn(null);
    } } });
    await h.finished;
    assert.equal(h.requests.length, 1); assert.equal(JSON.parse(h.requests[0].body).display, true);
    assert.equal(lockRequests, 1); assert.equal(h.publications.some(Boolean), false); assert.equal(h.timers.size, 0);
});

test('the request deadline also covers lock acquisition and rejects a late lock callback', async () => {
    let enter, complete;
    const h = harness({ locks: { request(_, __, fn) { enter = fn; return new Promise(resolve => { complete = resolve; }); } } });
    await flush(); assert.equal(typeof enter, 'function');
    assert.equal(h.timers.size, 1); [...h.timers.values()][0].fn(); await h.finished;
    await enter({}); complete(); await flush();
    assert.equal(h.publications.some(Boolean), false); assert.equal(h.timers.size, 0);
});

test('late claims after cancellation, account change, or newly active playback never render', async () => {
    for (const change of [h => h.stop(), h => h.account('b'.repeat(64)), h => h.unsafe()]) {
        let resolve;
        const h = harness({ fetchImpl: () => new Promise(done => { resolve = done; }) }); await flush();
        change(h); resolve({ ok: true, json: async () => ({ accountId: owner, eventId }) }); await h.finished;
        assert.equal(h.publications.some(Boolean), false); assert.equal(h.timers.size, 0);
    }
});

test('a transport ignoring abort cannot retain the Neon lock or delay cleanup', async () => {
    const h = harness({ fetchImpl: () => new Promise(() => {}) }); await flush();
    [...h.timers.values()][0].fn(); await h.finished; await flush();
    assert.equal(h.lockRequests, 0); assert.equal(h.timers.size, 0); assert.equal(h.publications.some(Boolean), false);
});

test('unknown account/storage state, denial and mismatched responses fail closed', async () => {
    for (const options of [{ currentAccount: () => null },
        { fetchImpl: async () => ({ ok: false }) },
        { fetchImpl: async () => ({ ok: true, json: async () => ({ accountId: 'b'.repeat(64), eventId }) }) },
        { fetchImpl: async () => ({ ok: true, json: async () => ({ accountId: owner, eventId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }) }) },
        { fetchImpl: async () => ({ ok: true, json: async () => ({ accountId: owner, eventId: 'not-an-event' }) }) }]) {
        const h = harness(options); await h.finished;
        assert.equal(h.publications.some(Boolean), false); assert.equal(h.timers.size, 0);
    }
});

test('preference requests are account-scoped and reject malformed settings', async () => {
    const calls = [];
    const result = await celebrationRequest(owner, { body: { enabled: false }, fetchImpl: async (url, options) => {
        calls.push({ url, options }); return { ok: true, json: async () => ({ accountId: owner, eligible: true, enabled: false }) };
    } });
    assert.equal(result.enabled, false); assert.equal(calls[0].url, '/account/login-celebration');
    assert.equal(calls[0].options.headers['X-Streamio-Account'], owner); assert.equal(calls[0].options.cache, 'no-store');
    await assert.rejects(celebrationRequest(owner, { fetchImpl: async () => ({ ok: true, json: async () => ({ accountId: owner, enabled: 'yes' }) }) }));
});

test('canvas animation bounds particles and backing pixels, stops at five seconds and releases its frame and bitmap', () => {
    let time = 0, frame, cancels = 0, fills = 0;
    const context = { scale() {}, clearRect() {}, beginPath() {}, moveTo() {}, bezierCurveTo() {}, lineTo() {}, stroke() {}, fill() { fills++; } };
    const canvas = { getContext: () => context };
    const stop = animateHearts(canvas, { width: 8000, height: 4000, pixelRatio: 4, now: () => time,
        requestFrame: fn => { frame = fn; return 1; }, cancelFrame() { cancels++; } });
    assert.ok(canvas.width * canvas.height <= 3840 * 2160);
    time = 1500; frame(); assert.ok(fills >= 72 && fills <= 120);
    const last = frame; time = 5000; frame(); assert.equal(frame, last);
    stop(); assert.equal(cancels, 1); assert.equal(canvas.width, 0); assert.equal(canvas.height, 0);
});
