// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Opaque per-session source IDs distinguish configured variants without putting
// private manifest URLs, their hashes, or account settings into DOM attributes.
const createBrowseSourceIdentity = (limit = 256) => {
    const sources = new Map();
    const objects = new WeakMap();
    let sequence = 0;
    const next = () => 'source-' + (++sequence);
    return (addon) => {
        if (!addon || typeof addon !== 'object') return 'unscoped';
        const url = addon.transportUrl;
        if (typeof url !== 'string' || !url || url.length > 8192) {
            if (!objects.has(addon)) objects.set(addon, next());
            return objects.get(addon);
        }
        if (sources.has(url)) {
            const id = sources.get(url);
            sources.delete(url); sources.set(url, id);
            return id;
        }
        const id = next();
        sources.set(url, id);
        while (sources.size > Math.max(1, limit)) sources.delete(sources.keys().next().value);
        return id;
    };
};
const getBrowseSourceKey = createBrowseSourceIdentity();
module.exports = { createBrowseSourceIdentity, getBrowseSourceKey };
