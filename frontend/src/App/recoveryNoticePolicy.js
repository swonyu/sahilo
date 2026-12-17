const { workspaceUiCopy } = require('../common/workspaceUiCopy');

const seen = new Set();
const PREFIX = 'streamio:recovery-notice:v1:';

function noticeCopy(recovery, language) {
    const copy = workspaceUiCopy(language);
    if (!recovery || recovery.verified !== false) return null;
    const base = recovery.pendingVerification === true ?
        copy.recoveryPending :
        copy.recoveryMissing;
    if (recovery.service === 'disabled') return base + ' ' + copy.recoveryDisabled;
    if (recovery.service === 'unavailable') return base + ' ' + copy.recoveryUnavailable;
    if (recovery.service !== 'configured') return base + ' ' + copy.recoveryUnknown;
    return base;
}

function claimNotice(recovery, storage) {
    if (!noticeCopy(recovery) || !/^[a-f0-9]{64}$/.test(recovery.noticeKey || '')) return false;
    const key = PREFIX + recovery.noticeKey;
    if (seen.has(key)) return false;
    try { if (storage?.getItem(key) === 'seen') { seen.add(key); return false; } } catch { /* private browsing storage can be unavailable */ }
    seen.add(key);
    try { storage?.setItem(key, 'seen'); } catch { /* memory fallback prevents repeat prompts */ }
    return true;
}

module.exports = { noticeCopy, claimNotice };
