// Streamio playback additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const getIntroPreferenceKey = (accountId) => typeof accountId === 'string' && accountId.length > 0 && accountId.length <= 256
    ? `streamio-auto-skip-intro:v1:${encodeURIComponent(accountId)}` : null;

const readIntroPreference = (storage, key) => {
    try { return !!key && storage.getItem(key) === 'true'; }
    catch { return false; }
};

module.exports = { getIntroPreferenceKey, readIntroPreference };
