const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const guard = require('../scripts/check-libass-runtime.cjs');
const { prepareLibass } = require('../scripts/prepare-libass-runtime.cjs');

function put(root, name, bytes) {
    const filename = path.join(root, name);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, bytes);
}
function json(root, name, data) { put(root, name, JSON.stringify(data) + '\n'); }
function record(bytes) { return { sha256: guard.sha256(bytes), bytes: bytes.length }; }
function fixture(t) {
    const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'libass-guard-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const frontend = path.join(root, 'frontend'), packageRoot = path.join(frontend, 'node_modules/@stremio/stremio-video/node_modules/@stremio/libass-wasm');
    const input = path.join(root, 'input'); fs.mkdirSync(input);
    const pin = structuredClone(guard.PIN); pin.status = 'ready';
    json(frontend, 'package.json', { private: true, dependencies: { '@stremio/stremio-video': '0.0.103' } });
    json(frontend, 'node_modules/@stremio/stremio-video/package.json', { name: '@stremio/stremio-video', version: '0.0.103' });
    for (const name of guard.REQUIRED_FILES) put(packageRoot, name, 'synthetic fixture ' + name + '\n');
    put(packageRoot, 'patches/libass-CVE-2026-61627.patch', fs.readFileSync(path.join(__dirname,
        '../scripts/libass/patches/libass-CVE-2026-61627.patch')));
    json(packageRoot, 'package.json', pin.package);
    const assets = {};
    for (const name of guard.REQUIRED_FILES.filter(name => name.startsWith('dist/js/'))) assets[name.slice(8)] = record(fs.readFileSync(path.join(packageRoot, name)));
    json(packageRoot, 'STREAMIO-LIBASS-PROVENANCE.json', { schemaVersion: 1, source: pin.source, assets, environment: {} });
    pin.files = guard.packageInventory(packageRoot);
    const contents = { package: Buffer.from('synthetic package archive'), source: Buffer.from('synthetic complete source archive'), environment: Buffer.from('synthetic build environment\n') };
    for (const [kind, bytes] of Object.entries(contents)) {
        Object.assign(pin.artifacts[kind], record(bytes));
        put(input, pin.artifacts[kind].filename, bytes);
    }
    pin.artifacts.package.integrity = 'sha512-' + crypto.createHash('sha512').update(contents.package).digest('base64');
    const receipt = { schemaVersion: 1, package: { ...pin.package, ...pin.artifacts.package }, source: pin.source,
        sourceArchive: pin.artifacts.source, assets, environment: { buildPackagesSha256: pin.artifacts.environment.sha256 }, checks: {} };
    for (const key of ['sourceBlobVerified', 'patchAppliesCleanly', 'patchedBlobVerified', 'wasmValidates', 'embeddedAssetsMatch',
        'packageContentsVerified', 'packageBytesVerified', 'completeCorrespondingSourcePackaged']) receipt.checks[key] = true;
    receipt.checks.renderingSmokePassed = false;
    const receiptBytes = Buffer.from(JSON.stringify(receipt) + '\n');
    Object.assign(pin.artifacts.receipt, record(receiptBytes)); put(input, pin.artifacts.receipt.filename, receiptBytes);
    json(frontend, 'scripts/libass-runtime-pin.json', pin);
    put(frontend, 'scripts/libass-source.html', fs.readFileSync(path.join(__dirname, '../scripts/libass-source.html')));
    return { root, frontend, packageRoot, input, pin, receipt };
}
function ready(t) { const value = fixture(t); prepareLibass({ ...value, fromDirectory: value.input }); return value; }

