// Streamio Home catalogue preview additions, 2026. GPL-2.0; see frontend/LICENSE.md.

const CATALOG_PREVIEW_BATCH = 6;

// A prefix keeps the core's provider catalogue indices intact. Empty rows do not
// consume a preview slot, but they must not be filtered out before LoadRange.
const catalogPreview = (catalogs, limit = CATALOG_PREVIEW_BATCH) => {
    const values = Array.isArray(catalogs) ? catalogs : [];
    let total = 0;
    let end = 0;
    for (let index = 0; index < values.length; index += 1) {
        const content = values[index]?.content;
        if (content?.type === 'Err' && (content.content === 'EmptyContent' || content.content?.type === 'EmptyContent')) continue;
        total += 1;
        if (total <= limit) end = index + 1;
    }
    return {
        catalogs: total <= limit ? values : values.slice(0, end),
        shown: Math.min(total, limit),
        total,
        hasMore: total > limit,
    };
};

module.exports = { CATALOG_PREVIEW_BATCH, catalogPreview };
