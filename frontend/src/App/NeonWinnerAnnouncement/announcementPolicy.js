'use strict';
// Pure validation for the proposed Neon announcement v1 contract. No network access.
const DAY = 86400000;
const ART_HOSTS = new Set(['i.scdn.co', 'image-cdn-ak.spotifycdn.com', 'image-cdn-fa.spotifycdn.com']);
function text(value, limit) {
    return typeof value === 'string' && value.trim() && value.length <= limit &&
        // eslint-disable-next-line no-control-regex -- Reject or strip unsafe control characters.
        !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : null;
}
function url(value, host, path) {
    if (typeof value !== 'string' || value.length > 2048) return null;
    try {
        const parsed = new URL(value);
        return parsed.protocol === 'https:' && !parsed.username && !parsed.password &&
            !parsed.port && host(parsed.hostname) && (!path || parsed.pathname === path)
            ? parsed.href : null;
    } catch { return null; }
}
function select(snapshot, elapsedMs = 0) {
    if (snapshot?.schemaVersion !== 1 || !Number.isSafeInteger(snapshot.serverNow) || snapshot.serverNow < 0 ||
        !Number.isFinite(elapsedMs) || elapsedMs < 0) return null;
    const event = snapshot.announcement;
    if (!event || !text(event.id, 160) || event.revision !== 1 || !text(event.disclosure, 1000) || !/^\d{4}-\d{2}-\d{2}$/.test(event.roundId) ||
        event.id !== 'neonchaos:' + event.roundId + ':winner:1' ||
        !Number.isSafeInteger(event.announcedAt) || event.announcedAt < 0 || !Number.isSafeInteger(event.expiresAt) ||
        event.expiresAt - event.announcedAt !== DAY ||
        !['listeners', 'simulated_panel'].includes(event.winnerBasis)) return null;
    const now = snapshot.serverNow + elapsedMs;
    // Reject future events even if elapsed time later catches up with them.
    if (event.announcedAt > snapshot.serverNow || now >= event.expiresAt) return null;
    const winner = event.winner;
    if (!winner || !/^[A-Za-z0-9]{22}$/.test(winner.id) ||
        !text(winner.name, 300) || !text(winner.artist, 300)) return null;
    const href = url(winner.url, (host) => host === 'open.spotify.com', '/track/' + winner.id);
    if (!href) return null;
    return {
        eventId: event.id, disclosure: text(event.disclosure, 1000), remainingMs: event.expiresAt - now,
        basis: event.winnerBasis, name: text(winner.name, 300), artist: text(winner.artist, 300),
        href, artwork: url(winner.albumCoverUrl, (host) => ART_HOSTS.has(host))
    };
}
function storageKey(eventId) { return 'streamio.neon.announcement.v1:' + encodeURIComponent(eventId); }
function claim(storage, eventId) {
    try {
        const key = storageKey(eventId);
        if (storage.getItem(key)) return false;
        storage.setItem(key, 'seen');
        return storage.getItem(key) === 'seen';
    } catch { return false; }
}
function readSnapshot(snapshot, timing) {
    const { requestStartedAt, receivedAt, now, freshAfter = -1 } = timing;
    if (![requestStartedAt, receivedAt, now].every(Number.isFinite) ||
        requestStartedAt < 0 || receivedAt < requestStartedAt || now < receivedAt ||
        receivedAt - requestStartedAt > 10000 || requestStartedAt <= freshAfter) return null;
    return select(snapshot, now - requestStartedAt);
}
function transition(activeId, candidate) {
    if (activeId) return candidate?.eventId === activeId ? 'keep' : 'close';
    return candidate ? 'open' : 'idle';
}
function clockJump(monotonicDelta, wallDelta) {
    return monotonicDelta < 0 || Math.abs(wallDelta - monotonicDelta) > 2000;
}
module.exports = { DAY, select, storageKey, claim, readSnapshot, transition, clockJump };
