const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { PIN, checkRuntime, checkPreparationInventory } = require('../scripts/check-pdfjs-runtime.cjs');

const SCRIPTS = path.resolve(__dirname, '../scripts');
const FILES = {
    'pdf.mjs': '// Original synthetic API fixture, not the PDF.js implementation.\n',
    'pdf.worker.mjs': '// Original synthetic worker fixture.\n',
    LICENSE: 'Original test fixture license notice.\n',
    'cmaps/example.bcmap': 'Original synthetic character map.\n',
    'standard_fonts/example.pfb': 'Original synthetic font.\n',
    'wasm/example.wasm': 'Original synthetic WASM placeholder.\n'
};
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const FIXTURE_PIN = {
    ...PIN,
    patchFile: undefined, patchSha256: undefined, upstreamManifestSha256: undefined,
    fileCount: Object.keys(FILES).length,
    manifestSha256: hash(Object.keys(FILES).sort().map((name) => `${hash(FILES[name])}  ${name}\n`).join(''))
};

function temporary(t) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'streamio-pdfjs-test-')));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}

function fixture(root) {
    for (const [name, content] of Object.entries(FILES)) {
        const file = path.join(root, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
    }
    fs.writeFileSync(path.join(root, 'PROVENANCE.json'), JSON.stringify(PIN));
    return root;
}

test('original offline runtime fixture passes a separately computed inventory pin', (t) => {
    const root = fixture(path.join(temporary(t), 'runtime'));
    assert.deepEqual(checkRuntime(root, FIXTURE_PIN), {
        fileCount: FIXTURE_PIN.fileCount, manifestSha256: FIXTURE_PIN.manifestSha256
    });
    // Synthetic files must never pass the real production pin.
    assert.throws(() => checkRuntime(root), /differs from pinned/);
});

test('preparation inventory pins paths, sizes and browser integrity to the reviewed runtime', (t) => {
    const root = fixture(path.join(temporary(t), 'runtime'));
    const inventory = { version: FIXTURE_PIN.manifestSha256, files: Object.entries(FILES).map(([name, content]) => ({ path: name, bytes: Buffer.byteLength(content), integrity: `sha256-${crypto.createHash('sha256').update(content).digest('base64')}` })) };
    assert.doesNotThrow(() => checkPreparationInventory(root, inventory, FIXTURE_PIN));
    for (const patch of [{ path: '../pdf.mjs' }, { bytes: 1 }, { integrity: 'sha256-wrong' }]) {
        const changed = structuredClone(inventory); Object.assign(changed.files[0], patch);
        assert.throws(() => checkPreparationInventory(root, changed, FIXTURE_PIN), /path|integrity/);
    }
    assert.throws(() => checkPreparationInventory(root, { ...inventory, version: 'wrong' }, FIXTURE_PIN), /version/);
    assert.throws(() => checkPreparationInventory(root, { ...inventory, files: inventory.files.slice(1) }, FIXTURE_PIN), /count/);
});

test('runtime validation fails closed when absent or provenance is missing, malformed, or wrong', (t) => {
    const base = temporary(t);
    assert.throws(() => checkRuntime(path.join(base, 'absent')), /runtime is missing/);
    const root = fixture(path.join(base, 'runtime'));
    const provenance = path.join(root, 'PROVENANCE.json');
    fs.rmSync(provenance);
    assert.throws(() => checkRuntime(root, FIXTURE_PIN), /Cannot read.*PROVENANCE/);
    for (const value of ['{', '', 'null']) {
        fs.writeFileSync(provenance, value);
        assert.throws(() => checkRuntime(root, FIXTURE_PIN), /PROVENANCE|provenance/);
    }
    for (const key of ['package', 'version', 'license', 'url', 'integrity']) {
        fs.writeFileSync(provenance, JSON.stringify({ ...PIN, [key]: 'wrong' }));
        assert.throws(() => checkRuntime(root, FIXTURE_PIN), new RegExp(`provenance ${key}`));
    }
});

test('missing modules, licenses, individual ancillary files and whole resource directories fail', (t) => {
    const base = temporary(t);
    for (const [index, name] of [...Object.keys(FILES), 'cmaps', 'standard_fonts', 'wasm'].entries()) {
        const root = fixture(path.join(base, String(index)));
        fs.rmSync(path.join(root, name), { recursive: true });
        assert.throws(() => checkRuntime(root, FIXTURE_PIN), /ENOENT|incomplete/);
    }
});

test('changed, empty, extra and renamed payload files cannot pass with unchanged provenance', (t) => {
    const base = temporary(t);
    for (const [label, change] of [
        ['changed', (root) => fs.appendFileSync(path.join(root, 'pdf.worker.mjs'), 'Changed version bytes.\n')],
        ['empty', (root) => fs.writeFileSync(path.join(root, 'standard_fonts/example.pfb'), '')],
        ['extra', (root) => fs.writeFileSync(path.join(root, 'wasm/extra.wasm'), 'Unexpected payload.')],
        ['renamed', (root) => fs.renameSync(path.join(root, 'cmaps/example.bcmap'), path.join(root, 'cmaps/renamed.bcmap'))]
    ]) {
        const root = fixture(path.join(base, label));
        change(root);
        assert.throws(() => checkRuntime(root, FIXTURE_PIN), /incomplete|nonempty regular file/, label);
    }
});

test('symlinked roots, resource directories, provenance and payload files are rejected', (t) => {
    const base = temporary(t);
    const root = fixture(path.join(base, 'runtime'));
    const alias = path.join(base, 'alias');
    fs.symlinkSync(root, alias, 'dir');
    assert.throws(() => checkRuntime(alias, FIXTURE_PIN), /real directory/);
    for (const name of ['cmaps', 'PROVENANCE.json', 'pdf.mjs']) {
        const isolated = fixture(path.join(base, name.replace(/\./g, '_')));
        const entry = path.join(isolated, name);
        const outside = path.join(base, `outside-${name}`);
        fs.renameSync(entry, outside);
        fs.symlinkSync(outside, entry);
        assert.throws(() => checkRuntime(isolated, FIXTURE_PIN), /real directory|regular file/);
    }
});

test('runtime validation rejects a symlinked asset ancestor', (t) => {
    const base = temporary(t);
    const root = fixture(path.join(base, 'outside/runtime'));
    fs.symlinkSync(path.dirname(root), path.join(base, 'assets'), 'dir');
    assert.throws(() => checkRuntime(path.join(base, 'assets/runtime'), FIXTURE_PIN), /ancestors must be real directories/);
});

test('runtime validation checks reviewed patch bytes and modified provenance', t => {
    const root = fixture(path.join(temporary(t), 'runtime'));
    const pin = { ...FIXTURE_PIN, patchFile: PIN.patchFile, patchSha256: PIN.patchSha256 };
    assert.doesNotThrow(() => checkRuntime(root, pin));
    assert.throws(() => checkRuntime(root, { ...pin, patchSha256: '0'.repeat(64) }), /patch provenance or checksum/);
    fs.writeFileSync(path.join(root, 'PROVENANCE.json'), JSON.stringify({ ...PIN, patchSha256: '0'.repeat(64) }));
    assert.throws(() => checkRuntime(root, pin), /patch provenance or checksum/);
    assert.throws(() => checkRuntime(root, { ...pin, patchFile: '../outside' }), /Unexpected PDF.js patch filename/);
});

function buildFixture(t, source = true) {
    const root = temporary(t);
    fs.mkdirSync(path.join(root, 'scripts'));
    // Subtitle gate has its own mutation tests. Isolate the PDF gate here.
    fs.writeFileSync(path.join(root, 'scripts/check-subtitle-runtime.cjs'), 'process.exit(0);\n');
    // Libass integrity has its own mutation tests; require its expected output-stage call.
    fs.writeFileSync(path.join(root, 'scripts/check-libass-runtime.cjs'), `
const assert = require('node:assert/strict');
assert.deepEqual(process.argv.slice(2), ['--output']);
assert.equal(require('node:fs').readFileSync('webpack-called', 'utf8'), 'yes');
`);
    fs.copyFileSync(path.join(SCRIPTS, 'check-pdfjs-runtime.cjs'), path.join(root, 'scripts/check-pdfjs-runtime.cjs'));
    fs.writeFileSync(path.join(root, 'scripts/pdfjs-runtime-pin.json'), JSON.stringify(FIXTURE_PIN));
    fs.writeFileSync(path.join(root, 'scripts/pdfjs-runtime-assets.json'), JSON.stringify({ version: FIXTURE_PIN.manifestSha256, files: Object.entries(FILES).map(([name, content]) => ({ path: name, bytes: Buffer.byteLength(content), integrity: `sha256-${crypto.createHash('sha256').update(content).digest('base64')}` })) }));
    if (source) fixture(path.join(root, 'assets/books/pdfjs'));
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    // This stub only copies original fixtures. No webpack, network or real checkout output is used.
    fs.writeFileSync(path.join(bin, 'webpack'), `#!${process.execPath}\nconst fs = require('node:fs');
fs.writeFileSync('webpack-called', 'yes');
if (process.env.TEST_WEBPACK_FAIL) process.exit(7);
fs.cpSync('assets/books/pdfjs', 'build/books-assets/pdfjs', { recursive: true });
fs.cpSync('assets/books/pdfjs', 'build/books-assets/pdfjs-${FIXTURE_PIN.manifestSha256}', { recursive: true });
if (process.env.TEST_OUTPUT_MISSING) fs.rmSync('build/books-assets/pdfjs/standard_fonts/example.pfb');
`, { mode: 0o755 });
    const script = require('../package.json').scripts.build;
    const run = (env = {}) => spawnSync('/bin/sh', ['-c', script], {
        cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, ...env }
    });
    return { root, run };
}

