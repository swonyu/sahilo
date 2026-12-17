#!/usr/bin/env node
// Explicit setup only. Verify local build outputs without installing dependencies.
const fs = require('node:fs');
const path = require('node:path');
const { PIN, FRONTEND, validatePin, realDirectory, safePath, verifyArtifactDirectory, regularBytes, sha256 } = require('./check-libass-runtime.cjs');

function privateDirectory(parent, name) {
    const output = safePath(parent, name);
    if (!fs.existsSync(output)) fs.mkdirSync(output, { mode: 0o700 });
    if (!fs.lstatSync(output).isDirectory()) throw new Error('Libass preparation destination must be a directory');
    return output;
}
function syncDirectory(directory) {
    const fd = fs.openSync(directory, fs.constants.O_RDONLY);
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function prepareLibass({ frontend = FRONTEND, pin = PIN, fromDirectory = null } = {}) {
    validatePin(pin); // Pending pins fail before creating directories or accessing the network.
    frontend = realDirectory(frontend);
    const local = privateDirectory(frontend, '.local');
    const vendor = privateDirectory(local, 'vendor');
    // Existing matching files may be reused; stale bytes or symlinks require explicit review.
    for (const item of Object.values(pin.artifacts)) {
        const file = safePath(vendor, item.filename);
        if (fs.existsSync(file)) {
            const bytes = regularBytes(file);
            if (bytes.length !== item.bytes || sha256(bytes) !== item.sha256) throw new Error('Existing libass artifact differs: ' + item.filename);
        }
    }
    if (Object.values(pin.artifacts).every(item => fs.existsSync(path.join(vendor, item.filename)))) {
        verifyArtifactDirectory(vendor, pin);
        return { status: 'verified-existing', files: Object.keys(pin.artifacts).length };
    }
    const staging = fs.mkdtempSync(path.join(local, 'libass-prepare-'));
    fs.chmodSync(staging, 0o700);
    try {
        if (fromDirectory !== null) {
            const source = path.resolve(fromDirectory);
            verifyArtifactDirectory(source, pin);
            for (const item of Object.values(pin.artifacts)) fs.writeFileSync(path.join(staging, item.filename),
                regularBytes(safePath(source, item.filename)), { flag: 'wx', mode: 0o600 });
        } else {
            throw new Error('Provide a verified build directory or follow scripts/libass/README.md to build from source.');
        }
        verifyArtifactDirectory(staging, pin); // Trust tracked pins, not a downloaded receipt alone.
        for (const item of Object.values(pin.artifacts)) {
            const source = safePath(staging, item.filename), target = safePath(vendor, item.filename);
            const fd = fs.openSync(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
            try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
            try { fs.linkSync(source, target); }
            catch (error) {
                if (error.code !== 'EEXIST') throw error;
                const bytes = regularBytes(target);
                if (bytes.length !== item.bytes || sha256(bytes) !== item.sha256) throw new Error('Libass artifact destination changed');
            }
            syncDirectory(vendor);
        }
        verifyArtifactDirectory(vendor, pin);
        return { status: 'prepared', files: Object.keys(pin.artifacts).length, installedDependencies: false };
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
}
if (require.main === module) {
    try {
        const args = process.argv.slice(2);
        if (args.length && (args.length !== 2 || args[0] !== '--from-directory')) throw new Error('Use optional --from-directory DIR');
        console.log(JSON.stringify(prepareLibass({ fromDirectory: args.length ? args[1] : null })));
    } catch (error) { console.error('Libass preparation failed: ' + error.message); process.exitCode = 1; }
}
module.exports = { prepareLibass };
