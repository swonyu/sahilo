const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PIN, checkRuntime } = require('../scripts/check-subtitle-runtime.cjs');
const root = process.env.STREMIO_VIDEO_RUNTIME || path.dirname(require.resolve('@stremio/stremio-video/package.json'));
const frontend = path.resolve(__dirname, '..');
function fixture() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subtitle-pin-test-'));
    const runtime = path.join(dir, 'runtime'); fs.mkdirSync(runtime);
    for (const name of ['package.json', ...Object.keys(PIN.files)]) { const dest = path.join(runtime, name); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(path.join(root, name), dest); }
    fs.mkdirSync(path.join(dir, path.dirname(PIN.patch)), { recursive: true }); fs.copyFileSync(path.join(frontend, PIN.patch), path.join(dir, PIN.patch)); fs.copyFileSync(path.join(frontend, 'package.json'), path.join(dir, 'package.json'));
    return { dir, runtime, close: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
test('actual installed patched runtime and historical license match the reviewed pin', () => { assert.equal(checkRuntime(root), 8); });
for (const name of Object.keys(PIN.files)) test('missing or modified ' + name + ' fails closed', () => {
    const h = fixture(); try { const filename = path.join(h.runtime, name); fs.appendFileSync(filename, '\nmodified'); assert.throws(() => checkRuntime(h.runtime, h.dir), /checksum mismatch/); fs.unlinkSync(filename); assert.throws(() => checkRuntime(h.runtime, h.dir)); } finally { h.close(); }
});
test('wrong runtime version and substituted patch fail closed', () => {
    const h = fixture(); try { const file = path.join(h.runtime, 'package.json'), pkg = JSON.parse(fs.readFileSync(file)); pkg.version = '0.0.104'; fs.writeFileSync(file, JSON.stringify(pkg)); assert.throws(() => checkRuntime(h.runtime, h.dir), /Unexpected/); pkg.version = PIN.version; fs.writeFileSync(file, JSON.stringify(pkg)); fs.appendFileSync(path.join(h.dir, PIN.patch), '\nchanged'); assert.throws(() => checkRuntime(h.runtime, h.dir), /checksum mismatch/); } finally { h.close(); }
});
test('symlinked reviewed source and floating dependency are rejected', () => {
    const h = fixture(); try { const name = Object.keys(PIN.files)[0], file = path.join(h.runtime, name); fs.unlinkSync(file); fs.symlinkSync(path.join(root, name), file); assert.throws(() => checkRuntime(h.runtime, h.dir), /regular/); fs.unlinkSync(file); fs.copyFileSync(path.join(root, name), file); const pkg = JSON.parse(fs.readFileSync(path.join(h.dir, 'package.json'))); pkg.dependencies[PIN.package] = '^' + PIN.version; fs.writeFileSync(path.join(h.dir, 'package.json'), JSON.stringify(pkg)); assert.throws(() => checkRuntime(h.runtime, h.dir), /exactly pinned/); } finally { h.close(); }
});
test('package build/start/test gates retain subtitle and PDF checks together', () => {
    const scripts = require('../package.json').scripts;
    for (const script of ['start', 'start-prod', 'build', 'test:unit:node']) assert.match(scripts[script], /^node scripts\/check-subtitle-runtime\.cjs && /);
    for (const script of ['start-prod', 'build']) assert.match(scripts[script], /node scripts\/check-pdfjs-runtime\.cjs/);
    assert.match(scripts.build, /node scripts\/check-pdfjs-runtime\.cjs --output$/);
});

test('scoped renderer replacement remains confined to upstream subtitles and styles the actual returned nodes', () => {
    const vm = require('node:vm');
    class Plugin { constructor(...args) { this.args = args; } }
    const loaded = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(frontend, 'webpack.config.js'), 'utf8'), { __dirname: frontend, module: loaded,
        process: { env: { STREMIO_BUILD_WORKERS: '1', STREMIO_SOURCE_COMMIT: 'fixture' } }, require: Object.assign(function(name) {
            if (name === 'path' || name === 'os' || name === 'fs' || name === 'module') return require(name);
            if (name === '../gateway/release.json') return require('../../gateway/release.json');
            if (name === 'child_process') return {};
            if (name === './package.json') return require('../package.json');
            if (name === './scripts/check-libass-runtime.cjs') return { buildPatterns: () => [] };
            if (name === 'thread-loader') return { warmup() {} };
            if (name === 'webpack') return { NormalModuleReplacementPlugin: Plugin, ProgressPlugin: Plugin, EnvironmentPlugin: Plugin, ProvidePlugin: Plugin };
            if (name === 'workbox-webpack-plugin') return { GenerateSW: Plugin };
            return Plugin;
        }, { resolve: require('node:module').createRequire(path.join(frontend, 'webpack.config.js')).resolve }) });
    const config = loaded.exports({}, { mode: 'production' });
    const rendererPlugin = config.plugins.find(plugin => plugin.args?.[0]?.test?.('./subtitlesRenderer'));
    assert.ok(rendererPlugin, 'The dedicated subtitle renderer replacement is configured');
    const replacement = rendererPlugin.args[1];
    const intended = { context: path.join(root, 'src/withHTMLSubtitles'), request: './subtitlesRenderer' };
    replacement(intended); assert.equal(intended.request, path.join(frontend, 'src/routes/Player/subtitleRenderer.js'));
    const unrelated = { context: '/other/package', request: './subtitlesRenderer' }; replacement(unrelated); assert.equal(unrelated.request, './subtitlesRenderer');
    const nodes = ['مرحبا A', 'Latin'].map(textContent => ({ textContent, style: {}, setAttribute(name, value) { this[name] = value; } }));
    const renderer = { exports: {} }; let received;
    const preview = require('../src/routes/Player/subtitlePreviewModel');
    const previews = []; const unsubscribe = preview.subscribe(value => previews.push(value));
    vm.runInNewContext(fs.readFileSync(intended.request, 'utf8'), { module: renderer, require(name) {
        if (name === './subtitlePreviewModel') return preview;
        if (name === './subtitleCueStyle') return require('../src/routes/Player/subtitleCueStyle');
        return { render(...args) { received = args; return nodes; } };
    } });
    const cues = { times: [1000], 1000: [{ startTime: 1000, text: 'مرحبا A' }] }; const result = renderer.exports.render(cues, 0);
    unsubscribe(); assert.equal(previews[0].text, 'مرحبا A\nLatin'); assert.equal(previews[0].start, 1000, 'cue times retain runtime milliseconds');
    assert.equal(received[0], cues); assert.equal(received[1], 0); assert.equal(result[0], nodes[0]); assert.equal(nodes[0].dir, 'auto'); assert.equal(nodes[0].style.unicodeBidi, 'plaintext'); assert.equal(nodes[0].style.fontFamily, 'Tahoma, Arial, sans-serif'); assert.equal(nodes[1].style.fontFamily, undefined);
});
