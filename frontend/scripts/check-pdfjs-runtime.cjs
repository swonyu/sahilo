#!/usr/bin/env node
// Validate the ignored reader dependency without executing its JavaScript or using the network.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const PIN = Object.freeze(require('./pdfjs-runtime-pin.json'));
const PROVENANCE_KEYS = ['package', 'version', 'license', 'url', 'integrity'];
const FRONTEND = path.resolve(__dirname, '..');

function regularFile(filename) {
    const stat = fs.lstatSync(filename);
    if (!stat.isFile() || stat.size === 0) throw new Error(`Expected a nonempty regular file: ${filename}`);
    return fs.readFileSync(filename);
}

function runtimeManifest(root) {
    const names = [];
    function walk(relative) {
        const directory = path.join(root, relative);
        if (!fs.lstatSync(directory).isDirectory()) throw new Error(`Expected a real directory: ${directory}`);
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const name = relative ? `${relative}/${entry.name}` : entry.name;
            if (entry.isDirectory()) walk(name);
            else if (name !== 'PROVENANCE.json') names.push(name);
        }
    }
    walk('');
    // ASCII path ordering, not locale-dependent ordering. The Python materializer uses the same format.
    const manifest = names.sort().map((name) => {
        const digest = crypto.createHash('sha256').update(regularFile(path.join(root, name))).digest('hex');
        return `${digest}  ${name}\n`;
    }).join('');
    return { fileCount: names.length, manifestSha256: crypto.createHash('sha256').update(manifest).digest('hex') };
}

function checkRuntime(root, expected = PIN) {
    for (let ancestor = path.dirname(path.resolve(root)); ; ancestor = path.dirname(ancestor)) {
        if (fs.existsSync(ancestor) && !fs.lstatSync(ancestor).isDirectory()) {
            throw new Error(`PDF.js asset ancestors must be real directories: ${ancestor}`);
        }
        if (ancestor === path.dirname(ancestor)) break;
    }
    if (!fs.existsSync(root)) throw new Error(`PDF.js runtime is missing: ${root}`);
    if (!fs.lstatSync(root).isDirectory()) throw new Error(`PDF.js runtime must be a real directory: ${root}`);
    let provenance;
    try { provenance = JSON.parse(regularFile(path.join(root, 'PROVENANCE.json')).toString('utf8')); }
    catch (error) { throw new Error(`Cannot read PDF.js PROVENANCE.json: ${error.message}`); }
    for (const key of PROVENANCE_KEYS) {
        if (provenance?.[key] !== expected[key]) throw new Error(`PDF.js provenance ${key} must equal ${JSON.stringify(expected[key])}`);
    }
    if (expected.patchFile) {
        if (expected.patchFile !== 'pdfjs-runtime-patch.json') throw new Error('Unexpected PDF.js patch filename');
        const patchHash = crypto.createHash('sha256').update(regularFile(path.join(__dirname, expected.patchFile))).digest('hex');
        if (patchHash !== expected.patchSha256 || provenance.patchSha256 !== patchHash || provenance.patchFile !== expected.patchFile) {
            throw new Error('PDF.js reviewed patch provenance or checksum mismatch');
        }
    }
    // Check the entry points first for a useful missing/empty-file diagnostic. The manifest covers every
    // CMap, standard font, WASM/fallback file and license too, not merely one example per directory.
    for (const name of ['pdf.mjs', 'pdf.worker.mjs', 'LICENSE']) regularFile(path.join(root, name));
    for (const name of ['cmaps', 'standard_fonts', 'wasm']) {
        if (!fs.lstatSync(path.join(root, name)).isDirectory()) throw new Error(`PDF.js ${name} must be a real directory`);
    }
    const actual = runtimeManifest(root);
    if (actual.fileCount !== expected.fileCount || actual.manifestSha256 !== expected.manifestSha256) {
        throw new Error(`PDF.js runtime is incomplete or differs from pinned ${expected.version} (${actual.fileCount}/${expected.fileCount} payload files; content checksum mismatch)`);
    }
    return actual;
}

function checkPreparationInventory(root, inventory = require('./pdfjs-runtime-assets.json'), expected = PIN) {
    if (inventory.version !== expected.manifestSha256 || inventory.files?.length !== expected.fileCount) throw new Error('PDF preparation inventory version/count mismatch');
    const names = new Set();
    for (const asset of inventory.files) {
        if (!/^(?:[a-zA-Z0-9_.-]+|(?:cmaps|standard_fonts|wasm)\/[a-zA-Z0-9_.-]+)$/.test(asset.path) || asset.path.includes('..') || names.has(asset.path)) throw new Error('Invalid PDF preparation asset path');
        names.add(asset.path);
        const bytes = regularFile(path.join(root, asset.path));
        const digest = crypto.createHash('sha256').update(bytes).digest();
        if (asset.bytes !== bytes.length || asset.integrity !== `sha256-${digest.toString('base64')}`) throw new Error('PDF preparation asset integrity mismatch');
    }
    // The pin sorts by path, not digest. Sort entries before composing its ledger.
    const ledger = inventory.files.slice().sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
        .map(asset => `${Buffer.from(asset.integrity.slice(7), 'base64').toString('hex')}  ${asset.path}\n`).join('');
    if (crypto.createHash('sha256').update(ledger).digest('hex') !== expected.manifestSha256) throw new Error('PDF preparation inventory checksum mismatch');
}

if (require.main === module) {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length === 1 && args[0] !== '--output')) {
        console.error('Usage: node scripts/check-pdfjs-runtime.cjs [--output]');
        process.exitCode = 1;
    } else {
        const output = args[0] === '--output';
        const root = path.join(FRONTEND, output ? 'build/books-assets/pdfjs' : 'assets/books/pdfjs');
        try {
            const result = checkRuntime(root);
            checkPreparationInventory(root);
            if (output) checkRuntime(path.join(FRONTEND, `build/books-assets/pdfjs-${PIN.manifestSha256}`));
            console.log(`PDF.js ${PIN.version} ${output ? 'build output' : 'source'} verified (${result.fileCount} payload files).`);
        } catch (error) {
            console.error(`PDF.js ${output ? 'build output' : 'source'} check failed: ${error.message}\nFrom frontend/, run: python3 scripts/materialize-pdfjs.py\nThen rerun the build. Do not publish output from a failed build.`);
            process.exitCode = 1;
        }
    }
}

module.exports = { PIN, checkRuntime, runtimeManifest, checkPreparationInventory };
