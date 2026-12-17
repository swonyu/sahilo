// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBrowseSourceIdentity } = require('../src/common/browseSourceIdentity');
test('configured variants keep distinct stable opaque source identities', () => {
    const identify = createBrowseSourceIdentity();
    const first = { transportUrl: 'https://provider.invalid/private-config-a/manifest.json', manifest: { id: 'same.provider' } };
    const second = { transportUrl: 'https://provider.invalid/private-config-b/manifest.json', manifest: { id: 'same.provider' } };
    const a = identify(first), b = identify(second);
    assert.notEqual(a, b);
    assert.equal(identify({ ...first, manifest: { ...first.manifest } }), a);
    assert.match(a, /^source-[0-9]+$/);
    assert.doesNotMatch(a + b, /https|private|provider/);
});
test('bounded eviction never reuses a key for a different or revisited configuration', () => {
    const identify = createBrowseSourceIdentity(2);
    const addon = value => ({ transportUrl: 'https://source.invalid/' + value });
    const original = identify(addon('a'));
    identify(addon('b')); identify(addon('c'));
    assert.notEqual(identify(addon('a')), original);
});
test('missing transport metadata cannot merge two distinct descriptor objects', () => {
    const identify = createBrowseSourceIdentity(), a = {}, b = {};
    assert.equal(identify(a), identify(a));
    assert.notEqual(identify(a), identify(b));
    assert.equal(identify(null), 'unscoped');
});
