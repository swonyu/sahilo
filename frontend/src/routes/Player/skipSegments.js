// Streamio playback additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const TYPES = new Set(['movie', 'series', 'anime']);
const MAX_ENTRIES = 100;
const MAX_BYTES = 256000;
const textId = (value) => typeof value === 'string' && value.length > 0 && value.length <= 2048
    && !Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
const validIdentity = (identity) => !!identity && TYPES.has(identity.type) && textId(identity.id) && textId(identity.videoId);
const sameIdentity = (a, b) => validIdentity(a) && validIdentity(b) && a.type === b.type && a.id === b.id && a.videoId === b.videoId;
const getSkipIdentity = ({ type, id, videoId, selected }) => {
    const identity = { type, id, videoId };
    const meta = selected?.metaRequest?.path;
    const stream = selected?.streamRequest?.path;
    return validIdentity(identity) && meta?.resource === 'meta' && meta.type === type && meta.id === id
        && stream?.resource === 'stream' && stream.type === type && stream.id === videoId ? identity : null;
};
const getSkipStorageKey = (accountId) => {
    try { return textId(accountId) ? `streamio-skip-segments:v1:${encodeURIComponent(accountId)}` : null; }
    catch { return null; }
};
const durationKey = (duration) => Number.isFinite(duration) && duration > 0 && duration <= 24 * 60 * 60 * 1000 ? Math.round(duration) : null;
const validRange = (range, duration, allowEnd) => range === null || !!range && Number.isSafeInteger(range.startMs)
    && Number.isSafeInteger(range.endMs) && range.startMs >= 0 && range.endMs > range.startMs
    && (allowEnd ? range.endMs <= duration : range.endMs < duration);
const validateSkipRanges = (ranges, duration) => {
    const limit = durationKey(duration);
    if (!ranges || limit === null) return null;
    const intro = ranges.intro ?? null;
    const outro = ranges.outro ?? null;
    if (!validRange(intro, limit, false) || !validRange(outro, limit, true)
        || intro && outro && intro.endMs > outro.startMs) return null;
    const copy = (range) => range ? { startMs: range.startMs, endMs: range.endMs } : null;
    return { intro: copy(intro), outro: copy(outro) };
};
const parseSkipTime = (value) => {
    if (typeof value !== 'string' || value.length > 20) return null;
    const parts = value.trim().split(':');
    if (parts.length > 3 || parts.some((part, index) => !(index === parts.length - 1 ? /^\d+(?:\.\d{1,3})?$/ : /^\d+$/).test(part))) return null;
    const numbers = parts.map(Number);
    if (numbers.some((number, index) => !Number.isFinite(number) || index > 0 && number >= 60)) return null;
    const result = Math.round(numbers.reduce((total, number) => total * 60 + number, 0) * 1000);
    return Number.isSafeInteger(result) && result >= 0 ? result : null;
};
const formatSkipTime = (time) => {
    if (!Number.isFinite(time) || time < 0) return '';
    const value = Math.round(time);
    const seconds = Math.floor(value / 1000);
    const minutes = Math.floor(seconds / 60);
    const fraction = value % 1000 ? `.${String(value % 1000).padStart(3, '0').replace(/0+$/, '')}` : '';
    return `${minutes}:${String(seconds % 60).padStart(2, '0')}${fraction}`;
};
const readEntries = (raw) => {
    try {
        if (typeof raw !== 'string' || raw.length > MAX_BYTES) return [];
        const data = JSON.parse(raw);
        return data?.version === 1 && Array.isArray(data.entries) ? data.entries.slice(0, MAX_ENTRIES).filter((item) =>
            validIdentity(item) && durationKey(item.durationMs) === item.durationMs && validateSkipRanges(item, item.durationMs)) : [];
    } catch { return []; }
};
const readSkipSegments = (raw, identity, duration) => {
    const match = readEntries(raw).find((item) => sameIdentity(item, identity) && item.durationMs === durationKey(duration));
    return match ? validateSkipRanges(match, duration) : null;
};
const writeSkipSegments = (storage, key, identity, duration, ranges) => {
    const valid = validateSkipRanges(ranges, duration);
    if (!key || !validIdentity(identity) || !valid) return false;
    try {
        const entries = readEntries(storage.getItem(key)).filter((item) => !sameIdentity(item, identity));
        if (valid.intro || valid.outro) entries.unshift({ type: identity.type, id: identity.id, videoId: identity.videoId,
            durationMs: durationKey(duration), ...valid });
        const raw = JSON.stringify({ version: 1, entries: entries.slice(0, MAX_ENTRIES) });
        if (raw.length > MAX_BYTES) return false;
        storage.setItem(key, raw);
        return true;
    } catch { return false; }
};
module.exports = { getSkipIdentity, getSkipStorageKey, sameIdentity, validateSkipRanges, parseSkipTime, formatSkipTime, readSkipSegments, writeSkipSegments };
