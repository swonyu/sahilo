const test = require('node:test');
const assert = require('node:assert/strict');
const { createBrowseMemoryKey, createBrowseMemoryStore, scrollTarget } = require('../src/common/browseMemory');

test('account, full route, and history entry are separate identities', () => {
    const key = (account, entry, query) => createBrowseMemoryKey(account, JSON.stringify([entry, '/search', query]));
    assert.notEqual(key('one', 'a', '?q=movie'), key('two', 'a', '?q=movie'));
    assert.notEqual(key('one', 'a', '?q=movie'), key('one', 'b', '?q=movie'));
    assert.notEqual(key('one', 'a', '?q=movie'), key('one', 'a', '?q=book'));
    assert.equal(createBrowseMemoryKey(null, 'route'), null);
    assert.equal(createBrowseMemoryKey('', 'route'), null);
    assert.equal(createBrowseMemoryKey('one', ''), null);
    assert.equal(createBrowseMemoryKey('one', 'x'.repeat(8193)), null);
    assert.notEqual(createBrowseMemoryKey('a:b', 'c'), createBrowseMemoryKey('a', 'b:c'));
});

test('bounded memory evicts least recently used entries without extending expiry on reads', () => {
    let time = 0;
    const store = createBrowseMemoryStore({ limit: 2, maxAge: 100, now: () => time });
    store.set('a', { top: 10 }); store.set('b', { top: 20 });
    assert.equal(store.get('a').top, 10);
    store.set('c', { top: 30 });
    assert.equal(store.get('b'), null);
    time = 99; assert.equal(store.get('a').top, 10);
    time = 100; assert.equal(store.get('a'), null);
    assert.equal(store.get('c'), null);
});

test('snapshots are copied, finite and bounded; no DOM objects survive', () => {
    const store = createBrowseMemoryStore();
    const input = { top: -50, left: -120, focusKey: 'card', node: { private: 'ignored' }, horizontal: [{ key: 'row', left: 40 }] };
    store.set('a', input); input.horizontal[0].left = 500;
    assert.deepEqual(store.get('a'), { top: 0, left: -120, focusKey: 'card', horizontal: [{ key: 'row', left: 40 }] });
    const read = store.get('a'); read.horizontal[0].left = 900;
    assert.equal(store.get('a').horizontal[0].left, 40);
    store.set('a', { top: Infinity, left: NaN, focusKey: {}, horizontal: Array.from({ length: 100 }, (_, i) => ({ key: String(i), left: i })) });
    assert.equal(store.get('a').top, 0);
    assert.equal(store.get('a').left, 0);
    assert.equal(store.get('a').focusKey, null);
    assert.equal(store.get('a').horizontal.length, 24);
    store.clear(); assert.equal(store.get('a'), null);
});

test('layout targets distinguish a temporary shortage from an available offset, including RTL', () => {
    assert.deepEqual(scrollTarget(900, 500, 300), { value: 200, available: false });
    assert.deepEqual(scrollTarget(900, 1800, 300), { value: 900, available: true });
    assert.deepEqual(scrollTarget(20, 100, 400), { value: 0, available: false });
    assert.deepEqual(scrollTarget(-90, 500, 300, true), { value: -90, available: true });
    assert.deepEqual(scrollTarget(-900, 500, 300, true), { value: -200, available: false });
    assert.deepEqual(scrollTarget(NaN, Infinity, 300), { value: 0, available: true });
});
