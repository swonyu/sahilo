'use strict';

// Subtitle providers use ISO codes, locale tags and sometimes language names.
// Keep this at the player boundary so menu labels, selection and legacy decoding agree.
function normalizeSubtitleLanguage(value, findLanguage) {
    if (typeof value !== 'string' || value.length > 128 || !value.trim()) return undefined;
    const tag = value.normalize('NFKC').trim().toLowerCase().replace(/_/g, '-');
    const names = {
        arabic: 'ara', 'العربية': 'ara', 'عربي': 'ara', 'عربى': 'ara',
        english: 'eng', french: 'fra', spanish: 'spa', portuguese: 'por',
    };
    const alias = Object.hasOwn(names, tag) ? names[tag] : tag;
    const base = alias.split('-')[0];
    if (['ar', 'ara', 'arb'].includes(base)) return 'ara';
    if (tag === 'local') return 'local';
    const language = findLanguage?.(alias) || findLanguage?.(base);
    return language?.code;
}

function normalizeSubtitleTracks(tracks, findLanguage) {
    return (Array.isArray(tracks) ? tracks : []).map((track) => ({
        ...track,
        lang: normalizeSubtitleLanguage(track.lang, findLanguage) || track.lang || 'und',
    }));
}

function sortSubtitleVariants(tracks) {
    const priority = (track) => track.local || track.origin === 'LOCAL' ? 0 :
        track.embedded || track.origin === 'EMBEDDED' ? 1 :
            track.exclusive || track.origin === 'EXCLUSIVE' ? 2 : 3;
    // Stable within a source: there is no trustworthy cross-provider quality score.
    return [...tracks].sort((a, b) => priority(a) - priority(b));
}

module.exports = { normalizeSubtitleLanguage, normalizeSubtitleTracks, sortSubtitleVariants };
