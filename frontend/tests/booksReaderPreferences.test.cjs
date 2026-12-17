const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_READER_PREFERENCES: defaults, normalizeReaderPreferences, createReaderPreferences } = require('../src/routes/Books/booksReaderPreferences');
const A = 'a'.repeat(64), B = 'b'.repeat(64);
function fixture() {
    const data = new Map(); let current = A;
    const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
    return { data, storage, setOwner(value) { current = value; }, store(owner) { return createReaderPreferences({ storage, owner, currentOwner: () => current }); } };
}
test('reading preferences round-trip independently for each account without touching bookmarks', () => {
    const h = fixture(), a = h.store(A);
    const changed = { ...defaults, fontSize: 28, theme: 'night' };
    a.save(changed);
    assert.deepEqual(a.load(), changed);
    h.setOwner(B);
    const b = h.store(B);
    assert.deepEqual(b.load(), defaults);
    b.save({ ...defaults, fontSize: 24 });
    assert.throws(() => a.save(defaults));
    assert.throws(() => a.load());
    h.setOwner(A);
    assert.deepEqual(a.load(), changed);
    assert.equal(h.data.size, 2);
    assert.ok([...h.data.keys()].every(key => key.startsWith('streamio-reader-preferences-v1:')));
});
test('invalid preference fields cannot inject CSS or unbounded values', () => {
    for (const value of [null, [], 'night', 1, { fontSize: 100000, theme: 'url(https://bad.invalid)', font: 'evil', lineHeight: -5, width: 10000 }]) {
        assert.deepEqual(normalizeReaderPreferences(value), defaults);
    }
    const result = normalizeReaderPreferences({ ...defaults, history: ['private book'], token: 'do-not-persist' });
    assert.deepEqual(result, defaults);
    assert.equal(Object.hasOwn(result, 'history'), false);
});
test('corrupt and oversized stored preferences fall back without overwriting stored data', () => {
    for (const raw of ['{', 'null', '[]', 'x'.repeat(2049)]) {
        const h = fixture(); h.data.set('streamio-reader-preferences-v1:' + A, raw);
        assert.deepEqual(h.store(A).load(), defaults);
        assert.equal(h.data.get('streamio-reader-preferences-v1:' + A), raw);
    }
});
test('invalid account ownership never reads or writes storage', () => {
    let calls = 0;
    const storage = { getItem() { calls++; }, setItem() { calls++; } };
    for (const owner of ['', 'viewer', A + '\n']) {
        assert.throws(() => createReaderPreferences({ storage, owner, currentOwner: () => owner }).load());
    }
    assert.equal(calls, 0);
});
test('storage write failures are observable so the reader can show a save warning', () => {
    const store = createReaderPreferences({ storage: { getItem: () => null, setItem() { throw Error('quota'); } }, owner: A, currentOwner: () => A });
    assert.deepEqual(store.load(), defaults);
    assert.throws(() => store.save(defaults), /quota/);
});
