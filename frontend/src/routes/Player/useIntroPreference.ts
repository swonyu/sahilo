// Streamio playback additions, 2026. GPL-2.0; see frontend/LICENSE.md.

import { useCallback, useSyncExternalStore } from 'react';
import { getActiveAccountId } from 'stremio/core/accountStorage';
const { getIntroPreferenceKey, readIntroPreference } = require('./introPreference');

const changedEvent = 'streamio:auto-skip-intro-updated';
const subscribe = (listener: () => void) => {
    window.addEventListener(changedEvent, listener);
    window.addEventListener('storage', listener);
    window.addEventListener('streamio:account-updated', listener);
    return () => {
        window.removeEventListener(changedEvent, listener);
        window.removeEventListener('storage', listener);
        window.removeEventListener('streamio:account-updated', listener);
    };
};

const useIntroPreference = (accountId: string | null) => {
    const key = getIntroPreferenceKey(accountId);
    const read = useCallback(() => {
        try { return accountId === getActiveAccountId() && readIntroPreference(window.localStorage, key); }
        catch { return false; }
    }, [accountId, key]);
    const enabled = useSyncExternalStore(subscribe, read, () => false);
    const setEnabled = useCallback((value: boolean) => {
        try {
            if (!key || accountId !== getActiveAccountId()) return;
            window.localStorage.setItem(key, String(value));
            window.dispatchEvent(new Event(changedEvent));
        } catch { /* Playback stays manual if the preference cannot be saved. */ }
    }, [accountId, key]);
    return [enabled, setEnabled] as const;
};

export default useIntroPreference;
