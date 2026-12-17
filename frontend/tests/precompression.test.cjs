const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { precompress } = require('../precompress.cjs');

test('precompression preserves pinned PDF payload inventory and service worker while compressing app assets', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'streamio-compress-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const pdf = path.join(root, 'books-assets/pdfjs/wasm');
    fs.mkdirSync(pdf, { recursive: true });
    fs.writeFileSync(path.join(pdf, 'decoder.wasm'), 'pinned runtime');
    fs.writeFileSync(path.join(root, 'main.js'), 'application payload');
    fs.writeFileSync(path.join(root, 'service-worker.js'), 'existing worker');
    precompress(root);
    assert.deepEqual(fs.readdirSync(pdf), ['decoder.wasm']);
    assert.equal(fs.readFileSync(path.join(pdf, 'decoder.wasm'), 'utf8'), 'pinned runtime');
    assert.equal(zlib.gunzipSync(fs.readFileSync(path.join(root, 'main.js.gz'))).toString(), 'application payload');
    assert.equal(zlib.brotliDecompressSync(fs.readFileSync(path.join(root, 'main.js.br'))).toString(), 'application payload');
    assert.equal(fs.existsSync(path.join(root, 'service-worker.js.br')), false);
    assert.equal(fs.existsSync(path.join(root, 'service-worker.js.gz')), false);
});
