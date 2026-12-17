require('./fixtures/remoteSources.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { illustrationFor } = require('../src/common/artworkFallback');
const { bookCover } = require('../src/routes/Books/booksCovers');
const { guides } = require('../src/routes/StoryCompanion/catalog');
const { canPreview, firstPageImage, MAX_PREVIEW_FILE, MAX_PREVIEW_IMAGE } = require('../src/routes/ReadingTorrents/shelfArtwork');

test('six original illustrations have bounded image dimensions and match their packaged provenance', () => {
    const directory = path.join(__dirname, '../assets/books/illustrations');
    const receipt = JSON.parse(fs.readFileSync(path.join(directory, 'PROVENANCE.json')));
    assert.equal(receipt.assets.length, 6);
    let total = 0;
    for (const asset of receipt.assets) {
        const bytes = fs.readFileSync(path.join(directory, asset.file));
        assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
        assert.equal(bytes.toString('ascii', 8, 16), 'WEBPVP8 ');
        assert.equal(bytes.readUInt16LE(26) & 0x3fff, 512);
        assert.equal(bytes.readUInt16LE(28) & 0x3fff, 512);
        assert.equal(bytes.length, asset.bytes);
        assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), asset.sha256);
        assert.ok(bytes.length < 80000);
        total += bytes.length;
    }
    assert.ok(total < 300000);
});

test('title-dependent fallbacks only select packaged illustrations, including hostile title text', () => {
    const selected = new Set();
    for (const type of ['movie', 'series', 'anime', 'manga', 'book', 'science-fiction', 'constructor']) {
        for (const title of ['A', 'B', 'C', 'D', '<script>', 'https://tracker.invalid/secret', 'كتاب']) {
            const url = illustrationFor(title, type);
            assert.match(url, /^\/books-assets\/illustrations\/(?:cinema|anime-train|botanical|manga-sun|desert|library)\.webp$/);
            assert.equal(url, illustrationFor(title, type));
            selected.add(url);
        }
    }
    assert.equal(selected.size, 6);
    assert.equal(illustrationFor(' Ａ ', 'book'), illustrationFor('a', 'book'));
});

test('Gutenberg edition pictures require exact publisher, edition ID and matching official source URL', () => {
    const book = { providerId: 'gutenberg', id: 'pg-84', sourceUrl: 'https://www.gutenberg.org/ebooks/84' };
    assert.equal(bookCover(book).src, 'https://www.gutenberg.org/cache/epub/84/pg84.cover.medium.jpg');
    for (const mutation of [{ id: 'pg-0' }, { id: 'pg-../84' }, { sourceUrl: 'https://www.gutenberg.org/ebooks/1497' },
        { sourceUrl: 'https://evil.invalid/ebooks/84' }, { sourceUrl: 'https://www.gutenberg.org/ebooks/84?secret=x' }, { providerId: 'unknown' }]) {
        assert.equal(bookCover({ ...book, ...mutation }), null);
    }
});

test('every Story Companion poster is keyed to its reviewed catalogue identity and retains provenance', () => {
    for (const guide of guides) {
        assert.equal(new URL(guide.artwork.src).hostname, 'images.metahub.space');
        assert.ok(guide.artwork.src.includes('/' + guide.ids[0] + '/'));
        assert.equal(new URL(guide.artwork.source).hostname, 'v3-cinemeta.strem.io');
    }
    assert.match(guides.find((guide) => guide.id === 'starwars').artwork.label, /A New Hope/);
});

test('manga placeholders use safe text and title-stable local illustration classes', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../gateway/manga/app.js'), 'utf8');
    const fn = source.slice(source.indexOf('  function coverPlaceholder('), source.indexOf('  async function flushCovers('));
    const context = { el: (tag, props, ...children) => ({ tag, props, children }) };
    const placeholder = vm.runInNewContext(fn + '\ncoverPlaceholder;', context);
    const title = '<img src=x onerror=alert(1)>';
    const item = placeholder({ title });
    assert.match(item.props.class, /^cover-placeholder cover-illustration-[012]$/);
    assert.equal(item.children[0].props.text, title);
    assert.equal(item.children[2].props.text, 'Illustrated placeholder');
    assert.equal(item.props.class, placeholder({ title }).props.class);
});

test('local first-page previews use the existing reader and always close it without changing the file', async () => {
    const file = { name: 'owned.cbz', size: 20 }, blob = new Blob(['owned file']);
    const image = new Blob(['owned image'], { type: 'image/png' });
    let closed = 0, pages = [];
    const result = await firstPageImage(file, blob, new AbortController().signal, async (input, data) => {
        assert.equal(input, file); assert.equal(data, blob);
        return { page: async (n) => { pages.push(n); return { image }; }, close: async () => { closed++; } };
    });
    assert.equal(result, image); assert.deepEqual(pages, [0]); assert.equal(closed, 1);
    await assert.rejects(firstPageImage(file, blob, new AbortController().signal, async () => ({
        page: async () => { throw Error('bad archive'); }, close: async () => { closed++; },
    })), /bad archive/);
    assert.equal(closed, 2);
});

test('preview size, format, cancellation and image limits retain illustrated placeholders', async () => {
    const noOpen = async () => { assert.fail('Unsupported previews must not open archives'); };
    for (const name of ['title.pdf', 'title.cbr', 'title.exe']) assert.equal(canPreview({ name, size: 100 }), false);
    assert.equal(canPreview({ name: 'title.epub', size: MAX_PREVIEW_FILE + 1 }), false);
    assert.equal(await firstPageImage({ name: 'title.pdf', size: 100 }, new Blob(['x']), new AbortController().signal, noOpen), null);
    const file = { name: 'title.epub', size: 100 }, aborted = new AbortController(); aborted.abort();
    await assert.rejects(firstPageImage(file, new Blob(['x']), aborted.signal, noOpen), { name: 'AbortError' });
    for (const image of [new Blob(['<svg/>'], { type: 'image/svg+xml' }), new Blob([new Uint8Array(MAX_PREVIEW_IMAGE + 1)], { type: 'image/jpeg' }), null]) {
        let closed = false;
        assert.equal(await firstPageImage(file, new Blob(['x']), new AbortController().signal, async () => ({ page: async () => ({ image }), close: async () => { closed = true; } })), null);
        assert.equal(closed, true);
    }
});
