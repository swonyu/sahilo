// Streamio subtitle additions, 2026. GPL-2.0; see frontend/LICENSE.md.
'use strict';

let transientRevision = 0;

// Persist the identity of the decoded bytes, never the engine's reused LOCAL_N.
// WebCrypto is unavailable on some HTTP/TV clients. Those imports still work,
// but their transient identity deliberately cannot restore a prior session's delay.
async function createLocalSubtitleIdentity(buffer, cryptoImpl) {
    try {
        if (cryptoImpl?.subtle?.digest) {
            const digest = await cryptoImpl.subtle.digest('SHA-256', buffer);
            const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
            return `LOCAL_FILE_SHA256_${hex}`;
        }
    } catch (_error) {
        // A failed digest must not prevent importing captions or reuse an old ID.
    }

    return `LOCAL_FILE_TRANSIENT_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}_${++transientRevision}`;
}

module.exports = { createLocalSubtitleIdentity };