test('incomplete native pins fail before preparation writes or downloads', t => {
    const f = fixture(t), pending = { ...f.pin, status: 'pending-native-artifact' };
    let downloads = 0;
    assert.throws(() => prepareLibass({ frontend: f.frontend, pin: pending, download: () => { downloads++; } }), /incomplete/);
    assert.equal(downloads, 0);
    assert.equal(fs.existsSync(path.join(f.frontend, '.local')), false);
});
test('verified archive and corresponding-source pair prepares idempotently and exact transitive package passes', t => {
    const f = fixture(t);
    assert.equal(prepareLibass({ ...f, fromDirectory: f.input }).status, 'prepared');
    assert.equal(prepareLibass({ ...f, fromDirectory: f.input }).status, 'verified-existing');
    const checked = guard.checkLibassRuntime(f.frontend, f.pin);
    assert.equal(checked.root, f.packageRoot);
    assert.equal(checked.files, guard.REQUIRED_FILES.length);
    assert.equal(checked.artifacts.receipt.checks.renderingSmokePassed, false);
});
test('complete nested source provenance compares JSON structure across independent parses', t => {
    const f = ready(t), parsed = JSON.parse(JSON.stringify(f.pin));
    assert.equal(Object.keys(parsed.source.submodules).length, 7);
    assert.notEqual(parsed.source.submodules, guard.PIN.source.submodules);
    assert.equal(guard.validatePin(parsed), parsed);
    const artifacts = guard.verifyArtifactDirectory(f.input, parsed);
    assert.notEqual(artifacts.receipt.source.submodules, parsed.source.submodules);
    assert.deepEqual(artifacts.receipt.source, parsed.source);
    assert.equal(guard.checkLibassRuntime(f.frontend, parsed).root, f.packageRoot);
});
test('nested submodule pin changes and unexpected source fields fail the reviewed source set', t => {
    const f = fixture(t), changed = structuredClone(f.pin), extra = structuredClone(f.pin);
    changed.source.submodules['lib/freetype'] = '0'.repeat(40);
    extra.source.unreviewed = true;
    assert.throws(() => guard.validatePin(changed), /Unexpected libass source provenance/);
    assert.throws(() => guard.validatePin(extra), /Unexpected libass source provenance/);
});
test('a hash-valid receipt with altered nested submodules fails source provenance', t => {
    const f = fixture(t), receipt = structuredClone(f.receipt);
    receipt.source.submodules['lib/libass'] = '0'.repeat(40);
    const bytes = Buffer.from(JSON.stringify(receipt));
    put(f.input, f.pin.artifacts.receipt.filename, bytes);
    Object.assign(f.pin.artifacts.receipt, record(bytes));
    assert.throws(() => guard.verifyArtifactDirectory(f.input, f.pin), /artifact receipt source mismatch/);
});
test('a repinned installed provenance file cannot replace reviewed nested submodules', t => {
    const f = ready(t), name = 'STREAMIO-LIBASS-PROVENANCE.json';
    const provenance = JSON.parse(fs.readFileSync(path.join(f.packageRoot, name)));
    provenance.source.submodules['lib/brotli'] = '0'.repeat(40);
    json(f.packageRoot, name, provenance);
    f.pin.files[name] = record(fs.readFileSync(path.join(f.packageRoot, name)));
    assert.throws(() => guard.checkLibassRuntime(f.frontend, f.pin), /installed source provenance mismatch/);
});
test('a correct hoisted libass cannot conceal an old actual transitive package', t => {
    const f = ready(t), hoisted = path.join(f.frontend, 'node_modules/@stremio/libass-wasm');
    fs.cpSync(f.packageRoot, hoisted, { recursive: true });
    json(f.packageRoot, 'package.json', { ...f.pin.package, version: '4.2.7' });
    assert.throws(() => guard.checkLibassRuntime(f.frontend, f.pin), /resolved transitive/);
});
for (const name of ['subtitles-octopus-worker.wasm', 'subtitles-octopus-worker-legacy.js', 'subtitles-octopus-assets.js']) {
    test('changed actual ' + name + ' is rejected', t => {
        const f = ready(t); fs.appendFileSync(path.join(f.packageRoot, 'dist/js', name), 'changed');
        assert.throws(() => guard.checkLibassRuntime(f.frontend, f.pin), /member changed/);
    });
}
test('missing or extra package assets cannot pass an inventory check', t => {
    const f = ready(t), name = path.join(f.packageRoot, 'dist/js/COPYRIGHT');
    const original = fs.readFileSync(name); fs.unlinkSync(name);
    assert.throws(() => guard.checkLibassRuntime(f.frontend, f.pin), /inventory differs/);
    fs.writeFileSync(name, original); put(f.packageRoot, 'dist/js/unreviewed.js', 'extra');
    assert.throws(() => guard.checkLibassRuntime(f.frontend, f.pin), /inventory differs/);
});
test('symlinked payload files and preparation ancestors are rejected', t => {
    const f = ready(t), name = path.join(f.packageRoot, 'dist/js/default.woff2');
    fs.renameSync(name, name + '.real'); fs.symlinkSync(name + '.real', name);
    assert.throws(() => guard.checkLibassRuntime(f.frontend, f.pin), /Symlinked/);
    const other = fixture(t); fs.symlinkSync(other.input, path.join(other.frontend, '.local'));
    assert.throws(() => prepareLibass({ ...other, fromDirectory: other.input }), /Symlinked/);
});
test('wrong corresponding source fails before exposing either new vendor archive', t => {
    const f = fixture(t); fs.appendFileSync(path.join(f.input, f.pin.artifacts.source.filename), 'wrong');
    assert.throws(() => prepareLibass({ ...f, fromDirectory: f.input }), /checksum mismatch/);
    assert.equal(fs.existsSync(path.join(f.frontend, '.local/vendor', f.pin.artifacts.package.filename)), false);
});
test('an existing wrong archive is preserved and refused rather than overwritten', t => {
    const f = fixture(t), target = path.join(f.frontend, '.local/vendor', f.pin.artifacts.package.filename);
    put(path.dirname(target), path.basename(target), 'preserved old bytes');
    assert.throws(() => prepareLibass({ ...f, fromDirectory: f.input }), /Existing libass artifact differs/);
    assert.equal(fs.readFileSync(target, 'utf8'), 'preserved old bytes');
});
test('a hash-valid receipt with mismatched source delivery metadata is refused', t => {
    const f = fixture(t); f.receipt.sourceArchive = { ...f.receipt.sourceArchive, sha256: '0'.repeat(64) };
    const bytes = Buffer.from(JSON.stringify(f.receipt));
    put(f.input, f.pin.artifacts.receipt.filename, bytes); Object.assign(f.pin.artifacts.receipt, record(bytes));
    assert.throws(() => prepareLibass({ ...f, fromDirectory: f.input }), /corresponding-source receipt mismatch/);
});
test('setup without local inputs never falls back to a remote release', t => {
    const f = fixture(t);
    assert.throws(() => prepareLibass({ frontend: f.frontend, pin: f.pin }), /verified build directory/);
    const vendor = path.join(f.frontend, '.local/vendor');
    assert.deepEqual(fs.readdirSync(vendor), []);
    assert.equal(prepareLibass({ ...f, fromDirectory: f.input }).status, 'prepared');
    assert.deepEqual(fs.readdirSync(vendor).sort(), Object.values(f.pin.artifacts).map(item => item.filename).sort());
});

