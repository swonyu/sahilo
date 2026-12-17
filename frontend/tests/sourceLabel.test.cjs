const test = require('node:test');
const assert = require('node:assert/strict');
const { sourceLabel } = require('../src/common/sourceLabel');
test('hides provider names while preserving quality and format labels', () => {
    assert.equal(sourceLabel('Torrentio TB 4K HEVC'), 'Playback 4K HEVC');
    assert.equal(sourceLabel('TorBox Torrents'), 'Cloud library Sources');
    assert.equal(sourceLabel('[TB+] 1080p H.264'), '1080p H.264');
});
test('supports mixed case, fallback and unrelated names', () => {
    assert.equal(sourceLabel('TORBOX torrent'), 'Cloud library Source');
    assert.equal(sourceLabel(null, 'Play'), 'Play');
    assert.equal(sourceLabel('   ', 'Play'), 'Play');
    assert.equal(sourceLabel('Cinemeta'), 'Cinemeta');
    assert.equal(sourceLabel('Torrenting Tales'), 'Torrenting Tales');
});
test('does not modify stream objects, URLs, identifiers, quality or actions', () => {
    const source = Object.freeze({ name: 'Torrentio TB 4K', url: 'https://example.test/torbox/torrent', id: 'torrentio-torbox-torrents', resolution: 2160 });
    const displayed = sourceLabel(source.name);
    assert.equal(displayed, 'Playback 4K');
    assert.equal(source.name, 'Torrentio TB 4K');
    assert.equal(source.url, 'https://example.test/torbox/torrent');
    assert.equal(source.id, 'torrentio-torbox-torrents');
    assert.equal(source.resolution, 2160);
});
