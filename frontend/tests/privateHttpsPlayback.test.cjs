const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { findPlayerEffect } = require('./helpers/playerSourceEffects.cjs');
const { createPlaybackLoadGate } = require('../src/routes/Player/playbackRecovery');
const { getPrivateHttpsPlaybackSettings } = require('../src/routes/Player/privateHttpsPlayback');
const convertStream = require('@stremio/stremio-video/src/withStreamingServer/convertStream');
const createTorrent = require('@stremio/stremio-video/src/withStreamingServer/createTorrent');
const buildProxyUrl = require('@stremio/stremio-video/src/withStreamingServer/buildProxyUrl');
const subtitleTypes = require('@stremio/stremio-video/src/withHTMLSubtitles/subtitleTypes');

// Execute the actual Player load effect and installed media/subtitle builders.
// Controlled streams and transport reads do not establish Safari or live-provider playback.
const pageOrigin = 'https://streamio.fixture.invalid';
const serverURL = pageOrigin + '/server/';
const httpMedia = 'http://media.example.com/movie.mp4?fixture=1&part=2';
const httpsMedia = 'https://media.example.com/movie.mp4';
const playerFile = path.join(__dirname, '../src/routes/Player/Player.js');
const playerText = fs.readFileSync(playerFile, 'utf8');
const playerAst = ts.createSourceFile(playerFile, playerText, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JSX);
const loadSource = findPlayerEffect(playerAst, null, 'loadVideo').callback.getText(playerAst);

function fixture(options = {}) {
    const loads = [];
    const env = {
        getPrivateHttpsPlaybackSettings,
        window: { location: { origin: options.pageOrigin ?? pageOrigin } },
        playbackLoadGate: { current: createPlaybackLoadGate() },
        streamSubtitles: [], forceTranscoding: false, casting: options.casting ?? false,
        cancelKeyboardSeek() {}, playbackAllowed: true, waitingForStreamingServer: false, setError() {},
        video: { unload() {}, load(args, _options, selected) { loads.push({ args, selected }); } },
        isEpg: false, settings: Object.freeze({ proxyStreamsEnabled: false }),
        platform: { name: 'web', shell: { active: false, capabilities: {} } },
        services: { chromecast: { active: false } }, introStart: { current: null },
    };
    env.loadVideo = env.video.load;
    env.unloadVideo = env.video.unload;
    const effect = vm.runInNewContext('(' + loadSource + ')', env);
    const select = (stream, selectedServer = serverURL) => {
        const selected = { stream, streamRequest: null };
        env.player = { selected, stream: { type: 'Ready', content: stream }, libraryItem: null, seriesInfo: null };
        env.streamingServer = { baseUrl: selectedServer ? selectedServer.replace(/\/$/, '') : null,
            selected: { transportUrl: selectedServer } };
    };
    select(options.stream ?? { url: httpMedia }, Object.hasOwn(options, 'serverURL') ? options.serverURL : serverURL);
    return { env, loads, select, load() { effect(); return loads.at(-1).args; } };
}

function parsedSourceProxy(value) {
    const parsed = new URL(value);
    assert.equal(parsed.origin, pageOrigin);
    assert.ok(parsed.pathname.startsWith('/proxy/'));
    const boundary = parsed.pathname.indexOf('/', '/proxy/'.length);
    return { parsed, options: new URLSearchParams(parsed.pathname.slice('/proxy/'.length, boundary)) };
}

test('actual Player routes plain HTTP media through the selected private HTTPS proxy per load', async () => {
    const f = fixture();
    const args = f.load();
    assert.deepEqual(args.streamingServerSettings, { proxyInsecureSubtitles: true, proxyStreamsEnabled: true });
    assert.equal(args.streamingServerURL, serverURL);
    assert.equal(f.loads[0].selected, f.env.player.selected);
    const converted = await convertStream(args.streamingServerURL, args.stream, args.seriesInfo, args.streamingServerSettings);
    const { parsed, options } = parsedSourceProxy(converted.url);
    assert.equal(options.get('d'), new URL(httpMedia).origin);
    assert.equal(parsed.search, new URL(httpMedia).search, 'source query remains intact');
    assert.equal(f.env.settings.proxyStreamsEnabled, false, 'saved local privacy setting is untouched');
});

test('HTTPS primary media remains direct while insecure-caption adaptation stays enabled', async () => {
    const args = fixture({ stream: { url: httpsMedia } }).load();
    assert.deepEqual(args.streamingServerSettings, { proxyInsecureSubtitles: true });
    assert.equal(Object.hasOwn(args.streamingServerSettings, 'proxyStreamsEnabled'), false);
    const converted = await convertStream(args.streamingServerURL, args.stream, null, args.streamingServerSettings);
    assert.equal(converted.url, httpsMedia);
});

