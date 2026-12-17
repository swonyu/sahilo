'use strict';
const HOUR = 3600000;
const ART_HOSTS = new Set(['i.scdn.co', 'image-cdn-ak.spotifycdn.com', 'image-cdn-fa.spotifycdn.com']);
const timestamp = (v) => Number.isSafeInteger(v) && v >= 0;
// eslint-disable-next-line no-control-regex -- Reject or strip unsafe control characters.
const text = (v, max) => typeof v === 'string' && v.trim() && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v) ? v.trim() : null;
function safeURL(value, host, path) {
    if (typeof value !== 'string' || value.length > 2048) return null;
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password && !url.port && host(url.hostname) &&
            (!path || url.pathname === path) ? url.href : null;
    } catch { return null; }
}
// Undefined means invalid; round:null is a valid empty feed. Only public fields survive.
function projectRoundState(data, elapsedMs = 0) {
    if (data?.schemaVersion !== 1 || !timestamp(data.serverNow) || !Number.isFinite(elapsedMs) || elapsedMs < 0 ||
        !timestamp(data.serverNow + Math.ceil(elapsedMs))) return undefined;
    const serverNow = data.serverNow + Math.ceil(elapsedMs);
    if (data.round === null) return { schemaVersion: 1, serverNow, round: null };
    const r = data.round;
    if (!r || !/^\d{4}-\d{2}-\d{2}$/.test(r.id) || !timestamp(r.opensAt) || !timestamp(r.closesAt) ||
        r.closesAt <= r.opensAt || r.opensAt > data.serverNow || typeof r.timingManaged !== 'boolean' ||
        !['open', 'closed', 'winner', 'tie', 'applied'].includes(r.status) || !Array.isArray(r.candidates) || r.candidates.length !== 3) return undefined;
    const ids = new Set();
    const candidates = [];
    for (const c of r.candidates) {
        if (!c || !/^[A-Za-z0-9]{22}$/.test(c.id) || ids.has(c.id) || !text(c.name, 300) || !text(c.artist, 300)) return undefined;
        const url = safeURL(c.url, (h) => h === 'open.spotify.com', '/track/' + c.id);
        if (!url) return undefined;
        ids.add(c.id);
        candidates.push({ id: c.id, name: text(c.name, 300), artist: text(c.artist, 300), url,
            albumCoverUrl: safeURL(c.albumCoverUrl, (h) => ART_HOSTS.has(h)) });
    }
    const winner = ['winner', 'applied'].includes(r.status);
    if (winner ? !ids.has(r.winnerId) || ![null, 'listeners', 'simulated_panel'].includes(r.winnerBasis) : r.winnerId !== null || r.winnerBasis !== null) return undefined;
    if (r.status !== 'open' && data.serverNow < r.closesAt) return undefined;
    if (!r.timingManaged || ['open', 'closed'].includes(r.status)) {
        if (r.announcedAt !== null || r.nextNomineesVisibleAt !== null) return undefined;
    } else if (!timestamp(r.announcedAt) || r.announcedAt < r.closesAt || r.announcedAt > data.serverNow ||
        !timestamp(r.nextNomineesVisibleAt) || r.nextNomineesVisibleAt !== r.announcedAt + HOUR) return undefined;
    return { schemaVersion: 1, serverNow, round: {
        id: r.id, opensAt: r.opensAt, closesAt: r.closesAt,
        status: r.status === 'open' && serverNow >= r.closesAt ? 'closed' : r.status,
        timingManaged: r.timingManaged, announcedAt: r.announcedAt,
        nextNomineesVisibleAt: r.nextNomineesVisibleAt, winnerId: r.winnerId,
        winnerBasis: r.winnerBasis, candidates
    } };
}
function readRoundState(result, now, freshAfter = -1) {
    if (!result || ![now, result.receivedAt, result.requestStartedAt].every(Number.isFinite) ||
        result.requestStartedAt < 0 || result.receivedAt < result.requestStartedAt || now < result.receivedAt ||
        result.receivedAt - result.requestStartedAt > 10000 || now - result.receivedAt > 60000 ||
        result.requestStartedAt <= freshAfter) return undefined;
    return projectRoundState(result.snapshot, now - result.requestStartedAt);
}
module.exports = { projectRoundState, readRoundState };
