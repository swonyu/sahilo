import { useMemo } from 'react';
import useSettingsUpdater from 'stremio/common/useSettingsUpdater';
import { INTERFACE_SCALES } from 'stremio/common/CONSTANTS';
import { normalizeInterfaceScale } from 'stremio/common/interfaceScale';

const useInterfaceOptions = (profile: Profile) => {
    const updateSettings = useSettingsUpdater(profile);

    const interfaceSize = useMemo(() => ({
        value: normalizeInterfaceScale(profile.settings.interfaceScale),
        options: INTERFACE_SCALES,
        onChange: (value: number) => {
            return updateSettings({ interfaceScale: normalizeInterfaceScale(value) });
        }
    }), [profile.settings.interfaceScale, updateSettings]);

    const hideSpoilersToggle = useMemo(() => ({
        checked: profile.settings.hideSpoilers,
        onClick: () => {
            return updateSettings((current) => ({
                hideSpoilers: !current.hideSpoilers
            }));
        }
    }), [profile.settings.hideSpoilers, updateSettings]);

    const gamepadSupportToggle = useMemo(() => ({
        checked: profile.settings.gamepadSupport,
        onClick: () => {
            return updateSettings((current) => ({
                gamepadSupport: !current.gamepadSupport
            }));
        }
    }), [profile.settings.gamepadSupport, updateSettings]);

    return {
        interfaceSize,
        hideSpoilersToggle,
        gamepadSupportToggle,
    };
};

export default useInterfaceOptions;
