// Streamio playback additions, 2026. GPL-2.0; see frontend/LICENSE.md.
import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { getActiveAccountId } from 'stremio/core/accountStorage';
const { getSkipStorageKey, readSkipSegments, writeSkipSegments } = require('./skipSegments');
type Identity = { type: string, id: string, videoId: string } | null;
type Range = { startMs: number, endMs: number };
type Ranges = { intro: Range | null, outro: Range | null };
const changedEvent = 'streamio:skip-segments-updated';
const subscribe = (listener: () => void) => {
    const events = [changedEvent, 'storage', 'streamio:account-updated'];
    events.forEach((event) => window.addEventListener(event, listener));
    return () => events.forEach((event) => window.removeEventListener(event, listener));
};
const useSkipSegments = (accountId: string | null, identity: Identity, duration: number | null) => {
    const key = getSkipStorageKey(accountId);
    const identityKey = identity ? JSON.stringify([identity.type, identity.id, identity.videoId]) : null;
    const latest = useRef({ accountId, identityKey, duration });
    useLayoutEffect(() => { latest.current = { accountId, identityKey, duration }; });
    const read = useCallback(() => {
        try { return key && accountId === getActiveAccountId() ? window.localStorage.getItem(key) ?? '' : ''; }
        catch { return ''; }
    }, [key, accountId]);
    const raw = useSyncExternalStore(subscribe, read, () => '');
    const saved = useMemo(() => readSkipSegments(raw, identity, duration), [raw, identity, duration]);
    const save = useCallback((ranges: Ranges) => {
        if (accountId !== getActiveAccountId() || latest.current.accountId !== accountId
            || latest.current.identityKey !== identityKey || latest.current.duration !== duration) return false;
        try {
            if (!writeSkipSegments(window.localStorage, key, identity, duration, ranges)) return false;
            window.dispatchEvent(new Event(changedEvent));
            return true;
        } catch { return false; }
    }, [accountId, identityKey, duration, key, identity]);
    return { saved, save, identityKey };
};
export default useSkipSegments;
