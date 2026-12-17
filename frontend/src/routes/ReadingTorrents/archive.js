// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
import { BlobReader, ZipReader } from '@zip.js/zip.js';

const imageTypes = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif' };
const imageType = (name) => imageTypes[name.split('.').pop().toLowerCase()];
const xml = (text) => {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('This EPUB contains an invalid document.');
    return doc;
};
const elements = (node, name) => Array.from(node.getElementsByTagNameNS('*', name));
function relativePath(base, href) {
    const url = new URL(href, new URL(base, 'https://archive.invalid/'));
    return url.origin === 'https://archive.invalid' ? decodeURIComponent(url.pathname.slice(1)) : null;
}
async function extract(entry, max, signal) {
    if (!entry || entry.encrypted || entry.uncompressedSize > max) throw new Error('This archive entry is unavailable or too large to display.');
    const chunks = [];
    let bytes = 0;
    await entry.getData(new WritableStream({ write(chunk) {
        bytes += chunk.length;
        if (bytes > max) throw new Error('This archive entry exceeds the reader limit.');
        chunks.push(chunk);
    } }), { signal, checkSignature: true, useWebWorkers: false, useCompressionStream: true });
    return new Blob(chunks);
}
export async function openArchive(file, blob, signal) {
    const archive = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
    const entries = new Map();
    try {
        let count = 0;
        for await (const entry of archive.getEntriesGenerator()) {
            signal.throwIfAborted();
            if (++count > 10000) throw new Error('This archive has too many entries.');
            if (!entry.directory && !entry.filename.startsWith('__MACOSX/')) entries.set(entry.filename, entry);
        }
        const text = async (name) => (await extract(entries.get(name), 4 * 1024 * 1024, signal)).text();
        const comic = /\.cbz$/i.test(file.name);
        let pages;
        if (comic) {
            pages = Array.from(entries.keys()).filter(imageType).sort(new Intl.Collator('en', { numeric: true }).compare);
        } else {
            const root = elements(xml(await text('META-INF/container.xml')), 'rootfile')[0]?.getAttribute('full-path');
            const pkg = xml(await text(root));
            const items = new Map(elements(pkg, 'item').map((item) => [item.id || item.getAttribute('id'), item]));
            pages = elements(pkg, 'itemref').map((ref) => items.get(ref.getAttribute('idref')))
                .filter((item) => item && /^(application\/xhtml\+xml|text\/html)$/.test(item.getAttribute('media-type')))
                .map((item) => relativePath(root, item.getAttribute('href'))).filter((path) => entries.has(path));
        }
        if (!pages.length) throw new Error('This edition has no readable pages.');
        return { count: pages.length, close: () => archive.close(), async page(index) {
            if (comic) {
                const pic = await extract(entries.get(pages[index]), 32 * 1024 * 1024, signal);
                return { image: pic.slice(0, pic.size, imageType(pages[index])) };
            }
            const chapter = xml(await text(pages[index]));
            const blocks = Array.from(chapter.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,blockquote,pre'))
                .filter((el) => !el.querySelector('p,li,blockquote,pre')).map((el) => el.textContent.trim()).filter(Boolean);
            const firstImage = elements(chapter, 'img')[0]?.getAttribute('src') || elements(chapter, 'image')[0]?.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
            const path = firstImage && relativePath(pages[index], firstImage);
            let image;
            if (path && imageType(path) && entries.has(path)) {
                const pic = await extract(entries.get(path), 32 * 1024 * 1024, signal);
                image = pic.slice(0, pic.size, imageType(path));
            }
            if (!blocks.length && !image) blocks.push(elements(chapter, 'body')[0]?.textContent.trim() || 'This section has no readable text.');
            return { blocks, image };
        } };
    } catch (e) { await archive.close(); throw e; }
}
