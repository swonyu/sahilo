// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Presentation only: a manifest declaration is not a successful content check.
const labels = Object.freeze({
    catalog: 'Catalogues',
    meta: 'Title information',
    stream: 'Playback sources',
    subtitles: 'Subtitles',
    addon_catalog: 'Add-on directory',
    player: 'Player events',
    library: 'Library events',
});

function addonCapabilities(resources, addonId) {
    const names = new Set((Array.isArray(resources) ? resources : []).map((resource) =>
        typeof resource === 'string' ? resource : resource?.name));
    return Object.entries(labels).filter(([id]) => names.has(id)).map(([id, label]) => ({
        id, label: id === 'stream' && addonId === 'org.stremio.watchhub' ? 'Where to watch' : label,
    }));
}

function matchesAddonSearch(manifest, query) {
    const terms = String(query || '').trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const fields = [manifest?.name, manifest?.description, ...(Array.isArray(manifest?.types) ? manifest.types : []),
        ...addonCapabilities(manifest?.resources, manifest?.id).map(({ label }) => label)]
        .filter((value) => typeof value === 'string').join(' ').toLocaleLowerCase();
    return terms.every((term) => fields.includes(term));
}

// Keep an existing configuration when a recommendation represents the same source.
// Do not strip query strings or guess whether a configured URL is public.
function findInstalledAddon(option, addons) {
    if (!option || !Array.isArray(addons)) return null;
    const canonicalUrl = (value) => {
        try {
            const parsed = new URL(value);
            return ['https:', 'http:'].includes(parsed.protocol) ? parsed.href : null;
        } catch (_) { return null; }
    };
    const url = canonicalUrl(option.transportUrl);
    return addons.find((addon) => addon?.installed !== false && canonicalUrl(addon?.transportUrl) &&
        ((option.id && addon.manifest?.id === option.id) || (url && canonicalUrl(addon.transportUrl) === url))) || null;
}

// Scoped English interface copy; content and provider languages stay unchanged.
const addonCopy = Object.freeze({
    capabilityNotice: 'Capabilities are declared by each provider; title availability varies.',
    emptySearch: 'No add-ons match your search. Try a name or capability.',
    privateShare: 'Sharing is unavailable for this add-on. Its link may include private account settings.',
});

module.exports = { addonCapabilities, matchesAddonSearch, findInstalledAddon, addonCopy };
