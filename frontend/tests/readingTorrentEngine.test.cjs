const test = require('node:test');
const assert = require('node:assert/strict');
const { listFiles, receive } = require('../src/routes/ReadingTorrents/transfer');

test('reading torrents can use this Mac without forwarding site cookies or arbitrary endpoints', async t => {
    const hash = 'a'.repeat(40), payload = Buffer.from('%PDF-1.4\nfixture'), calls = [];
    t.mock.method(global, 'fetch', async (url, options) => {
        calls.push(url);
        assert.equal(options.credentials, 'omit');
        assert.equal(options.redirect, 'error');
        if (url.endsWith('/create')) return Response.json({ infoHash: hash, files: [{ name: 'volume.pdf', length: payload.length }] });
        assert.equal(url, 'http://127.0.0.1:11470/' + hash + '/0');
        return new Response(payload);
    });
    const signal = new AbortController().signal;
    const [file] = await listFiles('magnet:?xt=urn:btih:' + hash, signal, 'http://127.0.0.1:11470');
    assert.equal(file.engineBase, 'http://127.0.0.1:11470');
    assert.deepEqual(Buffer.from(await (await receive(file, signal, () => {})).arrayBuffer()), payload);
    assert.equal(calls.length, 2);
    for (const base of ['https://example.com', 'http://127.0.0.1:11471', 'http://user@127.0.0.1:11470']) {
        await assert.rejects(listFiles('magnet:?xt=urn:btih:' + hash, signal, base), /not supported/);
    }
    await assert.rejects(receive({ ...file, hash: '../account' }, signal, () => {}), /Invalid torrent/);
    assert.equal(calls.length, 2);
});
