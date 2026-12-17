const test = require('node:test');
const assert = require('node:assert/strict');
const { validClassicBook, validShelves, validClassicPage, validClassicAudio, createClassicProgress } = require('../src/routes/Books/booksClassics');
const { validBrowsePayload } = require('../src/routes/Books/booksBrowse');
test('synthetic reader sections, real catalogue pages, shelf rankings and audiobook payloads pass the browser contract', async () => {
    const { CLASSIC_BOOKS, publicClassic, classicShelves, createClassicReader } = await import('./fixtures/books.mjs');
    const { createBookCatalogue } = await import('../../gateway/integrations/books-catalogue.mjs');
    assert.equal(CLASSIC_BOOKS.length, 31);
    assert.equal(validShelves(classicShelves()), true);
    const catalogue = createBookCatalogue();
    for (const input of [{}, { page: '2' }, { format: 'audio' }, { q: 'Plato', field: 'author' }]) assert.equal(validBrowsePayload(catalogue.browse(input)), true);
    const reader = createClassicReader();
    for (const book of CLASSIC_BOOKS) {
        const dto = publicClassic(book); assert.equal(validClassicBook(dto), true, book.id);
        assert.equal(validClassicPage(reader.text(book.id), dto, 1), true);
        assert.equal(validClassicPage({ ...reader.text(book.id), editionVersion: 'f'.repeat(64) }, dto, 1), false);
        assert.equal(validClassicBook({ ...dto, readUrl: 'https://evil.test' }), false);
        if (book.audio) {
            const audio = { ...book.audio, id: book.id, editionVersion: book.editionVersion };
            assert.equal(validClassicAudio(audio, dto), true, book.id);
            assert.equal(validClassicAudio({ ...audio, tracks: [{ ...audio.tracks[0], url: 'https://archive.org.evil.test/file.mp3' }] }, dto), false);
        }
    }
});
test('text and audio progress separate accounts, editions and modes, with bounded history and no title storage', () => {
    const values = new Map(), owner = 'a'.repeat(64), other = 'b'.repeat(64), edition = 'c'.repeat(64); let current = owner;
    const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
    const store = createClassicProgress({ storage, owner, currentOwner: () => current });
    store.save(edition, 'text', 4, 120); store.save(edition, 'audio', 2, 37);
    assert.equal(store.load(edition, 'text').index, 4); assert.equal(store.load(edition, 'audio').position, 37);
    store.save(edition, 'text', 1, 0); assert.equal(store.load(edition, 'text').index, 1);
    current = other; assert.throws(() => store.save(edition, 'text', 1, 3), /account_changed/);
    assert.equal(createClassicProgress({ storage, owner: other, currentOwner: () => other }).load(edition, 'text'), null);
    current = owner;
    for (let i = 1; i <= 110; i++) store.save(i.toString(16).padStart(64, '0'), 'text', 0, 0);
    assert.equal(JSON.parse([...values.values()][0]).length, 100); assert.ok([...values.values()][0].length < 65536);
    for (const position of [-1, Infinity, NaN, 1000001]) assert.throws(() => store.save(edition, 'audio', 1, position));
    assert.throws(() => store.save(edition, 'text', 10000, 0));
});
test('denied storage and oversized or poisoned progress do not claim successful saves', () => {
    const owner = 'a'.repeat(64);
    for (const raw of ['x'.repeat(65537), '{}', '[{"owner":"other"}]']) {
        const store = createClassicProgress({ storage: { getItem: () => raw }, owner, currentOwner: () => owner });
        assert.throws(() => store.load('c'.repeat(64), 'text'));
    }
    const store = createClassicProgress({ storage: { getItem: () => null, setItem() { throw Error('quota'); } }, owner, currentOwner: () => owner });
    assert.throws(() => store.save('c'.repeat(64), 'audio', 0, 12), /quota/);
});
