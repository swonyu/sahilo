const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { stageRuntime, inventory } = require('../scripts/stage-video-runtime.cjs');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function fixture() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'streamio-video-stage-'));
    const source = path.join(root, 'source'), frontend = path.join(root, 'frontend'), output = path.join(root, 'output');
    fs.mkdirSync(path.join(source, 'src'), { recursive: true });
    fs.mkdirSync(path.join(frontend, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(frontend, 'patches'), { recursive: true });
    const packageName = '@stremio/stremio-video', version = '0.0.103';
    fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ name: packageName, version, license: 'MIT' }));
    fs.writeFileSync(path.join(source, 'src/runtime.js'), 'old reviewed runtime\n');
    fs.writeFileSync(path.join(source, 'unchanged.txt'), 'preserve this exact file\n');
    fs.writeFileSync(path.join(frontend, 'package.json'), JSON.stringify({ dependencies: { [packageName]: version } }));
    const previousPatch = 'diff --git a/src/runtime.js b/src/runtime.js\n--- a/src/runtime.js\n+++ b/src/runtime.js\n@@ -1 +1 @@\n-upstream runtime\n+old reviewed runtime\n';
    const patch = previousPatch.replace('+old reviewed runtime', '+new reviewed runtime') +
        'diff --git a/src/helper.js b/src/helper.js\nnew file mode 100644\n--- /dev/null\n+++ b/src/helper.js\n@@ -0,0 +1 @@\n+reviewed helper\n';
    const previousPinFile = path.join(root, 'previous-pin.json'), previousPatchFile = path.join(root, 'previous.patch');
    fs.writeFileSync(previousPatchFile, previousPatch);
    const previous = { package: packageName, version, integrity: 'fixture-upstream-integrity', patch: 'patches/video.patch',
        patchSha256: hash(previousPatch), files: { 'src/runtime.js': hash('old reviewed runtime\n') } };
    fs.writeFileSync(previousPinFile, JSON.stringify(previous));
    const pin = { ...previous, patchSha256: hash(patch),
        files: { 'src/runtime.js': hash('new reviewed runtime\n'), 'src/helper.js': hash('reviewed helper\n') } };
    fs.writeFileSync(path.join(frontend, 'patches/video.patch'), patch);
    const pinFile = path.join(frontend, 'scripts/subtitle-runtime-pin.json');
    fs.writeFileSync(pinFile, JSON.stringify(pin));
    return { root, source, frontend, output, previous, pin, pinFile, previousPinFile, previousPatchFile,
        args: { source, frontend, output, previousPinFile, previousPatchFile },
        close: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('reviewed old/new patches reproduce a fresh runtime and preserve every other source byte', () => {
    const h = fixture(); try {
        const before = inventory(h.source), result = stageRuntime(h.args);
        assert.deepEqual(inventory(h.source), before);
        assert.equal(result.verifiedFiles, 2); assert.equal(result.installed, false);
        assert.deepEqual(result.changedFiles, ['src/helper.js', 'src/runtime.js']);
        assert.equal(fs.readFileSync(path.join(h.output, 'src/runtime.js'), 'utf8'), 'new reviewed runtime\n');
        assert.equal(fs.readFileSync(path.join(h.output, 'unchanged.txt'), 'utf8'), 'preserve this exact file\n');
    } finally { h.close(); }
});
test('an existing output is never overwritten', () => {
    const h = fixture(); try { fs.mkdirSync(h.output); assert.throws(() => stageRuntime(h.args), /new directory/); }
    finally { h.close(); }
});
test('a substituted prior patch fails before creating output', () => {
    const h = fixture(); try {
        fs.appendFileSync(h.previousPatchFile, '\nchanged');
        assert.throws(() => stageRuntime(h.args), /Previous patch checksum/);
        assert.equal(fs.existsSync(h.output), false);
    } finally { h.close(); }
});
test('a modified prior runtime fails before creating output', () => {
    const h = fixture(); try {
        fs.appendFileSync(path.join(h.source, 'src/runtime.js'), '\nchanged');
        assert.throws(() => stageRuntime(h.args), /Previous runtime checksum/);
        assert.equal(fs.existsSync(h.output), false);
    } finally { h.close(); }
});
test('upgrades cannot be smuggled through patch staging', () => {
    const h = fixture(); try {
        h.previous.version = '0.0.102'; fs.writeFileSync(h.previousPinFile, JSON.stringify(h.previous));
        assert.throws(() => stageRuntime(h.args), /cannot change/); assert.equal(fs.existsSync(h.output), false);
    } finally { h.close(); }
});
test('source symlinks cannot escape the reviewed package copy', () => {
    const h = fixture(); try {
        fs.symlinkSync(h.previousPatchFile, path.join(h.source, 'outside.txt'));
        assert.throws(() => stageRuntime(h.args), /symbolic link/); assert.equal(fs.existsSync(h.output), false);
    } finally { h.close(); }
});
test('unreviewed changed files prevent a staged runtime from passing', () => {
    const h = fixture(); try {
        const file = path.join(h.frontend, h.pin.patch);
        const extra = 'diff --git a/unchanged.txt b/unchanged.txt\n--- a/unchanged.txt\n+++ b/unchanged.txt\n@@ -1 +1 @@\n-preserve this exact file\n+unexpected edit\n';
        fs.appendFileSync(file, extra); h.pin.patchSha256 = hash(fs.readFileSync(file)); fs.writeFileSync(h.pinFile, JSON.stringify(h.pin));
        assert.throws(() => stageRuntime(h.args), /unreviewed runtime file/);
        assert.equal(fs.readFileSync(path.join(h.source, 'unchanged.txt'), 'utf8'), 'preserve this exact file\n');
    } finally { h.close(); }
});

test('private dependency aliases preserve existing targets without writing their bytes', () => {
    const h = fixture(); try {
        const dependency = path.join(h.root, 'node_modules/fixture-leaf');
        fs.mkdirSync(dependency, { recursive: true });
        fs.writeFileSync(path.join(dependency, 'package.json'), JSON.stringify({ name: 'fixture-leaf', version: '1.2.3', main: 'index.js' }));
        fs.writeFileSync(path.join(dependency, 'index.js'), 'module.exports = 123;\n');
        const file = path.join(h.source, 'package.json'), pkg = JSON.parse(fs.readFileSync(file));
        pkg.dependencies = { 'fixture-leaf': '1.2.3' }; fs.writeFileSync(file, JSON.stringify(pkg));
        const before = inventory(dependency), result = stageRuntime(h.args);
        const link = path.join(h.output, 'node_modules/fixture-leaf');
        assert.ok(fs.lstatSync(link).isSymbolicLink());
        assert.equal(fs.realpathSync(link), fs.realpathSync(dependency));
        assert.equal(result.dependencies[0].version, '1.2.3');
        assert.deepEqual(inventory(dependency), before);
        const { createRequire } = require('node:module');
        assert.equal(createRequire(path.join(h.output, 'package.json')).resolve('fixture-leaf'),
            createRequire(path.join(h.source, 'package.json')).resolve('fixture-leaf'));
    } finally { h.close(); }
});
test('a missing installed dependency fails before output is created', () => {
    const h = fixture(); try {
        const file = path.join(h.source, 'package.json'), pkg = JSON.parse(fs.readFileSync(file));
        pkg.dependencies = { 'streamio-unavailable-staging-fixture-20261117': '1.0.0' }; fs.writeFileSync(file, JSON.stringify(pkg));
        assert.throws(() => stageRuntime(h.args), /Existing dependency is unavailable/);
        assert.equal(fs.existsSync(h.output), false);
    } finally { h.close(); }
});


test('an output parent symlink cannot stage inside the source runtime', () => {
    const h = fixture(); try {
        const alias = path.join(h.root, 'source-alias');
        fs.symlinkSync(h.source, alias, 'dir');
        const output = path.join(alias, 'new-runtime');
        const before = inventory(h.source);
        assert.throws(() => stageRuntime({ ...h.args, output }), /outside the source runtime/);
        assert.equal(fs.existsSync(path.join(h.source, 'new-runtime')), false);
        assert.deepEqual(inventory(h.source), before);
    } finally { h.close(); }
});

test('a safe external parent alias still stages reproducibly without changing source bytes', () => {
    const h = fixture(); try {
        const external = path.join(h.root, 'external');
        fs.mkdirSync(external);
        const alias = path.join(h.root, 'external-alias');
        fs.symlinkSync(external, alias, 'dir');
        const before = inventory(h.source);
        const first = stageRuntime({ ...h.args, output: path.join(alias, 'runtime-a') });
        const second = stageRuntime({ ...h.args, output: path.join(external, 'runtime-b') });
        assert.equal(first.outputInventorySha256, second.outputInventorySha256);
        assert.deepEqual(inventory(h.source), before);
        assert.equal(fs.realpathSync(path.join(alias, 'runtime-a')), fs.realpathSync(path.join(external, 'runtime-a')));
    } finally { h.close(); }
});
