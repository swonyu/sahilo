// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Per-account reading preferences for the classic reader. Stores only five whitelisted
// display settings: never book ids, reading history or secrets.
const HEX = /^[a-f0-9]{64}$/;
const KEY_PREFIX = 'streamio-reader-preferences-v1:';
const MAX_LENGTH = 2048;
const READER_PREFERENCE_OPTIONS = Object.freeze({
    fontSize: Object.freeze([18, 20, 24, 28, 32]),
    theme: Object.freeze(['paper', 'night']),
    font: Object.freeze(['serif', 'sans']),
    lineHeight: Object.freeze([1.5, 1.75, 2]),
    width: Object.freeze(['comfortable', 'wide']),
});
const DEFAULT_READER_PREFERENCES = Object.freeze({ fontSize: 20, theme: 'paper', font: 'serif', lineHeight: 1.75, width: 'comfortable' });

// Always returns a fresh, fully valid object; unknown keys and unlisted values are dropped.
const normalizeReaderPreferences = (value) => {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const result = {};
    Object.keys(DEFAULT_READER_PREFERENCES).forEach((key) => {
        const own = Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
        result[key] = READER_PREFERENCE_OPTIONS[key].includes(own) ? own : DEFAULT_READER_PREFERENCES[key];
    });
    return result;
};

// Storage and ownership errors are thrown to the caller so the UI can show an honest notice.
// A missing, oversized or corrupt stored value is not an error: it yields the defaults.
function createReaderPreferences({ storage, owner, currentOwner }) {
    const check = () => { if (!HEX.test(owner) || currentOwner() !== owner) throw new Error('account_changed'); };
    const key = `${KEY_PREFIX}${owner}`;
    return {
        load() {
            check();
            const raw = storage.getItem(key);
            check();
            if (typeof raw !== 'string' || raw.length > MAX_LENGTH) return normalizeReaderPreferences(null);
            try { return normalizeReaderPreferences(JSON.parse(raw)); } catch { return normalizeReaderPreferences(null); }
        },
        save(value) {
            check();
            const json = JSON.stringify(normalizeReaderPreferences(value));
            if (json.length > MAX_LENGTH) throw new Error('invalid_preferences');
            check();
            storage.setItem(key, json);
        },
    };
}

module.exports = { DEFAULT_READER_PREFERENCES, READER_PREFERENCE_OPTIONS, normalizeReaderPreferences, createReaderPreferences, READER_PREFERENCES_KEY_PREFIX: KEY_PREFIX };