test('the actual package build command blocks webpack until the source runtime passes', (t) => {
    const { root, run } = buildFixture(t, false);
    const result = run();
    assert.equal(result.status, 1, result.stderr);
    assert.equal(fs.existsSync(path.join(root, 'webpack-called')), false);
    assert.match(result.stderr, /python3 scripts\/materialize-pdfjs.py/);
    assert.match(result.stderr, /Do not publish/);
});

test('the actual package build command verifies copied output and rejects a missing emitted font', (t) => {
    const { root, run } = buildFixture(t);
    const result = run({ TEST_OUTPUT_MISSING: '1' });
    assert.equal(fs.existsSync(path.join(root, 'webpack-called')), true);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /source verified/);
    assert.match(result.stderr, /build output check failed/);
});

test('the actual package build command succeeds only after source, compiler and output checks', (t) => {
    const { run } = buildFixture(t);
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /source verified/);
    assert.match(result.stdout, /build output verified/);
    const failed = run({ TEST_WEBPACK_FAIL: '1' });
    assert.equal(failed.status, 7);
    assert.doesNotMatch(failed.stdout, /build output verified/);
});

test('Python materializer offline regression suite preserves existing runtimes on failure', () => {
    const result = spawnSync('python3', ['-B', path.join(__dirname, 'pdfjsMaterializer.test.py')], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
});

function packagingOptions() {
    // Evaluate the real configuration without starting its warmup workers or external programs.
    class Plugin { constructor(options) { this.options = options; } }
    const filename = path.resolve(__dirname, '../webpack.config.js');
    const loaded = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        __dirname: path.dirname(filename), module: loaded, process: { env: { STREMIO_BUILD_WORKERS: '1' } },
        require: Object.assign(function(name) {
            if (name === 'path' || name === 'os' || name === 'fs' || name === 'module') return require(name);
            if (name === '../gateway/release.json') return require('../../gateway/release.json');
            if (name === 'child_process') return { execSync: () => Buffer.from('synthetic-fixture-commit') };
            if (name === './package.json') return require('../package.json');
            if (name === './scripts/pdfjs-runtime-pin.json') return PIN;
            if (name === './scripts/check-libass-runtime.cjs') return { buildPatterns: () => [] };
            if (name === 'thread-loader') return { warmup() {} };
            if (name === 'webpack') return {
                NormalModuleReplacementPlugin: Plugin, ProgressPlugin: Plugin,
                EnvironmentPlugin: Plugin, ProvidePlugin: Plugin
            };
            if (name === 'workbox-webpack-plugin') return { GenerateSW: Plugin };
            return Plugin;
        }, { resolve: require('node:module').createRequire(filename).resolve })
    }, { filename });
    return loaded.exports({}, { mode: 'production' });
}

