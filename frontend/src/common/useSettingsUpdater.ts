// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
import { useCallback } from 'react';
import useCore from 'stremio/core/useCore';
import { getSettingsOwner, queueSettingsUpdate } from 'stremio/core/settingsUpdates';
import type { SettingsChange, SettingsUpdater } from 'stremio/core/settingsUpdates';

const useSettingsUpdater = (profile: Profile): SettingsUpdater => {
    const { transport } = useCore();
    const owner = getSettingsOwner(profile);
    return useCallback((change: SettingsChange) => (
        queueSettingsUpdate(transport, owner, change).catch(() => {
            window.dispatchEvent(new CustomEvent('streamio:notice', {
                detail: 'Your preference could not be saved. Please retry.',
            }));
            return false;
        })
    ), [transport, owner]);
};

export default useSettingsUpdater;
