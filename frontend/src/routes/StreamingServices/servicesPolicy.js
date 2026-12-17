// Streamio Services additions, 2026. GPL-2.0; see frontend/LICENSE.md.

const { matchRoutes } = require('react-router-dom');
const { US_INTEREST_Q3_2026 } = require('./servicesRanking');

// These are label aliases, not availability data or a ranking. Only catalog names
// are inspected; addon names, URLs, title names and genres cannot establish a match.
const SERVICES = [
    { id: 'apple-tv', name: 'Apple TV', aliases: ['apple tv+', 'apple tv plus', 'apple tv'] },
    { id: 'crunchyroll', name: 'Crunchyroll', aliases: ['crunchyroll'] },
    { id: 'disney-plus', name: 'Disney+', aliases: ['disney+', 'disney plus'] },
    { id: 'hbo', name: 'HBO', aliases: ['hbo'] },
    { id: 'hbo-max', name: 'HBO Max', aliases: ['hbo max', 'max'] },
    { id: 'hulu', name: 'Hulu', aliases: ['hulu'] },
    { id: 'mubi', name: 'MUBI', aliases: ['mubi'] },
    { id: 'netflix', name: 'Netflix', aliases: ['netflix'] },
    { id: 'paramount-plus', name: 'Paramount+', aliases: ['paramount+', 'paramount plus'] },
    { id: 'peacock', name: 'Peacock', aliases: ['peacock'] },
    { id: 'peacock-premium', name: 'Peacock Premium', aliases: ['peacock premium'] },
    { id: 'prime-video', name: 'Prime Video', aliases: ['amazon prime video', 'prime video', 'amazon prime'] },
    { id: 'shahid', name: 'Shahid', aliases: ['shahid', 'شاهد'] },
    { id: 'starz', name: 'STARZ', aliases: ['starz'] },
    { id: 'starzplay', name: 'STARZPLAY', aliases: ['starzplay', 'starz play', 'starz-play'] },
];
const QUALIFIERS = new Set(['movie', 'movies', 'series', 'tv', 'shows', 'popular', 'popularity', 'trending', 'new', 'latest', 'releases', 'recent', 'recently', 'added', 'catalog', 'catalogue', 'catalogs', 'catalogues', 'originals', 'all', 'top', 'rated', 'featured', 'أفلام', 'افلام', 'مسلسلات', 'الأفلام', 'المسلسلات']);
const hasControl = (value) => Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
const normalizeType = (type) => type === 'movie' || type === 'series' ? type : 'all';
const compareLabels = (a, b) => a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true });

const safeLabel = (value) => {
    if (typeof value !== 'string' || value.length > 200 || (hasControl(value) || /[\u202a-\u202e\u2066-\u2069]/u.test(value))) return null;
    const label = value.trim();
    // Provenance is a display name only. Do not surface URL/configuration values.
    if (!label || /https?:|:\/\/|www\.|(?:token|api.?key|password|secret|authorization)\s*[=:]/i.test(label)) return null;
    return label;
};
const normalizeName = (name) => name.toLowerCase().normalize('NFKC').replace(/[|:()[\]–—_-]+/gu, ' ').replace(/\s+/g, ' ').trim();
const getService = (name) => {
    const label = safeLabel(name);
    if (!label) return null;
    const normalized = normalizeName(label);
    const matches = SERVICES.filter((service) => service.aliases.some((alias) => {
        const normalizedAlias = normalizeName(alias);
        const start = normalized.indexOf(normalizedAlias);
        if (start < 0) return false;
        const before = normalized.slice(0, start);
        const after = normalized.slice(start + normalizedAlias.length);
        if ((before && !before.endsWith(' ')) || (after && !after.startsWith(' '))) return false;
        const rest = `${before} ${after}`.trim();
        return !rest || rest.split(/\s+/).every((word) => QUALIFIERS.has(word));
    }));
    return matches.length === 1 ? matches[0] : null;
};