test('emitted licence bundle includes complete source and an in-app download page at the exact commit', t => {
    const f = ready(t), commit = 'a'.repeat(40), patterns = guard.buildPatterns(commit, f.frontend, f.pin);
    assert.ok(patterns.every(x => x.to.startsWith(commit + '/licenses/libass/')));
    assert.ok(patterns.some(x => x.from === path.join(f.frontend, '.local/vendor', f.pin.artifacts.source.filename)));
    assert.ok(patterns.some(x => x.to.endsWith('/index.html')));
    assert.match(fs.readFileSync(path.join(f.frontend, 'scripts/libass-source.html'), 'utf8'), /href="stremio-libass-wasm-4\.2\.7-streamio\.1-source\.tar\.gz" download/);
    assert.throws(() => guard.buildPatterns('unversioned', f.frontend, f.pin), /exact application commit/);
});
test('actual webpack configuration binds verified source delivery and excludes its archive from precaching', t => {
    const f = ready(t), commit = 'b'.repeat(40), frontend = path.resolve(__dirname, '..');
    const vm = require('node:vm');
    class Plugin { constructor(options) { this.options = options; } }
    const loaded = { exports: {} }; let calls = 0;
    const moduleRequire = name => {
        if (['path', 'os', 'fs'].includes(name)) return require(name);
        if (name === 'module') return { createRequire: () => ({ resolve: name => path.join(f.root, 'hls', path.basename(name)) }) };
        if (name === './scripts/check-libass-runtime.cjs') return { buildPatterns(value) { calls++; assert.equal(value, commit); return guard.buildPatterns(value, f.frontend, f.pin); } };
        if (name === './package.json') return JSON.parse(fs.readFileSync(path.join(frontend, 'package.json')));
        if (name === '../gateway/release.json') return JSON.parse(fs.readFileSync(path.join(frontend, '../gateway/release.json')));
        if (name === './scripts/pdfjs-runtime-pin.json') return JSON.parse(fs.readFileSync(path.join(frontend, 'scripts/pdfjs-runtime-pin.json')));
        if (name === 'thread-loader') return { warmup() {} };
        if (name === 'child_process') return {};
        if (name === 'webpack') return Object.fromEntries(['NormalModuleReplacementPlugin', 'ProgressPlugin', 'EnvironmentPlugin', 'ProvidePlugin'].map(key => [key, Plugin]));
        if (name === 'workbox-webpack-plugin') return { GenerateSW: Plugin };
        return Plugin;
    };
    moduleRequire.resolve = name => path.join(f.frontend, 'node_modules', name);
    vm.runInNewContext(fs.readFileSync(path.join(frontend, 'webpack.config.js'), 'utf8'), { __dirname: frontend,
        module: loaded, require: moduleRequire, process: { env: { STREMIO_SOURCE_COMMIT: commit, STREMIO_BUILD_WORKERS: '1' } } });
    const config = loaded.exports({}, { mode: 'production' });
    assert.equal(calls, 1);
    const copy = config.plugins.find(plugin => plugin.options?.patterns).options;
    const archive = commit + '/licenses/libass/' + f.pin.artifacts.source.filename;
    assert.ok(copy.patterns.some(item => item.to === archive && item.from === path.join(f.frontend, '.local/vendor', f.pin.artifacts.source.filename)));
    const sw = config.plugins.find(plugin => plugin.options?.maximumFileSizeToCacheInBytes).options;
    assert.ok(sw.exclude.some(pattern => pattern.test(archive)));
    assert.equal(sw.exclude.some(pattern => pattern.test(commit + '/scripts/main.123456789abc.js')), false);
});
test('real CopyWebpackPlugin emits exact licence files accepted by the post-build guard', async t => {
    const f = ready(t), commit = 'e'.repeat(40), output = path.join(f.root, 'webpack-output');
    const webpack = require('webpack'), CopyWebpackPlugin = require('copy-webpack-plugin');
    const patterns = guard.buildPatterns(commit, f.frontend, f.pin);
    const script = commit + '/scripts/main.0123456789ab.js';
    put(f.frontend, 'copy-entry.js', '// Small copy-only fixture; no application or vendor code is compiled.\n');
    put(f.frontend, 'copy-index.html', '<script src="/' + script + '"></script>');
    const compiler = webpack({
        mode: 'none', context: f.frontend, entry: './copy-entry.js', devtool: false,
        output: { path: output, filename: script }, optimization: { minimize: false },
        plugins: [new CopyWebpackPlugin({ patterns: [...patterns,
            { from: path.join(f.frontend, 'copy-index.html'), to: 'index.html', toType: 'file' }] })],
    });
    const stats = await new Promise((resolve, reject) => {
        compiler.run((error, result) => compiler.close(closeError => {
            if (error || closeError) reject(error || closeError);
            else resolve(result);
        }));
    });
    assert.equal(stats.hasErrors(), false, stats.toString({ all: false, errors: true }));
    t.diagnostic(JSON.stringify(Object.fromEntries(['LICENSE', 'COPYRIGHT'].map(name => [name,
        { regularFile: fs.lstatSync(path.join(output, commit, 'licenses/libass', name)).isFile() }]))));
    const checked = guard.checkLibassOutput(output, commit, f.frontend, f.pin);
    assert.equal(checked.emittedSourceFiles, 9);
    for (const pattern of patterns) {
        const emitted = path.join(output, pattern.to);
        assert.ok(fs.lstatSync(emitted).isFile(), pattern.to + ' must be a regular file');
        assert.deepEqual(fs.readFileSync(emitted), fs.readFileSync(pattern.from), pattern.to);
    }
    assert.deepEqual(fs.readdirSync(path.join(output, commit, 'licenses/libass')).sort(),
        patterns.map(pattern => path.basename(pattern.to)).sort());
});
test('post-build check rebinds actual inputs and rejects missing, changed or wrong-build source output', t => {
    const f = ready(t), commit = 'c'.repeat(40), output = path.join(f.root, 'build');
    put(output, 'index.html', '<script src="/' + commit + '/scripts/main.0123456789ab.js"></script>');
    const patterns = guard.buildPatterns(commit, f.frontend, f.pin);
    for (const item of patterns) put(output, item.to, fs.readFileSync(item.from));
    const checked = guard.checkLibassOutput(output, commit, f.frontend, f.pin);
    assert.equal(checked.packageArchiveSha256, f.pin.artifacts.package.sha256);
    assert.equal(checked.correspondingSourceSha256, f.pin.artifacts.source.sha256);
    assert.equal(checked.emittedSourceFiles, patterns.length);
    assert.throws(() => guard.checkLibassOutput(output, 'd'.repeat(40), f.frontend, f.pin), /different application build/);
    const source = path.join(output, commit, 'licenses/libass', f.pin.artifacts.source.filename);
    const original = fs.readFileSync(source); fs.appendFileSync(source, 'changed');
    assert.throws(() => guard.checkLibassOutput(output, commit, f.frontend, f.pin), /Emitted libass/);
    fs.writeFileSync(source, original);
    fs.appendFileSync(path.join(f.packageRoot, 'dist/js/subtitles-octopus-worker.wasm'), 'changed after build');
    assert.throws(() => guard.checkLibassOutput(output, commit, f.frontend, f.pin), /member changed/);
});
test('replacing a pathname during an open read is rejected even when the old descriptor is valid', t => {
    const f = fixture(t), filename = path.join(f.input, f.pin.artifacts.package.filename);
    const inode = fs.statSync(filename).ino, original = fs.readFileSync; let replaced = false;
    fs.readFileSync = function(input, ...args) {
        if (typeof input === 'number' && fs.fstatSync(input).ino === inode && !replaced) {
            replaced = true;
            fs.renameSync(filename, filename + '.previous');
            fs.writeFileSync(filename, 'replacement bytes');
        }
        return original.call(fs, input, ...args);
    };
    try { assert.throws(() => guard.regularBytes(filename), /changed during read/); }
    finally { fs.readFileSync = original; }
    assert.equal(replaced, true);
});
test('a package inventory cannot redefine the independently reviewed native patch', t => {
    const f = ready(t), name = 'patches/libass-CVE-2026-61627.patch';
    put(f.packageRoot, name, 'unreviewed replacement patch');
    f.pin.files[name] = record(fs.readFileSync(path.join(f.packageRoot, name)));
    assert.throws(() => guard.checkLibassRuntime(f.frontend, f.pin), /packaged patch differs/);
});
