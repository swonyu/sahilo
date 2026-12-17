import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import useSettingsUpdater from 'stremio/common/useSettingsUpdater';
import { CONSTANTS, languageNames, useLanguageSorting, usePlatform } from 'stremio/common';

const LANGUAGES_NAMES: Record<string, string> = languageNames;
const SUBTITLES_OFFSETS = Array.from({ length: 21 }, (_, i) => i * 5);

const usePlayerOptions = (profile: Profile) => {
    const { t } = useTranslation();
    const updateSettings = useSettingsUpdater(profile);
    const platform = usePlatform();

    const languageOptions = useMemo(() => Object.keys(LANGUAGES_NAMES).map((code) => ({
        value: code,
        label: LANGUAGES_NAMES[code]
    })), []);

    const { sortedOptions: sortedLanguageOptions } = useLanguageSorting(languageOptions);

    const subtitlesLanguageSelect = useMemo(() => ({
        options: [
            { value: null, label: t('NONE') },
            ...sortedLanguageOptions
        ],
        value: profile.settings.subtitlesLanguage,
        onSelect: (value: string | null) => {
            return updateSettings({ subtitlesLanguage: value });
        }
    }), [profile.settings.subtitlesLanguage, sortedLanguageOptions, t, updateSettings]);

    const subtitlesSizeSelect = useMemo(() => ({
        options: CONSTANTS.SUBTITLES_SIZES.map((size) => ({
            value: `${size}`,
            label: `${size}%`
        })),
        value: `${profile.settings.subtitlesSize}`,
        title: () => {
            return `${profile.settings.subtitlesSize}%`;
        },
        onSelect: (value: string) => {
            return updateSettings({ subtitlesSize: parseInt(value, 10) });
        }
    }), [profile.settings.subtitlesSize, updateSettings]);

    const subtitlesOffsetSelect = useMemo(() => ({
        options: SUBTITLES_OFFSETS.map((offset) => ({
            value: `${offset}`,
            label: `${offset}%`
        })),
        value: `${profile.settings.subtitlesOffset}`,
        title: () => {
            return `${profile.settings.subtitlesOffset}%`;
        },
        onSelect: (value: string) => {
            return updateSettings({ subtitlesOffset: parseInt(value, 10) });
        }
    }), [profile.settings.subtitlesOffset, updateSettings]);

    const subtitlesTextColorInput = useMemo(() => ({
        value: profile.settings.subtitlesTextColor,
        onChange: (value: string) => {
            return updateSettings({ subtitlesTextColor: value });
        }
    }), [profile.settings.subtitlesTextColor, updateSettings]);

    const subtitlesBackgroundColorInput = useMemo(() => ({
        value: profile.settings.subtitlesBackgroundColor,
        onChange: (value: string) => {
            return updateSettings({ subtitlesBackgroundColor: value });
        }
    }), [profile.settings.subtitlesBackgroundColor, updateSettings]);

    const assSubtitlesStylingToggle = useMemo(() => ({
        checked: profile.settings.assSubtitlesStyling,
        onClick: () => {
            return updateSettings((current) => ({
                assSubtitlesStyling: !current.assSubtitlesStyling
            }));
        }
    }), [profile.settings.assSubtitlesStyling, updateSettings]);

    const subtitlesOutlineColorInput = useMemo(() => ({
        value: profile.settings.subtitlesOutlineColor,
        onChange: (value: string) => {
            return updateSettings({ subtitlesOutlineColor: value });
        }
    }), [profile.settings.subtitlesOutlineColor, updateSettings]);

    const audioLanguageSelect = useMemo(() => ({
        options: sortedLanguageOptions,
        value: profile.settings.audioLanguage,
        onSelect: (value: string) => {
            return updateSettings({ audioLanguage: value });
        }
    }), [profile.settings.audioLanguage, sortedLanguageOptions, updateSettings]);

    const seekTimeDurationSelect = useMemo(() => ({
        options: CONSTANTS.SEEK_TIME_DURATIONS.map((size) => ({
            value: `${size}`,
            label: `${size / 1000} ${t('SECONDS')}`
        })),
        value: `${profile.settings.seekTimeDuration}`,
        title: () => {
            return `${profile.settings.seekTimeDuration / 1000} ${t('SECONDS')}`;
        },
        onSelect: (value: string) => {
            return updateSettings({ seekTimeDuration: parseInt(value, 10) });
        }
    }), [profile.settings.seekTimeDuration, t, updateSettings]);

    const seekShortTimeDurationSelect = useMemo(() => ({
        options: CONSTANTS.SEEK_TIME_DURATIONS.map((size) => ({
            value: `${size}`,
            label: `${size / 1000} ${t('SECONDS')}`
        })),
        value: `${profile.settings.seekShortTimeDuration}`,
        title: () => {
            return `${profile.settings.seekShortTimeDuration / 1000} ${t('SECONDS')}`;
        },
        onSelect: (value: string) => {
            return updateSettings({ seekShortTimeDuration: parseInt(value, 10) });
        }
    }), [profile.settings.seekShortTimeDuration, t, updateSettings]);

    const playInExternalPlayerSelect = useMemo(() => ({
        options: CONSTANTS.EXTERNAL_PLAYERS
            .filter(({ platforms }) => platforms.includes(platform.name))
            .map(({ label, value }) => ({
                value,
                label: t(label),
            })),
        value: profile.settings.playerType,
        title: () => {
            const selectedOption = CONSTANTS.EXTERNAL_PLAYERS.find(({ value }) => value === profile.settings.playerType);
            return selectedOption ? t(selectedOption.label, { defaultValue: selectedOption.label }) : profile.settings.playerType;
        },
        onSelect: (value: string | null) => {
            return updateSettings({ playerType: value });
        }
    }), [profile.settings.playerType, platform.name, t, updateSettings]);

    const nextVideoPopupDurationSelect = useMemo(() => ({
        options: CONSTANTS.NEXT_VIDEO_POPUP_DURATIONS.map((duration) => ({
            value: `${duration}`,
            label: duration === 0 ? t('SETTINGS_DISABLED') : `${duration / 1000} ${t('SECONDS')}`
        })),
        value: `${profile.settings.nextVideoNotificationDuration}`,
        title: () => {
            return profile.settings.nextVideoNotificationDuration === 0 ?
                t('SETTINGS_DISABLED')
                :
                `${profile.settings.nextVideoNotificationDuration / 1000} ${t('SECONDS')}`;
        },
        onSelect: (value: string) => {
            return updateSettings({ nextVideoNotificationDuration: parseInt(value, 10) });
        }
    }), [profile.settings.nextVideoNotificationDuration, t, updateSettings]);

    const bingeWatchingToggle = useMemo(() => ({
        checked: profile.settings.bingeWatching,
        onClick: () => {
            return updateSettings((current) => ({
                bingeWatching: !current.bingeWatching
            }));
        }
    }), [profile.settings.bingeWatching, updateSettings]);

    return {
        subtitlesLanguageSelect,
        subtitlesSizeSelect,
        subtitlesOffsetSelect,
        subtitlesTextColorInput,
        subtitlesBackgroundColorInput,
        subtitlesOutlineColorInput,
        assSubtitlesStylingToggle,
        audioLanguageSelect,
        seekTimeDurationSelect,
        seekShortTimeDurationSelect,
        playInExternalPlayerSelect,
        nextVideoPopupDurationSelect,
        bingeWatchingToggle,
    };
};

export default usePlayerOptions;
