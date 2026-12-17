// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const { LOCK } = require('../NeonWinnerAnnouncement/neonSessionPrompt');
const endpoint = '/account/login-celebration';
const validEntryId = (value) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const readEntryMarker = (search) => {
    const values = new URLSearchParams(search || '').getAll('loginCelebration');
    return values.length === 1 && validEntryId(values[0]) ? values[0] : null;
};

async function celebrationRequest(accountId, { signal, body, claim = false, fetchImpl = fetch } = {}) {
    const response = await fetchImpl(endpoint + (claim ? '/claim' : ''), {
        method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', signal,
        headers: { Accept: 'application/json', 'X-Streamio-Account': accountId,
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw Error('Celebration request failed');
    const result = await response.json();
    if (result.accountId !== accountId) throw Error('Account changed');
    if (claim ? result.eventId !== null && (!validEntryId(result.eventId) || result.eventId !== body?.entryId)
        : typeof result.eligible !== 'boolean' || typeof result.enabled !== 'boolean') throw Error('Invalid celebration response');
    return result;
}

// The server consumes each entry once across tabs. The shared Neon lock protects
// presentation only; no authentication value or consumed-event ledger is stored here.
function startCelebration({ accountId, entryId, navigationType, currentAccount, canDisplay, reducedMotion,
    locks, publish, fetchImpl, setTimer = setTimeout, clearTimer = clearTimeout }) {
    const controller = new AbortController();
    let stopped = false, release, finishTimer, finishStop;
    const halted = new Promise((resolve) => { finishStop = resolve; });
    const requestTimer = setTimer(() => stop(), 5000);
    const stop = () => {
        if (stopped) return;
        stopped = true; controller.abort(); clearTimer(requestTimer); clearTimer(finishTimer);
        publish(null); release?.(); finishStop(null);
    };
    const allowed = () => !stopped && currentAccount() === accountId && canDisplay();
    const claim = (display) => Promise.race([halted, celebrationRequest(accountId, { signal: controller.signal, claim: true,
        body: { display, entryId }, fetchImpl })]);
    const work = Promise.resolve().then(async () => {
        if (stopped || !validEntryId(entryId)) return;
        if (navigationType !== 'navigate' || !locks?.request || !allowed()) { await claim(false); return; }
        const result = await claim(true);
        if (!result?.eventId || !allowed()) return;
        await locks.request(LOCK, { ifAvailable: true }, async (lock) => {
            // A busy presentation is skipped, never queued for a later popup.
            if (!lock || !allowed()) return;
            clearTimer(requestTimer);
            await new Promise((resolve) => {
                release = resolve;
                finishTimer = setTimer(stop, reducedMotion ? 2000 : 5000);
                publish({ id: result.eventId, reducedMotion });
            });
        });
    }).catch(() => undefined);
    const finished = Promise.race([work, halted]).finally(stop);
    return { stop, finished };
}

module.exports = { celebrationRequest, startCelebration, readEntryMarker };
