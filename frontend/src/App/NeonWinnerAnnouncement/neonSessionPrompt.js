'use strict';
const COOKIE = 'streamio_neon_session_v1';
const LOCK = 'streamio-neon-session-prompt-v1';
const COMPLETE = new Set(['shown', 'dismissed', 'skipped']);
function cookieStore(doc, secure = true) {
    return {
        read() {
            try {
                const entry = doc.cookie.split(';').map((v) => v.trim()).find((v) => v.startsWith(COOKIE + '='));
                return entry ? decodeURIComponent(entry.slice(COOKIE.length + 1)) : '';
            } catch { return 'unavailable'; }
        },
        write(value) {
            try {
                doc.cookie = COOKIE + '=' + encodeURIComponent(value) + '; Path=/; SameSite=Strict' + (secure ? '; Secure' : '');
                return this.read() === value;
            } catch { return false; }
        }
    };
}
function browserSessionStore() {
    return typeof document === 'undefined' ? { read: () => 'unavailable', write: () => false } :
        cookieStore(document, location.protocol === 'https:');
}
function planPrompt(store, owner, now, random = Math.random) {
    if (!owner || !Number.isFinite(now) || store.read()) return null;
    const chance = random();
    if (!Number.isFinite(chance) || chance < 0 || chance >= 1) return null;
    if (chance >= 0.4) { store.write('skipped'); return null; }
    const delay = random();
    if (!Number.isFinite(delay) || delay < 0 || delay >= 1) return null;
    const marker = 'planned:' + owner;
    if (!store.write(marker)) return null;
    return { marker, deadline: now + 30000 + Math.floor(delay * 60000) };
}
function canPresent(plan, state) {
    return !!plan && Number.isFinite(state.now) && state.now >= plan.deadline &&
        state.visible === true && state.safe === true && state.hasRound === true &&
        state.session === plan.marker;
}
// Must run inside the shared Web Lock. No fallback that could race between tabs.
function claimPrompt(store, plan) {
    return !!plan && store.read() === plan.marker && store.write('shown');
}
function claimAnnouncement(store) {
    const value = store.read();
    return (!value || value.startsWith('planned:')) && store.write('shown');
}
function dismissSession(store) { return store.write('dismissed'); }
function isComplete(value) { return COMPLETE.has(value) || value === 'unavailable'; }
module.exports = { COOKIE, LOCK, cookieStore, browserSessionStore, planPrompt, canPresent, claimPrompt, claimAnnouncement, dismissSession, isComplete };
