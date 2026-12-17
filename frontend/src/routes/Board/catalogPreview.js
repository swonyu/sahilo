// Streamio Home catalogue preview additions, 2026. GPL-2.0; see frontend/LICENSE.md.

const CATALOG_PREVIEW_BATCH = 6;

// Keep the core's provider indices intact for LoadRange. In Cinema an empty
// response still uses its slot so it cannot trigger another provider request.
const catalogPreview = (catalogs, limit = CATALOG_PREVIEW_BATCH, { cinema = false } = {}) => {
    const values = Array.isArray(catalogs) ? catalogs : [];
    // The core also supplies YouTube. Its channel feed is outside the Cinema preset.
    const channelIndex = cinema ? values.findIndex((catalog) => catalog?.type === 'channel'
        && catalog.addon?.manifest?.id === 'com.linvo.stremiochannels') : -1;
    let total = 0;
    let shown = 0;
    let end = 0;
    for (let index = 0; index < values.length; index += 1) {
        if (index === channelIndex) continue;
        const content = values[index]?.content;
        if (content?.type === 'Err' && (content.content === 'EmptyContent' || content.content?.type === 'EmptyContent')) continue;
        total += 1;
        if ((cinema ? index : shown) < limit) {
            shown += 1;
            end = index + 1;
        }
    }
    const preview = !cinema && total <= limit ? values : values.slice(0, end);
    if (channelIndex >= 0 && channelIndex < preview.length) {
        preview[channelIndex] = { ...preview[channelIndex], content: { type: 'Err', content: 'EmptyContent' } };
    }
    return {
        catalogs: preview,
        channelIndex,
        shown,
        total,
        hasMore: total > shown,
    };
};

module.exports = { CATALOG_PREVIEW_BATCH, catalogPreview };
