// Prompt timing is a per-device preference; ballots are enforced by account on the server.
const SHOW_CHANCE = 0.4;
const MIN_DELAY_MS = 20000;
const MAX_DELAY_MS = 60000;
const SNOOZE_MS = 24 * 60 * 60 * 1000;
const SAMPLE_MS = 30000;
const SNOOZE_KEY = 'streamio-vote-snooze-until';
const SESSION_KEY = 'streamio-vote-shown';
const storage = (kind) => { try { return kind === 'session' ? window.sessionStorage : window.localStorage; } catch { return null; } };
const key = (base, accountId) => accountId ? `${base}:${accountId}` : base;

function shouldOffer({ path = '', accountId = '', random = Math.random, now = Date.now(), session = storage('session'), local = storage('local') } = {}) {
    if (path.startsWith('/player')) return { offer: false, reason: 'player' };
    try { if (session?.getItem(key(SESSION_KEY, accountId)) === '1') return { offer: false, reason: 'shown' }; } catch { /* Storage unavailable. */ }
    try {
        const until = Number(local?.getItem(key(SNOOZE_KEY, accountId)));
        if (Number.isFinite(until) && until > now) return { offer: false, reason: 'snoozed' };
    } catch { /* Storage unavailable. */ }
    if (random() >= SHOW_CHANCE) return { offer: false, reason: 'chance' };
    return { offer: true, delayMs: Math.round(MIN_DELAY_MS + random() * (MAX_DELAY_MS - MIN_DELAY_MS)) };
}
function markShown(session = storage('session'), accountId = '') { try { session?.setItem(key(SESSION_KEY, accountId), '1'); } catch { /* Storage unavailable. */ } }
function snooze(local = storage('local'), now = Date.now(), accountId = '') { try { local?.setItem(key(SNOOZE_KEY, accountId), String(now + SNOOZE_MS)); } catch { /* Storage unavailable. */ } }
function voteErrorMessage(status, code) {
    if (status === 401 || status === 403) return 'Please sign in again.';
    if (code === 'poll_closed') return 'Voting has closed.';
    if (code === 'poll_changed') return 'The nominees changed. Reload to continue.';
    if (status === 0) return 'Check your connection and try again.';
    return 'Could not save your vote. Please try again.';
}

// Each preview owns its audio element, handlers and timer. Stale play promises cannot restart a stopped sample.
function createPreviewController({ createAudio = () => new Audio(), onState = () => undefined, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    let player = null;
    let timer = null;
    const stop = (message = '', notify = true) => {
        clearTimer(timer); timer = null;
        const previous = player; player = null;
        if (previous) {
            previous.onloadedmetadata = null; previous.onended = null; previous.onerror = null;
            previous.pause(); previous.removeAttribute('src'); previous.load();
        }
        if (notify) onState({ playing: null, message });
    };
    const start = async (nominee) => {
        stop();
        const current = createAudio(); player = current;
        current.preload = 'metadata';
        current.onloadedmetadata = () => {
            if (player !== current) return;
            if (nominee.previewStart > 0 && Number.isFinite(current.duration) && nominee.previewStart < current.duration) current.currentTime = nominee.previewStart;
        };
        current.onended = () => { if (player === current) stop(); };
        current.onerror = () => { if (player === current) stop('Preview unavailable. Use Open.'); };
        current.src = nominee.previewUrl;
        onState({ playing: nominee.id, message: '' });
        try {
            await current.play();
            if (player !== current) return;
            timer = setTimer(() => stop(), SAMPLE_MS);
        } catch { if (player === current) stop('Preview unavailable. Use Open.'); }
    };
    return { start, stop, destroy: () => stop('', false) };
}

module.exports = { shouldOffer, markShown, snooze, voteErrorMessage, createPreviewController, SHOW_CHANCE, SNOOZE_MS, SAMPLE_MS, SNOOZE_KEY, SESSION_KEY };
