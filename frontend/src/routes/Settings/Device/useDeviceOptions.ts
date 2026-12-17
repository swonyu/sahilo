// Copyright (C) 2017-2026 Smart code 203358507

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import useSettingsUpdater from 'stremio/common/useSettingsUpdater';
import useMpvConfig from './useMpvConfig';

const useDeviceOptions = (profile: Profile) => {
    const { t } = useTranslation();
    // Streamio: serialized, account-scoped settings writes (no stale profile snapshots).
    const updateSettings = useSettingsUpdater(profile);
    const mpvConfigSelect = useMpvConfig();

    const surroundSoundToggle = useMemo(() => ({
        checked: profile.settings.surroundSound,
        onClick: () => {
            return updateSettings((current) => ({
                surroundSound: !current.surroundSound
            }));
        }
    }), [profile.settings.surroundSound, updateSettings]);

    const hardwareDecodingToggle = useMemo(() => ({
        checked: profile.settings.hardwareDecoding,
        onClick: () => {
            return updateSettings((current) => ({
                hardwareDecoding: !current.hardwareDecoding
            }));
        }
    }), [profile.settings.hardwareDecoding, updateSettings]);

    const gpuVideoProcessingToggle = useMemo(() => ({
        checked: profile.settings.gpuVideoProcessing,
        onClick: () => {
            return updateSettings((current) => ({
                gpuVideoProcessing: !current.gpuVideoProcessing
            }));
        }
    }), [profile.settings.gpuVideoProcessing, updateSettings]);

    const videoModeSelect = useMemo(() => ({
        options: [
            {
                value: null,
                label: t('SETTINGS_VIDEO_MODE_DEFAULT'),
            },
            {
                value: 'legacy',
                label: t('SETTINGS_VIDEO_MODE_LEGACY'),
            }
        ],
        value: profile.settings.videoMode,
        title: () => {
            return profile.settings.videoMode === 'legacy' ?
                t('SETTINGS_VIDEO_MODE_LEGACY')
                :
                t('SETTINGS_VIDEO_MODE_DEFAULT');
        },
        onSelect: (value: string | null) => {
            return updateSettings({ videoMode: value });
        }
    }), [profile.settings.videoMode, t, updateSettings]);

    const pauseOnMinimizeToggle = useMemo(() => ({
        checked: profile.settings.pauseOnMinimize,
        onClick: () => {
            return updateSettings((current) => ({
                pauseOnMinimize: !current.pauseOnMinimize
            }));
        }
    }), [profile.settings.pauseOnMinimize, updateSettings]);

    const quitOnCloseToggle = useMemo(() => ({
        checked: profile.settings.quitOnClose,
        onClick: () => {
            return updateSettings((current) => ({
                quitOnClose: !current.quitOnClose
            }));
        }
    }), [profile.settings.quitOnClose, updateSettings]);

    const escExitFullscreenToggle = useMemo(() => ({
        checked: profile.settings.escExitFullscreen,
        onClick: () => {
            return updateSettings((current) => ({
                escExitFullscreen: !current.escExitFullscreen
            }));
        }
    }), [profile.settings.escExitFullscreen, updateSettings]);

    const discordRpcToggle = useMemo(() => ({
        checked: profile.settings.discordRpcEnabled === true,
        onClick: () => {
            return updateSettings((current) => ({
                discordRpcEnabled: !current.discordRpcEnabled
            }));
        }
    }), [profile.settings.discordRpcEnabled, updateSettings]);

    return {
        surroundSoundToggle,
        hardwareDecodingToggle,
        gpuVideoProcessingToggle,
        videoModeSelect,
        pauseOnMinimizeToggle,
        quitOnCloseToggle,
        escExitFullscreenToggle,
        discordRpcToggle,
        mpvConfigSelect,
    };
};

export default useDeviceOptions;