test('indexed torrent media keeps its existing HTTPS builder without a media proxy override', async () => {
    const hash = 'a'.repeat(40), stream = { infoHash: hash, fileIdx: 2 };
    const args = fixture({ stream }).load();
    assert.equal(Object.hasOwn(args.streamingServerSettings, 'proxyStreamsEnabled'), false);
    const torrent = await createTorrent(args.streamingServerURL, hash, 2, []);
    assert.equal(torrent.url, pageOrigin + '/' + hash + '/2');
});

test('private proxy policy rejects every nonexact server boundary without changing direct media', async () => {
    for (const options of [
        { pageOrigin: 'http://127.0.0.1:18080', serverURL: 'http://127.0.0.1:18080/server/' },
        { serverURL: null }, { casting: true },
        { serverURL: 'https://other.fixture.invalid/server/' },
        { serverURL: pageOrigin + '/server' }, { serverURL: pageOrigin + '/server//' },
        { serverURL: pageOrigin + '/other/../server/' }, { serverURL: pageOrigin + '/%73erver/' },
        { serverURL: pageOrigin + '/server/?' }, { serverURL: pageOrigin + '/server/?mode=1' },
        { serverURL: pageOrigin + '/server/#' }, { serverURL: pageOrigin + '/server/#fragment' },
        { serverURL: 'https://user@streamio.fixture.invalid/server/' },
        { serverURL: 'https://user:secret@streamio.fixture.invalid/server/' },
        { serverURL: 'https://streamio.fixture.invalid:443/server/' },
        { serverURL: 'https://STREAMIO.fixture.invalid/server/' },
        { serverURL: '//streamio.fixture.invalid/server/' },
        { serverURL: ' ' + serverURL }, { serverURL: serverURL + '\n' },
    ]) {
        const args = fixture(options).load();
        assert.equal(args.streamingServerSettings, undefined, JSON.stringify(options));
        const converted = await convertStream(serverURL, { url: httpMedia }, null, args.streamingServerSettings);
        assert.equal(converted.url, httpMedia);
    }
});

test('page origin must itself be canonical HTTPS and own the selected server exactly', () => {
    for (const origin of [
        pageOrigin + '/', pageOrigin + '?x=1', pageOrigin + '#x',
        'https://user@streamio.fixture.invalid', 'https://streamio.fixture.invalid:443',
        'https://STREAMIO.fixture.invalid', ' ' + pageOrigin, 'not-a-url',
    ]) {
        const args = fixture({ pageOrigin: origin, serverURL: origin + '/server/' }).load();
        assert.equal(args.streamingServerSettings, undefined, origin);
    }
    const explicitPort = 'https://streamio.fixture.invalid:8443';
    assert.deepEqual(fixture({ pageOrigin: explicitPort, serverURL: explicitPort + '/server/' }).load().streamingServerSettings,
        { proxyInsecureSubtitles: true, proxyStreamsEnabled: true });
});

test('non-HTTP, missing and invalid source URLs never acquire the media proxy override', () => {
    for (const stream of [{}, { url: httpsMedia }, { url: 'blob:https://streamio.fixture.invalid/fixture' },
        { url: 'data:video/mp4;base64,AAAA' }, { url: 'magnet:?xt=urn:btih:' + 'a'.repeat(40) },
        { url: 'not a URL' }, { url: null }]) {
        const settings = fixture({ stream }).load().streamingServerSettings;
        assert.deepEqual(settings, { proxyInsecureSubtitles: true });
        assert.equal(Object.hasOwn(settings, 'proxyStreamsEnabled'), false);
    }
});

test('source and server replacements receive fresh policy without retaining the prior HTTP override', () => {
    const f = fixture(), first = f.load();
    f.select({ url: httpsMedia });
    const second = f.load();
    assert.notEqual(second.streamingServerSettings, first.streamingServerSettings);
    assert.deepEqual(second.streamingServerSettings, { proxyInsecureSubtitles: true });
    f.select({ url: httpMedia }, 'http://127.0.0.1:18080/server/');
    const local = f.load();
    assert.equal(local.streamingServerSettings, undefined);
    assert.equal(first.streamingServerSettings.proxyStreamsEnabled, true, 'old args are not rewritten for a new source');
    assert.equal(first.stream.url, httpMedia);
    assert.equal(second.stream.url, httpsMedia);
    assert.equal(f.env.settings.proxyStreamsEnabled, false);
});

