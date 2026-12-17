const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { createWebApp } = require('./http_server');
const { precompress } = require('./precompress.cjs');

test('static delivery negotiates compressed variants without breaking identity, HEAD or ranges', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'streamio-static-'));
    const source = 'console.log("compression-regression");'.repeat(100);
    await fs.writeFile(path.join(directory, 'main.js'), source);
    await fs.writeFile(path.join(directory, 'main.css'), 'body{color:red}');
    await fs.writeFile(path.join(directory, 'core.wasm'), Buffer.from([0, 97, 115, 109]));
    await fs.writeFile(path.join(directory, 'service-worker.js'), 'old-worker');
    precompress(directory);
    await assert.rejects(fs.access(path.join(directory, 'service-worker.js.br')));
    await assert.rejects(fs.access(path.join(directory, 'service-worker.js.gz')));
    const server = createWebApp(directory).listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const request = (url, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
        http.get({ hostname: '127.0.0.1', port: server.address().port, path: url, headers, method }, response => {
            const chunks = [];
            response.on('data', chunk => chunks.push(chunk));
            response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
        }).on('error', reject);
    });
    try {
        for (const [accept, encoding] of [['br, gzip', 'br'], ['gzip', 'gzip'], ['br;q=0, gzip', 'gzip'], ['br;q=0, gzip;q=0', null], ['identity', null]]) {
            const response = await request('/main.js?v=1', { 'accept-encoding': accept });
            assert.equal(response.status, 200);
            assert.equal(response.headers['content-encoding'] || null, encoding);
            assert.match(response.headers['content-type'], /javascript/);
            assert.match(response.headers.vary, /Accept-Encoding/);
            const decoded = encoding === 'br' ? zlib.brotliDecompressSync(response.body) : encoding === 'gzip' ? zlib.gunzipSync(response.body) : response.body;
            assert.equal(decoded.toString(), source);
        }
        const head = await request('/main.js', { 'accept-encoding': 'br' }, 'HEAD');
        assert.equal(head.headers['content-encoding'], 'br');
        assert.equal(head.body.length, 0);
        assert.equal(Number(head.headers['content-length']), (await fs.stat(path.join(directory, 'main.js.br'))).size);
        const range = await request('/main.js', { 'accept-encoding': 'br', range: 'bytes=0-6' });
        assert.equal(range.status, 206);
        assert.equal(range.headers['content-encoding'], undefined);
        assert.equal(range.body.toString(), source.slice(0, 7));
        for (const [filename, mime] of [['main.css', /text\/css/], ['core.wasm', /application\/wasm/]]) {
            assert.match((await request('/' + filename, { 'accept-encoding': 'br' })).headers['content-type'], mime);
        }
        for (const filename of ['/missing.js', '/..%2foutside.js', '/%2e%2e/outside.js']) {
            const missing = await request(filename, { 'accept-encoding': 'br' });
            assert.ok([400, 403, 404].includes(missing.status));
            assert.equal(missing.headers['content-encoding'], undefined);
        }
    } finally {
        await new Promise(resolve => server.close(resolve));
        await fs.rm(directory, { recursive: true });
    }
});
