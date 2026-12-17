// Copyright (C) 2017-2025 Smart code 203358507

import useProfile from './useProfile';
import useSettingsUpdater from './useSettingsUpdater';
import type { SettingsUpdater } from 'stremio/core/settingsUpdates';

const useSettings = (): [Settings, SettingsUpdater] => {
    const profile = useProfile();
    const updateSettings = useSettingsUpdater(profile);

    return [profile.settings, updateSettings];
};

export default useSettings;
