#!/usr/bin/env node
// Replay two reviewed pnpm patches into a NEW directory. Never edit an installed runtime.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { checkRuntime } = require('./check-subtitle-runtime.cjs');

const FRONTEND = path.resolve(__dirname, '..');
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function regularBytes(filename) {
    if (!fs.lstatSync(filename).isFile()) throw new Error('Expected a regular file: ' + path.basename(filename));
    return fs.readFileSync(filename);
}
function filePath(root, name) {
    if (path.isAbsolute(name) || name.split(/[\\/]/).some(part => part === '..' || part === '')) throw new Error('Unsafe runtime path');
    return path.join(root, name);
}
function inventory(root) {
    const result = {};
    function walk(relative = '') {
        for (const name of fs.readdirSync(path.join(root, relative)).sort()) {
            if (!relative && name === 'node_modules') continue; // Dependency links are recorded separately.
            const entry = path.join(relative, name), filename = path.join(root, entry);
            const stat = fs.lstatSync(filename);
            if (stat.isSymbolicLink()) throw new Error('Runtime contains a symbolic link: ' + entry);
            if (stat.isDirectory()) walk(entry);
            else if (stat.isFile()) result[entry.split(path.sep).join('/')] = sha256(fs.readFileSync(filename));
            else throw new Error('Runtime contains a non-regular entry: ' + entry);
        }
    }
    walk(); return result;
}

function existingDependencies(source, pkg) {
    return Object.keys(pkg.dependencies || {}).sort().map(name => {
        if (!/^(@[^/]+\/)?[^/]+$/.test(name) || name === '..') throw new Error('Unsafe dependency name');
        let directory = source;
        while (true) {
            const candidate = path.join(directory, 'node_modules', name);
            if (fs.existsSync(candidate)) {
                const target = fs.realpathSync(candidate);
                const bytes = regularBytes(path.join(target, 'package.json'));
                const dependency = JSON.parse(bytes);
                return { name, target, version: dependency.version, packageJsonSha256: sha256(bytes) };
            }
            const parent = path.dirname(directory);
            if (parent === directory) throw new Error('Existing dependency is unavailable: ' + name);
            directory = parent;
        }
    });
}

function stageRuntime({ source, previousPinFile, previousPatchFile, output, frontend = FRONTEND }) {
    source = fs.realpathSync(source);
    previousPatchFile = path.resolve(previousPatchFile);
    output = path.resolve(output);
    // Resolve existing ancestors before checking the source boundary; parent symlinks can alias it.
    output = path.join(fs.realpathSync(path.dirname(output)), path.basename(output));
    if (fs.existsSync(output)) throw new Error('Output must be a new directory');
    if (output.startsWith(source + path.sep)) throw new Error('Output must be outside the source runtime');
    const previous = JSON.parse(regularBytes(previousPinFile));
    const pin = JSON.parse(regularBytes(path.join(frontend, 'scripts/subtitle-runtime-pin.json')));
    if (previous.package !== pin.package || previous.version !== pin.version || previous.integrity !== pin.integrity) {
        throw new Error('Patch staging cannot change the package, version or upstream integrity');
    }
    const pkg = JSON.parse(regularBytes(path.join(source, 'package.json')));
    if (pkg.name !== pin.package || pkg.version !== pin.version || pkg.license !== 'MIT') throw new Error('Unexpected source runtime package');
    if (sha256(regularBytes(previousPatchFile)) !== previous.patchSha256) throw new Error('Previous patch checksum mismatch');
    for (const [name, digest] of Object.entries(previous.files)) {
        if (sha256(regularBytes(filePath(source, name))) !== digest) throw new Error('Previous runtime checksum mismatch: ' + name);
    }
    const patchFile = filePath(frontend, pin.patch);
    if (sha256(regularBytes(patchFile)) !== pin.patchSha256) throw new Error('Current patch checksum mismatch');
    const before = inventory(source);
    const dependencies = existingDependencies(source, pkg);
    // Copy regular package files; never copy hardlinks or an installed dependency tree.
    fs.mkdirSync(output);
    for (const name of Object.keys(before)) {
        const filename = filePath(output, name);
        fs.mkdirSync(path.dirname(filename), { recursive: true });
        fs.copyFileSync(filePath(source, name), filename);
    }
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
    // Without this boundary, git apply in an ignored worktree subdirectory can silently skip paths.
    env.GIT_CEILING_DIRECTORIES = path.dirname(output);
    const git = args => {
        const result = spawnSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd: output, env, encoding: 'utf8' });
        if (result.error) throw result.error;
        if (result.status !== 0) throw new Error('Patch replay failed: ' + (result.stderr || result.stdout).trim());
    };
    const discovery = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: output, env, encoding: 'utf8' });
    if (discovery.status === 0) throw new Error('Staged package must be outside git discovery');
    git(['apply', '--reverse', '--check', previousPatchFile]);
    git(['apply', '--reverse', previousPatchFile]);
    git(['apply', '--check', patchFile]);
    git(['apply', patchFile]);
    const verifiedFiles = checkRuntime(output, frontend, pin);
    const after = inventory(output);
    const changedFiles = [...new Set([...Object.keys(before), ...Object.keys(after)])]
        .filter(name => before[name] !== after[name]).sort();
    for (const name of changedFiles) {
        if (!Object.hasOwn(pin.files, name)) throw new Error('Patch changed an unreviewed runtime file: ' + name);
    }
    // Private aliases retain the installed package's exact dependency resolution.
    // Their targets, the old pnpm slot, and package-manager metadata are never edited.
    for (const dependency of dependencies) {
        const link = filePath(path.join(output, 'node_modules'), dependency.name);
        fs.mkdirSync(path.dirname(link), { recursive: true });
        fs.symlinkSync(dependency.target, link, 'dir');
    }
    return {
        package: pin.package, version: pin.version,
        previousPatchSha256: previous.patchSha256, patchSha256: pin.patchSha256,
        sourceInventorySha256: sha256(JSON.stringify(before)), outputInventorySha256: sha256(JSON.stringify(after)),
        sourceFileCount: Object.keys(before).length, outputFileCount: Object.keys(after).length,
        changedFiles, verifiedFiles, dependencies, installed: false
    };
}
if (require.main === module) {
    try {
        const args = process.argv.slice(2), values = {};
        const flags = { '--source': 'source', '--previous-pin': 'previousPinFile', '--previous-patch': 'previousPatchFile', '--output': 'output' };
        if (args.length !== 8) throw new Error('Use --source DIR --previous-pin FILE --previous-patch FILE --output NEW_DIR');
        for (let i = 0; i < args.length; i += 2) {
            if (!flags[args[i]] || values[flags[args[i]]]) throw new Error('Unexpected or duplicate staging argument');
            values[flags[args[i]]] = args[i + 1];
        }
        console.log(JSON.stringify(stageRuntime(values), null, 2));
    } catch (error) {
        console.error('Video runtime staging failed: ' + error.message + '\nNo installed runtime was changed. Do not use an incomplete output directory.');
        process.exitCode = 1;
    }
}
module.exports = { stageRuntime, inventory };
