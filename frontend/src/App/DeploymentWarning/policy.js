const states = new Set(['scheduled', 'maintenance', 'completed', 'cancelled']);
function parseSnapshot(value) {
    const d = value?.deployment;
    if (!Number.isFinite(value?.serverTime)) throw new Error('Invalid server time');
    if (d === null) return null;
    if (!d || !states.has(d.status) || typeof d.id !== 'string' || !Number.isSafeInteger(d.revision) ||
        typeof d.message !== 'string' || d.message.length > 300 || typeof d.targetVersion !== 'string' || d.targetVersion.length > 60 ||
        !Number.isSafeInteger(d.scheduledAt) || !Number.isSafeInteger(d.expiresAt)) throw new Error('Invalid deployment');
    return d.expiresAt > value.serverTime ? d : null;
}
function countdown(scheduledAt, serverTime) {
    const seconds = Math.max(0, Math.ceil((scheduledAt - serverTime) / 1000));
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}
module.exports = { parseSnapshot, countdown };
