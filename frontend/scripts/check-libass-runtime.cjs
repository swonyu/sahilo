#!/usr/bin/env node
// Verify the actual transitive renderer and its corresponding-source delivery.
// This checker never downloads, installs, executes, or repairs vendor code.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const { isDeepStrictEqual } = require('node:util');
const PIN = require('./libass-runtime-pin.json');
const FRONTEND = path.resolve(__dirname, '..');
const HEX = /^[a-f0-9]{64}$/;
const ARTIFACT_KEYS = ['environment', 'package', 'receipt', 'source'];
const REQUIRED_FILES = [
    'package.json', 'LICENSE', 'STREAMIO-PATCH-NOTICE.md', 'STREAMIO-LIBASS-PROVENANCE.json',
    'patches/libass-CVE-2026-61627.patch', 'dist/js/COPYRIGHT', 'dist/js/default.woff2',
    'dist/js/subtitles-octopus.js', 'dist/js/subtitles-octopus-assets.js',
    'dist/js/subtitles-octopus-worker.js', 'dist/js/subtitles-octopus-worker.wasm',
    'dist/js/subtitles-octopus-worker-legacy.js',
];
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const need = (value, message) => { if (!value) throw new Error(message); };

function relativeName(name) {
    need(typeof name === 'string' && !path.isAbsolute(name) && !/[\\\0]/.test(name)
        && name.split('/').every(part => part && part !== '.' && part !== '..'), 'Unsafe libass path');
    return name;
}
function realDirectory(value) {
    const absolute = path.resolve(value);
    let current = path.parse(absolute).root;
    for (const part of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
        current = path.join(current, part);
        const info = fs.lstatSync(current);
        need(info.isDirectory() && !info.isSymbolicLink(), 'Symlinked or missing libass directory');
    }
    return absolute;
}
function safePath(base, name) {
    relativeName(name);
    const root = realDirectory(base);
    let current = root;
    for (const part of name.split('/')) {
        current = path.join(current, part);
        try { need(!fs.lstatSync(current).isSymbolicLink(), 'Symlinked libass input'); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return current;
}
function regularBytes(filename, maximum = 256 * 1024 * 1024) {
    const before = fs.lstatSync(filename);
    need(before.isFile() && before.size <= maximum, 'Expected a bounded regular libass file');
    const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
        const opened = fs.fstatSync(fd);
        need(opened.isFile() && opened.dev === before.dev && opened.ino === before.ino
            && opened.size === before.size, 'Libass file changed during open');
        const bytes = fs.readFileSync(fd);
        const after = fs.fstatSync(fd);
        const afterPath = fs.lstatSync(filename);
        need(bytes.length === before.size && after.size === opened.size && after.mtimeMs === opened.mtimeMs
            && afterPath.isFile() && afterPath.dev === opened.dev && afterPath.ino === opened.ino
            && afterPath.size === opened.size && afterPath.mtimeMs === opened.mtimeMs,
            'Libass file changed during read');
        return bytes;
    } finally { fs.closeSync(fd); }
}
function validatePin(pin) {
    need(pin && pin.schemaVersion === 1 && pin.status === 'ready',
        'Libass artifact pins are incomplete; reviewed native build outputs are required');
    need(pin.package && pin.package.name === '@stremio/libass-wasm'
        && pin.package.version === '4.2.7-streamio.1' && pin.package.main === 'dist/js/subtitles-octopus.js'
        && pin.package.license === PIN.package.license, 'Unexpected libass package pin');
    need(pin.build && pin.build.recipe === 'scripts/libass/rebuild.py' && HEX.test(pin.build.sourceTreeSha256)
        && HEX.test(pin.build.dockerfileSha256) && /^emscripten\/emsdk@sha256:[a-f0-9]{64}$/.test(pin.build.compiler)
        && isDeepStrictEqual(pin.build, PIN.build), 'Unexpected libass build recipe');
    need(isDeepStrictEqual(pin.source, PIN.source),
        'Unexpected libass source provenance');
    need(pin.artifacts && Object.keys(pin.artifacts).sort().join() === ARTIFACT_KEYS.join(),
        'Incomplete libass artifact set');
    for (const [kind, item] of Object.entries(pin.artifacts)) {
        need(item && typeof item.filename === 'string' && /^[a-zA-Z0-9._-]+$/.test(item.filename)
            && HEX.test(item.sha256) && Number.isSafeInteger(item.bytes) && item.bytes > 0
            && item.bytes <= 256 * 1024 * 1024, 'Incomplete libass ' + kind + ' pin');
    }
    need(pin.artifacts.package.filename === 'stremio-libass-wasm-' + pin.package.version + '.tgz'
        && pin.artifacts.source.filename === 'stremio-libass-wasm-' + pin.package.version + '-source.tar.gz'
        && pin.artifacts.receipt.filename === 'artifact-receipt.json'
        && pin.artifacts.environment.filename === 'build-packages.tsv', 'Unexpected libass artifact name');
    need(/^sha512-[A-Za-z0-9+/]{86}==$/.test(pin.artifacts.package.integrity), 'Missing libass archive integrity');
    need(pin.files && typeof pin.files === 'object' && !Array.isArray(pin.files)
        && Object.keys(pin.files).length <= 1000 && REQUIRED_FILES.every(name => Object.hasOwn(pin.files, name)),
        'Incomplete libass package inventory');
    for (const [name, record] of Object.entries(pin.files)) {
        relativeName(name);
        need(!name.startsWith('node_modules/') && record && HEX.test(record.sha256)
            && Number.isSafeInteger(record.bytes) && record.bytes >= 0, 'Invalid libass package member pin');
    }
    return pin;
}
function verifyFile(filename, expected, label) {
    const bytes = regularBytes(filename);
    need(bytes.length === expected.bytes && sha256(bytes) === expected.sha256, 'Libass checksum mismatch: ' + label);
    return bytes;
}
function verifyArtifactDirectory(directory, pin = PIN) {
    validatePin(pin);
    const result = {};
    for (const [kind, item] of Object.entries(pin.artifacts)) {
        const filename = safePath(directory, item.filename);
        const bytes = verifyFile(filename, item, item.filename);
        if (kind === 'package') need('sha512-' + crypto.createHash('sha512').update(bytes).digest('base64')
            === item.integrity, 'Libass package integrity mismatch');
        if (kind === 'receipt') result.receipt = JSON.parse(bytes);
        result[kind + 'Path'] = filename;
    }
    const r = result.receipt;
    need(r.schemaVersion === 1 && r.package && r.package.name === pin.package.name
        && r.package.version === pin.package.version && r.package.filename === pin.artifacts.package.filename
        && r.package.sha256 === pin.artifacts.package.sha256 && r.package.integrity === pin.artifacts.package.integrity,
        'Libass artifact receipt package mismatch');
    need(isDeepStrictEqual(r.source, pin.source),
        'Libass artifact receipt source mismatch');
    need(r.sourceArchive && r.sourceArchive.filename === pin.artifacts.source.filename
        && r.sourceArchive.sha256 === pin.artifacts.source.sha256 && r.sourceArchive.bytes === pin.artifacts.source.bytes,
        'Libass corresponding-source receipt mismatch');
    need(r.environment && r.environment.buildPackagesSha256 === pin.artifacts.environment.sha256,
        'Libass build environment receipt mismatch');
    for (const key of ['sourceBlobVerified', 'patchAppliesCleanly', 'patchedBlobVerified', 'wasmValidates',
        'embeddedAssetsMatch', 'packageContentsVerified', 'packageBytesVerified', 'completeCorrespondingSourcePackaged']) {
        need(r.checks && r.checks[key] === true, 'Missing libass build check: ' + key);
    }
    // Rendering is separately accepted by the actual-player browser checks. Never rewrite this build receipt.
    return result;
}
function packageInventory(root) {
    const result = {};
    function walk(relative = '') {
        for (const name of fs.readdirSync(path.join(root, relative)).sort()) {
            if (!relative && name === 'node_modules') continue;
            const entry = relative ? relative + '/' + name : name;
            const filename = safePath(root, entry), info = fs.lstatSync(filename);
            need(!info.isSymbolicLink(), 'Symlinked libass package member');
            if (info.isDirectory()) walk(entry);
            else {
                const bytes = regularBytes(filename);
                result[entry] = { sha256: sha256(bytes), bytes: bytes.length };
                need(Object.keys(result).length <= 1000, 'Oversized libass package inventory');
            }
        }
    }
    walk(); return result;
}
function checkLibassRuntime(frontend = FRONTEND, pin = PIN) {
    validatePin(pin);
    frontend = realDirectory(frontend);
    const artifacts = verifyArtifactDirectory(safePath(frontend, '.local/vendor'), pin);
    const videoPackage = require.resolve('@stremio/stremio-video/package.json', { paths: [frontend] });
    const videoRequire = createRequire(videoPackage);
    const packagePath = videoRequire.resolve('@stremio/libass-wasm/package.json');
    const root = fs.realpathSync(path.dirname(packagePath));
    const pkg = JSON.parse(regularBytes(path.join(root, 'package.json')));
    need(['name', 'version', 'main', 'license'].every(key => pkg[key] === pin.package[key]),
        'Unexpected resolved transitive libass package');
    const actual = packageInventory(root);
    need(Object.keys(actual).sort().join('\n') === Object.keys(pin.files).sort().join('\n'), 'Libass package inventory differs');
    for (const [name, record] of Object.entries(pin.files)) need(actual[name].sha256 === record.sha256
        && actual[name].bytes === record.bytes, 'Libass package member changed: ' + name);
    need(actual['patches/libass-CVE-2026-61627.patch'].sha256 === pin.source.patchSha256,
        'Libass packaged patch differs from the reviewed source pin');
    const provenance = JSON.parse(regularBytes(path.join(root, 'STREAMIO-LIBASS-PROVENANCE.json')));
    need(provenance.schemaVersion === 1 && isDeepStrictEqual(provenance.source, pin.source),
        'Libass installed source provenance mismatch');
    for (const name of Object.keys(actual).filter(name => name.startsWith('dist/js/'))) {
        const key = name.slice('dist/js/'.length), expected = provenance.assets && provenance.assets[key];
        need(expected && expected.sha256 === actual[name].sha256 && expected.bytes === actual[name].bytes,
            'Libass installed asset provenance mismatch');
        const receiptAsset = artifacts.receipt.assets && artifacts.receipt.assets[key];
        need(receiptAsset && receiptAsset.sha256 === expected.sha256 && receiptAsset.bytes === expected.bytes,
            'Libass build asset provenance mismatch');
    }
    return { root, videoPackage, packagePath, files: Object.keys(actual).length, artifacts };
}
function buildPatterns(commit, frontend = FRONTEND, pin = PIN) {
    need(/^[a-f0-9]{40}$/.test(commit), 'Libass source delivery requires the exact application commit');
    const checked = checkLibassRuntime(frontend, pin);
    const destination = commit + '/licenses/libass/';
    // Each destination is a reviewed file, including the extensionless LICENSE and COPYRIGHT.
    return [
        ...['LICENSE', 'STREAMIO-PATCH-NOTICE.md', 'STREAMIO-LIBASS-PROVENANCE.json', 'dist/js/COPYRIGHT']
            .map(name => ({ from: path.join(checked.root, name), to: destination + path.basename(name) })),
        { from: checked.artifacts.sourcePath, to: destination + pin.artifacts.source.filename },
        { from: checked.artifacts.receiptPath, to: destination + 'artifact-receipt.json' },
        { from: checked.artifacts.environmentPath, to: destination + 'build-packages.tsv' },
        { from: path.join(frontend, 'scripts/libass-runtime-pin.json'), to: destination + 'ARTIFACT-PIN.json' },
        { from: path.join(frontend, 'scripts/libass-source.html'), to: destination + 'index.html' },
    ].map(pattern => ({ ...pattern, toType: 'file' }));
}
function integrityRecord(checked, pin = PIN) {
    return { package: pin.package.name, version: pin.package.version, resolvedPackage: checked.packagePath,
        packageArchiveSha256: pin.artifacts.package.sha256, packageIntegrity: pin.artifacts.package.integrity,
        correspondingSourceSha256: pin.artifacts.source.sha256,
        packageInventorySha256: sha256(JSON.stringify(Object.entries(pin.files).sort(([a], [b]) => a.localeCompare(b)))),
        packageFiles: checked.files, source: pin.source };
}
function checkLibassOutput(output, commit, frontend = FRONTEND, pin = PIN) {
    // Recheck the resolved package and prepared artifacts after webpack as well as copied output.
    const checked = checkLibassRuntime(frontend, pin);
    const patterns = buildPatterns(commit, frontend, pin);
    const index = regularBytes(safePath(output, 'index.html')).toString('utf8');
    need(index.includes(commit + '/scripts/'), 'Emitted libass source belongs to a different application build');
    for (const item of patterns) {
        const source = regularBytes(item.from), emitted = regularBytes(safePath(output, item.to));
        need(source.length === emitted.length && sha256(source) === sha256(emitted), 'Emitted libass source/licence checksum mismatch');
    }
    return { ...integrityRecord(checked, pin), applicationCommit: commit, emittedSourceFiles: patterns.length };
}
if (require.main === module) {
    try {
        const args = process.argv.slice(2);
        if (!args.length) console.log(JSON.stringify({ stage: 'libass-input', ...integrityRecord(checkLibassRuntime()) }));
        else {
            need(args[0] === '--output' && (args.length === 1 || (args.length === 3 && args[1] === '--commit')), 'Use --output [--commit EXACT_COMMIT]');
            let commit = args[2] || process.env.STREMIO_SOURCE_COMMIT;
            if (!commit) {
                try { commit = require('node:child_process').execFileSync('git', ['-C', FRONTEND, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
                catch { commit = regularBytes(path.join(FRONTEND, 'SOURCE_COMMIT')).toString('utf8').trim(); }
            }
            console.log(JSON.stringify({ stage: 'libass-output', ...checkLibassOutput(path.join(FRONTEND, 'build'), commit) }));
        }
    }
    catch (error) { console.error('Libass runtime check failed: ' + error.message + '\nRun explicit libass preparation and the frozen frontend install in an owned dependency tree.'); process.exitCode = 1; }
}
module.exports = { PIN, FRONTEND, REQUIRED_FILES, validatePin, realDirectory, safePath, regularBytes, verifyArtifactDirectory,
    packageInventory, checkLibassRuntime, buildPatterns, integrityRecord, checkLibassOutput, sha256 };
