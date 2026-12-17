// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Site UI policy. Media language and reading direction stay independent.
const INTERFACE_LANGUAGE = 'en-US';
const interfaceI18nOptions = {
    resources: {
        [INTERFACE_LANGUAGE]: {
            translation: require('stremio-translations/en-US.json'),
            streamioSources: require('../translations/streamioSources.en.json'),
        },
    },
    supportedLngs: [INTERFACE_LANGUAGE],
    load: 'currentOnly',
    lng: INTERFACE_LANGUAGE,
    fallbackLng: INTERFACE_LANGUAGE,
    interpolation: { escapeValue: false },
};

const applyInterfaceDocument = (document) => {
    document.documentElement.lang = 'en';
    document.documentElement.dir = 'ltr';
};

const syncInterfaceLanguage = (i18n) => {
    if (i18n.language !== INTERFACE_LANGUAGE) return i18n.changeLanguage(INTERFACE_LANGUAGE);
};

module.exports = { INTERFACE_LANGUAGE, interfaceI18nOptions, applyInterfaceDocument, syncInterfaceLanguage };
