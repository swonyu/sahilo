const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const frontend = path.join(__dirname, '..');
const videoRequire = createRequire(require.resolve('@stremio/stremio-video/package.json'));
const workerPath = videoRequire.resolve('hls.js/dist/hls.worker.js');
const upstream = videoRequire('./src/HTMLVideo/hlsConfig.js');
const configPath = path.join(frontend, 'webpack.config.js');
function webpackConfig() {
    const originalRequire = createRequire(configPath);
    const plugin = kind => class { constructor(...args) { this.kind = kind; this.args = args; } };
    const webpack = Object.fromEntries(['NormalModuleReplacementPlugin', 'ProgressPlugin', 'EnvironmentPlugin', 'ProvidePlugin'].map(name => [name, plugin(name)]));
    const substitutes = {
        webpack,
        'thread-loader': { warmup() {} },
        './scripts/check-libass-runtime.cjs': { buildPatterns: () => [] },
        'html-webpack-plugin': plugin('HtmlWebPackPlugin'),
        'mini-css-extract-plugin': Object.assign(plugin('MiniCssExtractPlugin'), { loader: 'css-extract' }),
        'workbox-webpack-plugin': { GenerateSW: plugin('GenerateSW') },
        'copy-webpack-plugin': plugin('CopyWebpackPlugin'),
        'terser-webpack-plugin': plugin('TerserPlugin'),
    };
    const requireModule = id => substitutes[id] || originalRequire(id);
    requireModule.resolve = originalRequire.resolve;
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(configPath, 'utf8'), { module, exports: module.exports, require: requireModule,
        __dirname: frontend, process: { env: { STREMIO_SOURCE_COMMIT: 'b'.repeat(40), STREMIO_BUILD_WORKERS: '1', SERVICE_WORKER_DISABLED: 'true' } } }, { filename: configPath });
    return module.exports({}, { mode: 'production' });
}

test('only the HTML video HLS config receives the pinned dedicated worker configuration', () => {
    const config = webpackConfig();
    const replacement = config.plugins.find(plugin => plugin.kind === 'NormalModuleReplacementPlugin' && plugin.args[0].test('./hlsConfig'));
    assert.ok(replacement, 'Configure the production HTML player to use the dedicated worker instead of stringifying a minified closure');
    const resource = { context: path.join(path.dirname(videoRequire.resolve('./src/HTMLVideo/HTMLVideo.js'))), request: './hlsConfig' };
    replacement.args[1](resource);
    assert.equal(resource.request, path.join(frontend, 'src/routes/Player/hlsConfig.js'));
    const unrelated = { context: path.join(frontend, 'src/unrelated'), request: './hlsConfig' };
    replacement.args[1](unrelated);
    assert.equal(unrelated.request, './hlsConfig');
});

test('worker configuration preserves upstream settings and keeps background transmuxing enabled', () => {
    const filename = path.join(frontend, 'src/routes/Player/hlsConfig.js');
    const module = { exports: {} }, emitted = '/' + 'b'.repeat(40) + '/workers/hls.0123456789ab.js';
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, exports: module.exports,
        require: id => id === 'streamio-hls-worker' ? emitted : createRequire(filename)(id) }, { filename });
    assert.equal(module.exports.workerPath, emitted);
    assert.equal(module.exports.enableWorker, true);
    for (const [key, value] of Object.entries(upstream)) assert.equal(module.exports[key], value, key + ' keeps the installed upstream configuration');
});

test('the exact installed worker has a commit-scoped immutable URL and bypasses the app minifier', () => {
    const config = webpackConfig();
    assert.equal(config.resolve.alias['streamio-hls-worker$'], workerPath);
    const rule = config.module.rules.find(rule => rule.type === 'asset/resource' && rule.include === workerPath);
    assert.ok(rule, 'Emit the existing pinned worker artifact as a resource');
    assert.equal(rule.generator.filename, 'b'.repeat(40) + '/workers/hls.[contenthash:12].js');
    const output = rule.generator.filename.replace('[contenthash:12]', '0123456789ab');
    const terser = config.optimization.minimizer.find(plugin => plugin.kind === 'TerserPlugin').args[0];
    const exclusions = [].concat(terser.exclude);
    assert.ok(exclusions.some(pattern => pattern.test(output)), 'The prebuilt worker must remain byte for byte intact');
    assert.equal(exclusions.some(pattern => pattern.test('b'.repeat(40) + '/scripts/main.0123456789ab.js')), false);
    const copy = config.plugins.find(plugin => plugin.kind === 'CopyWebpackPlugin').args[0];
    const license = copy.patterns.find(pattern => pattern.to === 'b'.repeat(40) + '/licenses/hls-Apache-2.0.txt');
    assert.ok(license);
    assert.equal(license.from, path.join(path.dirname(videoRequire.resolve('hls.js/package.json')), 'LICENSE'));
    assert.match(fs.readFileSync(license.from, 'utf8'), /Apache License/);
});

function startWorker(id) {
    const messages = [];
    let listener;
    const self = { Date, performance, crypto: globalThis.crypto, addEventListener: (event, fn) => {
        if (event === 'message') listener = fn;
    }, postMessage: message => messages.push(message) };
    const context = vm.createContext({ self, performance, Date, console,
        navigator: { userAgent: 'Mozilla/5.0 Chrome/157.0.0.0 Safari/537.36' } });
    vm.runInContext(fs.readFileSync(workerPath, 'utf8'), context, { filename: workerPath });
    assert.equal(typeof listener, 'function');
    const send = data => listener({ data });
    send({ cmd: 'init', typeSupported: { mpeg: true, mp3: true, ac3: false }, vendor: 'Google Inc.', id,
        config: JSON.stringify({ ...videoRequire('hls.js').DefaultConfig, ...upstream }) });
    assert.ok(messages.some(message => message.event === 'init'));
    return { send, messages };
}

// Generate a short black frame sequence and sine tone in memory. No remote or recorded media.
function syntheticTransportStream(track) {
    const args = track === 'video'
        ? ['-i', 'color=black:size=640x360:rate=24:duration=1', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-bf', '0']
        : ['-i', 'sine=frequency=440:sample_rate=48000:duration=1', '-vn', '-c:a', 'aac'];
    return require('node:child_process').execFileSync('ffmpeg',
        ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', ...args, '-f', 'mpegts', 'pipe:1'],
        { timeout: 15000, maxBuffer: 2 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

for (const [id, track] of [['main', 'video'], ['audio', 'audio']]) {
    test('the isolated pinned worker initializes and transmuxes synthetic ' + track + ' without outer bundle variables', () => {
        const { send, messages } = startWorker(id);
        send({ cmd: 'configure', config: { audioCodec: 'mp4a.40.2', videoCodec: 'avc1.640016', duration: 30,
            defaultInitPts: id === 'audio' ? { baseTime: 141000, timescale: 90000 } : null } });
        const bytes = syntheticTransportStream(track);
        send({ cmd: 'demux', data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), decryptdata: null,
            chunkMeta: { sn: 0, level: 0, part: -1, transmuxing: {} },
            state: { discontinuity: true, contiguous: false, accurateTimeOffset: true, trackSwitch: true, timeOffset: 0, initSegmentChange: true } });
        assert.equal(messages.some(message => message.event === 'hlsError'), false);
        const result = messages.find(message => message.event === 'transmuxComplete')?.data.remuxResult;
        assert.ok(result?.[track]?.nb > 0, 'Decoded media samples are produced');
        assert.ok(result.initSegment.tracks[track].initSegment.byteLength > 0);
        if (track === 'video') assert.equal(result.initSegment.tracks.video.metadata.width, 640);
    });
}
