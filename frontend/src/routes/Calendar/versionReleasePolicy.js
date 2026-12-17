// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const KEY = 'streamio-language-releases-v1:';
const fail = () => { throw Error('Enter a title, language, region, date, provider and public source URL, and confirm that you verified this version.'); };
function normalizeRelease(value, now = Date.now()) {
    const text = (input, max) => typeof input === 'string' && input.trim().length <= max ? input.trim() : '';
    const title = text(value?.title, 200), language = text(value?.language, 40), region = text(value?.region, 60), provider = text(value?.provider, 100);
    const date = text(value?.date, 10);
    if (!title || !language || !region || !provider || !['dub', 'sub'].includes(value?.version) || !['announced', 'available'].includes(value?.status) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date || value.confirmed !== true) return fail();
    let source;
    try {
        source = new URL(value.source);
        if (source.protocol !== 'https:' || source.username || source.password || source.hash || source.search || source.href.length > 2000 ||
            !source.hostname.includes('.') || /(^|\.)(localhost|local|internal|test|invalid)$/.test(source.hostname) ||
            /^\d/.test(source.hostname) || source.hostname.includes(':')) return fail();
    } catch (_) { return fail(); }
    if (value.status === 'available' && date > new Date(now).toISOString().slice(0, 10)) throw Error('A future date can be announced, but cannot be confirmed available yet.');
    return { title, language, region, provider, date, version: value.version, status: value.status,
        source: source.href, confirmed: true, checkedAt: new Date(now).toISOString() };
}
function readLanguageReleases(storage, owner) {
    if (!owner || storage.getItem('streamio-account') !== owner) return [];
    try {
        const raw = storage.getItem(KEY + owner);
        if (!raw || raw.length > 512000) return [];
        const records = JSON.parse(raw);
        if (!Array.isArray(records)) return [];
        return records.slice(0, 100).flatMap((record) => {
            try {
                if (!Number.isFinite(Date.parse(record.checkedAt))) return [];
                const clean = normalizeRelease(record, Date.parse(record.checkedAt));
                return [{ ...clean, checkedAt: record.checkedAt }];
            } catch (_) { return []; }
        });
    } catch (_) { return []; }
}
function saveLanguageReleases(storage, owner, entries) {
    if (!owner || storage.getItem('streamio-account') !== owner) throw Error('Your account changed. Reload before saving.');
    if (entries.length > 100) throw Error('Remove an old confirmation before adding another (100 per account on this browser).');
    storage.setItem(KEY + owner, JSON.stringify(entries));
}
// Official provider UI verified 2026-11-28; no scraping, credentials, or claim of region-wide track coverage.
const OFFICIAL_EXAMPLE = { _id: 'tt2560140', type: 'series', name: 'Attack on Titan' };
function officialLanguageLookup(item) {
    if (!item || !['series', 'anime', 'movie'].includes(item.type) || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 200) return null;
    const direct = item._id === OFFICIAL_EXAMPLE._id && ['series', 'anime'].includes(item.type);
    const href = direct ? 'https://www.crunchyroll.com/series/GR751KNZY/attack-on-titan'
        : `https://www.crunchyroll.com/search?q=${encodeURIComponent(item.name.trim())}`;
    return { title: item.name.trim(), provider: 'Crunchyroll', href, evidenceURL: direct ? href : '', direct };
}
module.exports = { normalizeRelease, readLanguageReleases, saveLanguageReleases, officialLanguageLookup, OFFICIAL_EXAMPLE };
