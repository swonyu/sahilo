import { useMemo } from 'react';
import { find } from 'stremio/common/languages';

// Media-language choices are independent of the site's English-only interface.
const useLanguageSorting = (options: MultiselectMenuOption[]) => {
    const userLangCode = useMemo(() => {
        const locale = navigator.language || 'en-US';
        const language = find(locale) || find(locale.split('-')[0]);
        return [language?.code || 'eng', locale];
    }, []);

    const isLanguageDropdown = useMemo(() => options.some((option) =>
        typeof option.value === 'string' && Boolean(find(option.value))
    ), [options]);

    const sortedOptions = useMemo(() => {
        const matchingIndex = options.findIndex((option) => typeof option.value === 'string' &&
            userLangCode.includes(find(option.value)?.code || option.value));
        const sorted = options.filter((_, index) => index !== matchingIndex)
            .sort((a, b) => a.label.localeCompare(b.label));
        return matchingIndex === -1 ? sorted : [options[matchingIndex], ...sorted];
    }, [options, userLangCode]);

    return { userLangCode, isLanguageDropdown, sortedOptions };
};

export default useLanguageSorting;
