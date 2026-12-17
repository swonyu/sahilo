const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function precompress(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const filename = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            // PDF.js is an exact pinned payload inventory. Extra compressed
            // siblings would invalidate its integrity gate on fresh starts.
            if (entry.name === 'pdfjs' && path.basename(directory) === 'books-assets') continue;
            precompress(filename);
        }
        else if (/\.(js|css|wasm)$/.test(entry.name) && entry.name !== 'service-worker.js') {
            const source = fs.readFileSync(filename);
            fs.writeFileSync(filename + '.gz', zlib.gzipSync(source, { level: 9 }));
            fs.writeFileSync(filename + '.br', zlib.brotliCompressSync(source, {
                params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 }
            }));
        }
    }
}

if (require.main === module) precompress(path.join(__dirname, 'build'));
module.exports = { precompress };