function runtimeSource(moduleName) {
    const filename = require.resolve(moduleName);
    const text = fs.readFileSync(filename, 'utf8');
    return ts.createSourceFile(filename, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
}
const streamingAst = runtimeSource('@stremio/stremio-video/src/withStreamingServer/withStreamingServer');
const subtitleAst = runtimeSource('@stremio/stremio-video/src/withHTMLSubtitles/withHTMLSubtitles');
function findNodes(ast, predicate) {
    const found = [];
    (function visit(node) { if (predicate(node)) found.push(node); ts.forEachChild(node, visit); })(ast);
    return found;
}
function functionText(ast, name) {
    const found = findNodes(ast, node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.equal(found.length, 1, 'Execute the unique actual ' + name + ' function');
    return found[0].getText(ast);
}
const prepareText = functionText(streamingAst, 'prepareSubtitleTrack');
const prepareCalls = findNodes(streamingAst, node => ts.isCallExpression(node)
    && ts.isIdentifier(node.expression) && node.expression.text === 'prepareSubtitleTrack');
assert.equal(prepareCalls.length, 2, 'Both initial and later caption preparation paths remain covered');
function prepare(track, args, scope) {
    const calls = prepareCalls.filter(node => node.arguments.some(argument =>
        ts.isPropertyAccessExpression(argument) && ts.isIdentifier(argument.expression)
        && argument.expression.text === scope));
    assert.equal(calls.length, 1, 'Execute the exact ' + scope + ' subtitle call site');
    return vm.runInNewContext(prepareText + '\n' + calls[0].getText(streamingAst),
        { track, commandArgs: args, loadArgs: args, URL, URLSearchParams, buildProxyUrl, subtitleTypes });
}

for (const scope of ['commandArgs', 'loadArgs']) {
    test(scope + ': actual insecure SRT fallback stays on the HTTPS proxy with an HTTPS primary movie', async () => {
        const args = fixture({ stream: { url: httpsMedia } }).load();
        const original = Object.freeze({ id: 'caption', lang: 'eng', url: 'http://captions.example.com/movie.srt?fixture=1' });
        const track = prepare(original, args, scope);
        assert.equal(new URL(track.url).origin, pageOrigin);
        const fallback = parsedSourceProxy(track.fallbackUrl);
        assert.equal(fallback.options.get('d'), 'http://captions.example.com');
        assert.equal(fallback.parsed.search, '?fixture=1');
        let read;
        const getData = vm.runInNewContext('(' + functionText(subtitleAst, 'getSubtitlesData') + ')', {
            decodeSubtitles: () => 'fixture cues', fetch() { throw Error('No network allowed'); },
        });
        await getData(track, true, { read: async value => { read = value; return new ArrayBuffer(0); }, check() {} });
        assert.equal(read, track.fallbackUrl);
        assert.equal(new URL(read).protocol, 'https:');
        assert.equal(original.url, 'http://captions.example.com/movie.srt?fixture=1');
    });

    test(scope + ': subtitle conversion stays at the server root and preserves the full encoded source', () => {
        const source = 'https://captions.example.com/اسم%20الفيلم.srt?token=a%2Bb&lang=ar+en#part';
        const args = fixture({ serverURL: serverURL + 'nested/?previous=1#old' }).load();
        const track = prepare({ id: 'subtitle', lang: 'ara', url: source }, args, scope);
        const primary = new URL(track.url);
        assert.equal(primary.origin, pageOrigin);
        assert.equal(primary.pathname, '/subtitles.vtt');
        assert.deepEqual([...primary.searchParams], [['from', source]]);
        assert.equal(primary.hash, '');
        assert.equal(track.fallbackUrl, source);
    });

    test(scope + ': actual HTTP ASS uses the HTTPS primary proxy without an insecure or duplicate fallback', () => {
        const args = fixture({ stream: { url: httpsMedia } }).load();
        const original = { id: 'ass', lang: 'ara', url: 'http://captions.example.com/movie.ass' };
        const track = prepare(original, args, scope);
        assert.equal(parsedSourceProxy(track.url).options.get('d'), 'http://captions.example.com');
        assert.equal(track.fallbackUrl, null);
    });
}

test('caption policy ends with its load and preserves HTTPS, local HTTP and imported caption behavior', () => {
    const privateArgs = fixture().load(), localArgs = fixture({
        pageOrigin: 'http://127.0.0.1:18080', serverURL: 'http://127.0.0.1:18080/server/',
    }).load();
    const insecure = { id: 'srt', url: 'http://captions.example.com/movie.srt' };
    assert.equal(new URL(prepare(insecure, privateArgs, 'loadArgs').fallbackUrl).protocol, 'https:');
    assert.equal(prepare(insecure, localArgs, 'loadArgs').fallbackUrl, insecure.url);
    for (const track of [
        { id: 'https', url: 'https://captions.example.com/movie.srt' },
        { id: 'blob', url: 'blob:https://streamio.fixture.invalid/fixture' },
        { id: 'local', buffer: new ArrayBuffer(4) },
    ]) {
        assert.equal(prepare(track, privateArgs, 'loadArgs').fallbackUrl, track.url);
    }
});