const validTransport = (value) => {
    if (typeof value !== 'string' || value.length > 8192 || (hasControl(value) || /\s/u.test(value))) return false;
    try {
        const url = new URL(value);
        return ['https:', 'http:'].includes(url.protocol) && !!url.hostname && !url.username && !url.password && !url.hash;
    } catch (_) { return false; }
};
const requiresExtra = (catalog) => {
    if (Array.isArray(catalog.extraRequired) && catalog.extraRequired.length) return true;
    if (catalog.extraRequired !== undefined && catalog.extraRequired !== null && !Array.isArray(catalog.extraRequired)) return true;
    if (catalog.extra !== undefined && catalog.extra !== null && !Array.isArray(catalog.extra)) return true;
    return Array.isArray(catalog.extra) && catalog.extra.some((extra) => !extra || typeof extra !== 'object' || extra.isRequired === true);
};
const DISCOVER_ROUTES = [{ path: '/discover/:transportUrl?/:type?/:catalogId?' }];
const catalogPath = (transportUrl, type, id) => {
    try {
        const path = `/discover/${encodeURIComponent(transportUrl)}/${encodeURIComponent(type)}/${encodeURIComponent(id)}`;
        // Encoding alone is insufficient: the installed router can decode a literal
        // percent-encoded slash a second time. Never link to an altered resource.
        const params = matchRoutes(DISCOVER_ROUTES, path)?.[0]?.params;
        return params?.transportUrl === transportUrl && params?.type === type && params?.catalogId === id ? path : null;
    } catch (_) { return null; }
};

const getServiceCatalogIndex = (addons, selectedType = 'all', order = 'az') => {
    const type = normalizeType(selectedType);
    if (!Array.isArray(addons)) return { groups: [], hasUnsupportedRoutes: false };
    let hasUnsupportedRoutes = false;
    const groups = new Map();
    const seen = new Set();
    for (const addon of addons) {
        if (!addon || addon.installed === false || !validTransport(addon.transportUrl) || !Array.isArray(addon.manifest?.catalogs)) continue;
        const source = safeLabel(addon.manifest.name);
        for (const catalog of addon.manifest.catalogs) {
            if (!catalog || !['movie', 'series'].includes(catalog.type) || (type !== 'all' && type !== catalog.type)) continue;
            if (typeof catalog.id !== 'string' || !catalog.id.trim() || catalog.id.length > 500 || hasControl(catalog.id) || requiresExtra(catalog)) continue;
            const service = getService(catalog.name);
            if (!service) continue;
            const path = catalogPath(addon.transportUrl, catalog.type, catalog.id);
            if (!path) {
                hasUnsupportedRoutes = true;
                continue;
            }
            if (seen.has(path)) continue;
            seen.add(path);
            if (!groups.has(service.id)) groups.set(service.id, { id: service.id, name: service.name, catalogs: [] });
            groups.get(service.id).catalogs.push({ path, name: safeLabel(catalog.name), type: catalog.type, source });
        }
    }
    const sortedGroups = Array.from(groups.values()).sort((a, b) => {
        if (order === 'us-interest') {
            const difference = (US_INTEREST_Q3_2026[b.id] || 0) - (US_INTEREST_Q3_2026[a.id] || 0);
            if (difference) return difference;
        }
        return compareLabels(a.name, b.name);
    }).map((group) => ({
        ...group,
        catalogs: group.catalogs.sort((a, b) => compareLabels(a.name, b.name) || compareLabels(a.type, b.type) || compareLabels(a.source || '', b.source || '')),
    }));
    return { groups: sortedGroups, hasUnsupportedRoutes };
};
const getServiceCatalogs = (...args) => getServiceCatalogIndex(...args).groups;

module.exports = { getService, getServiceCatalogs, getServiceCatalogIndex, normalizeType, safeLabel,
    validTransport, requiresExtra, catalogPath };
