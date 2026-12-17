// Streamio playback additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const HANDOFF_TTL_MS = 5 * 60 * 1000;

const createSubtitleSourceHandoff = ({ now = Date.now } = {}) => {
    let pending = null;
    const start = (scope, preference) => {
        pending = null;
        if (!scope.accountId || !scope.videoId || !scope.titleId || !scope.type || !preference
            || !['off', 'language'].includes(preference.mode)
            || (preference.mode === 'language' && !/^[a-z]{3}$/.test(preference.language))) return null;
        const token = globalThis.crypto?.randomUUID?.();
        if (!token) return null;
        const choice = preference.mode === 'language' ? { mode: 'language', language: preference.language } : { mode: 'off' };
        pending = { token, scope: { accountId: scope.accountId, videoId: scope.videoId, titleId: scope.titleId, type: scope.type }, choice, expires: now() + HANDOFF_TTL_MS };
        return token;
    };
    const matches = (token, scope) => {
        if (pending && pending.expires <= now()) pending = null;
        return !!pending && token === pending.token && Boolean(scope.accountId) && scope.accountId === pending.scope.accountId
            && scope.videoId === pending.scope.videoId && scope.titleId === pending.scope.titleId && scope.type === pending.scope.type;
    };
    const consume = (token, scope) => {
        if (!matches(token, scope)) return null;
        const { choice } = pending;
        pending = null;
        return choice;
    };
    return { start, matches, consume };
};

module.exports = { createSubtitleSourceHandoff, subtitleSourceHandoff: createSubtitleSourceHandoff() };
