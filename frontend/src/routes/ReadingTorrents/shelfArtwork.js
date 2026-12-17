// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const MAX_PREVIEW_FILE = 16 * 1024 * 1024;
const MAX_PREVIEW_IMAGE = 2 * 1024 * 1024;
const canPreview = (file) => /\.(epub|cbz)$/i.test(file?.name || '') && Number.isSafeInteger(file?.size) && file.size > 0 && file.size <= MAX_PREVIEW_FILE;
async function firstPageImage(file, blob, signal, openArchive) {
    if (!canPreview(file) || !blob || blob.size > MAX_PREVIEW_FILE) return null;
    signal.throwIfAborted();
    const archive = await openArchive(file, blob, signal);
    try {
        signal.throwIfAborted();
        const page = await archive.page(0);
        signal.throwIfAborted();
        return page.image?.size > 0 && page.image.size <= MAX_PREVIEW_IMAGE && /^image\/(?:jpeg|png|webp|gif|avif)$/.test(page.image.type) ? page.image : null;
    } finally { await archive.close(); }
}
module.exports = { MAX_PREVIEW_FILE, MAX_PREVIEW_IMAGE, canPreview, firstPageImage };
