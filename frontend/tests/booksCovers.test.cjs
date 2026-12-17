require('./fixtures/remoteSources.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
const { bookCover } = require('../src/routes/Books/booksCovers');
const { booksCopy } = require('../src/routes/Books/booksCopy');

test('only the four bundled, reviewed OBP cover files can be requested', () => {
    for (const id of ['obp-0225', 'obp-0177', 'obp-0104', 'obp-0109']) {
        const art = bookCover({ id, providerId: 'obp' });
        assert.equal(art.src, `/books-assets/covers/${id}.jpg`);
        assert.match(art.credit, /Open Book Publishers/);
        const bytes = fs.readFileSync(`${__dirname}/../assets/books/covers/${id}.jpg`);
        assert.equal(bytes[0], 0xff); assert.equal(bytes[1], 0xd8);
        assert.ok(bytes.length > 10000 && bytes.length < 150000);
    }
    for (const book of [null, {}, { id: '__proto__', providerId: 'obp' }, { id: '../private', providerId: 'obp' }, { id: 'obp-0225', providerId: 'internetarchive' }, { id: 'remote', providerId: 'obp', coverUrl: 'https://arbitrary.invalid/tracker' }]) assert.equal(bookCover(book), null);
});

test('cover credits preserve separate share-alike photo licenses', () => {
    for (const id of ['obp-0104', 'obp-0109']) {
        const artwork = bookCover({ id, providerId: 'obp' });
        assert.equal(artwork.imageLicense, 'https://creativecommons.org/licenses/by-sa/3.0/');
        assert.match(artwork.imageSource, /^https:\/\/commons.wikimedia.org\/wiki\/File:/);
    }
});

function coverHarness() {
    let state = null;
    const react = { createElement: (type, props, ...children) => ({ type, props: props || {}, children }), useState: () => [state, (next) => { state = next; }] };
    const mod = { exports: {} };
    const source = babel.transformSync(fs.readFileSync(require.resolve('../src/routes/Books/BookCover'), 'utf8'), { configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')] }).code;
    vm.runInNewContext(source, { module: mod, require(name) {
        if (name === 'react') return react;
        if (name === 'prop-types') return require('prop-types');
        if (name === './booksClassicsCopy') return require('../src/routes/Books/booksClassicsCopy');
        if (name === './booksCovers') return require('../src/routes/Books/booksCovers');
        if (name === './Books.less') return new Proxy({}, { get: (_, key) => key });
        throw new Error(name);
    } });
    return (book, copy = booksCopy('en')) => mod.exports({ book, copy });
}

test('cover errors switch once to a portrait fallback; a different cover can load', () => {
    const render = coverHarness();
    const book = { id: 'obp-0225', providerId: 'obp', title: 'Before Computers', authors: 'Stephen Robertson' };
    let tree = render(book); let image = tree.children[0];
    assert.equal(image.type, 'img'); assert.equal(image.props.loading, 'lazy');
    assert.equal(image.props.width, 320); assert.equal(image.props.height, 480); assert.equal(image.props.referrerPolicy, 'no-referrer');
    const placeholder = tree.children[1];
    assert.equal(placeholder.props.className, 'cover-fallback');
    assert.equal(placeholder.children[0].children[0], 'Before Computers');
    assert.equal(placeholder.children[2], false);
    image.props.onLoad();
    assert.equal(render(book).children[1], false);
    const other = { ...book, id: 'obp-0177' };
    tree = render(other);
    assert.equal(tree.children[1].props.className, 'cover-fallback');
    tree.children[0].props.onError();
    tree = render(other);
    assert.equal(tree.children[0], false);
    assert.equal(tree.children[1].children[2].children[0], 'Cover unavailable');
    assert.equal(render(book).children[0].type, 'img');
    assert.equal(render({ ...book, providerId: 'internetarchive' }, booksCopy('ar')).children[1].children[2].children[0], 'الغلاف غير متاح');
});

test('shelf sizing is bounded portrait artwork and leaves reader sizing unchanged', () => {
    const css = fs.readFileSync(`${__dirname}/../src/routes/Books/Books.less`, 'utf8');
    assert.match(css, /\.book \{[^}]*max-width: 10rem/);
    assert.match(css, /\.cover \{[^}]*aspect-ratio: 2 \/ 3/);
    assert.match(css, /\.cover img \{[^}]*width: 100%; height: 100%;[^}]*object-fit: contain/);
    assert.match(css, /\.canvas-wrap canvas \{[^}]*max-width: none; height: auto/);
});

test('Open Library covers require a positive integer cover ID and use only the cover catalog', () => {
    const valid = { id: 'ol-OL123W', providerId: 'openlibrary', coverId: 456, title: 'A book', authors: 'An author' };
    assert.equal(bookCover(valid).src, 'https://covers.openlibrary.org/b/id/456-M.jpg?default=false');
    for (const coverId of [null, 0, -1, 1.25, '456', Number.MAX_SAFE_INTEGER + 1, '__proto__']) {
        assert.equal(bookCover({ ...valid, coverId: coverId === null ? null : coverId }), null);
    }
});

test('all bundled cover bytes match the reviewed provenance, with no additional artwork', () => {
    const crypto = require('node:crypto');
    const directory = `${__dirname}/../assets/books/covers`;
    const provenance = JSON.parse(fs.readFileSync(`${directory}/PROVENANCE.json`, 'utf8'));
    assert.equal(provenance.covers.length, 4);
    assert.deepEqual(fs.readdirSync(directory).filter(name => name.endsWith('.jpg')).sort(), provenance.covers.map(art => `${art.id}.jpg`).sort());
    for (const art of provenance.covers) {
        const bytes = fs.readFileSync(`${directory}/${art.id}.jpg`);
        assert.equal(bytes.length, art.cover_bytes);
        assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), art.cover_sha256);
    }
});