test('real minification preserves copied PDF.js bytes and existing on-demand service-worker policy', async (t) => {
    const root = temporary(t);
    const options = packagingOptions();
    const workbox = options.plugins.find((plugin) => plugin.options?.maximumFileSizeToCacheInBytes);
    const pdfPath = 'books-assets/pdfjs/wasm/example.js';
    assert.ok(workbox.options.exclude.some((pattern) => pattern.test(pdfPath)));
    assert.equal(workbox.options.exclude.some((pattern) => pattern.test('main.js')), false);
    const source = '// Original fixture notice must survive.\nconst example = (number) => { return number + 1; };\nconsole.log(example(2));\n';
    fs.writeFileSync(path.join(root, 'example.js'), source);
    const webpack = require('webpack');
    const CopyPlugin = require('copy-webpack-plugin');
    const TerserPlugin = require('terser-webpack-plugin');
    const minimizer = options.optimization.minimizer[0].options;
    // Schema validation uses instanceof RegExp; adopt the evaluated patterns into this realm.
    const adoptPattern = pattern => {
        if (Array.isArray(pattern)) return pattern.map(adoptPattern);
        assert.equal(Object.prototype.toString.call(pattern), '[object RegExp]');
        return new RegExp(pattern.source, pattern.flags);
    };
    const minimizerOptions = { ...minimizer,
        test: adoptPattern(minimizer.test),
        exclude: adoptPattern(minimizer.exclude)
    };
    const compiler = webpack({
        context: root, mode: 'production', entry: './example.js', devtool: false,
        output: { path: path.join(root, 'output'), filename: 'main.js' },
        optimization: { minimizer: [new TerserPlugin(minimizerOptions)] },
        plugins: [new CopyPlugin({ patterns: [
            { from: 'example.js', to: pdfPath }, { from: 'example.js', to: 'ordinary-copy.js' }
        ] })]
    });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close((closeError) => {
        if (error || closeError) reject(error || closeError);
        else if (stats.hasErrors()) reject(new Error(stats.toString({ all: false, errors: true })));
        else resolve();
    })));
    assert.equal(fs.readFileSync(path.join(root, 'output', pdfPath), 'utf8'), source);
    assert.notEqual(fs.readFileSync(path.join(root, 'output/ordinary-copy.js'), 'utf8'), source);
});
