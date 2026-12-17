#!/usr/bin/env node
// Check the exact reviewed package patch without executing third-party source.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const PIN = require('./subtitle-runtime-pin.json');
const FRONTEND = path.resolve(__dirname, '..');
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function checkFile(filename, expected) {
    if (!fs.lstatSync(filename).isFile()) throw new Error(`Not a regular subtitle runtime file: ${path.basename(filename)}`);
    if (sha256(fs.readFileSync(filename)) !== expected) throw new Error(`Subtitle runtime checksum mismatch: ${path.basename(filename)}`);
}
function checkRuntime(root, frontend = FRONTEND, pin = PIN) {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (pkg.name !== pin.package || pkg.version !== pin.version || pkg.license !== 'MIT') throw new Error('Unexpected subtitle runtime package, version or declared license');
    for (const [name, digest] of Object.entries(pin.files)) checkFile(path.join(root, name), digest);
    checkFile(path.join(frontend, pin.patch), pin.patchSha256);
    const manifest = JSON.parse(fs.readFileSync(path.join(frontend, 'package.json'), 'utf8'));
    if (manifest.dependencies[pin.package] !== pin.version) throw new Error('Subtitle dependency must remain exactly pinned');
    return Object.keys(pin.files).length;
}
if (require.main === module) {
    try {
        const root = path.dirname(require.resolve('@stremio/stremio-video/package.json', { paths: [FRONTEND] }));
        const files = checkRuntime(root);
        const { checkLibassRuntime, integrityRecord } = require('./check-libass-runtime.cjs');
        console.log(JSON.stringify({ stage: 'libass-input', ...integrityRecord(checkLibassRuntime()) }));
        console.log(`Subtitle runtime ${PIN.version} verified (${files} patched source/notice files).`);
    } catch (error) {
        console.error(`Subtitle runtime check failed: ${error.message}\nFrom frontend/, run pnpm install --frozen-lockfile --ignore-scripts with pinned pnpm 11.8.0. Do not publish output from a failed build.`);
        process.exitCode = 1;
    }
}
module.exports = { PIN, checkRuntime };
