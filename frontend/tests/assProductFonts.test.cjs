// Actual application hook, subtitle wrapper and ASS renderer option plumbing.
// The DOM and SubtitlesOctopus constructor are controlled; no native rendering claim.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { harness, response, ass, tick, plain } = require('./helpers/remoteSubtitleHarness.cjs');
const fontImport = '../../../assets/fonts/NotoSansArabic-Regular-2.013.ttf';
const fontPath = '/fonts/NotoSansArabic-Regular-2.013.ttf';
const noto = 'https://app.fixture.invalid' + fontPath;
const liberation = 'blob:owned-embedded-liberation';

function videoHook(pageUrl = 'https://app.fixture.invalid/') {
    const effects = [], calls = [];
    const react = { useRef: current => ({ current }), useState: initial => [initial, () => {}],
        useCallback: fn => fn, useEffect: fn => effects.push(fn) };
    class Video extends EventEmitter { dispatch(action, options) { calls.push({ action, options }); } destroy() {} }
    const filename = path.resolve(__dirname, '../src/routes/Player/useVideo.js'), module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, console, URL, window: { location: { href: pageUrl } }, require(name) {
        if (name === 'react') return react;
        if (name === '@stremio/stremio-video') return Video;
        if (name === 'eventemitter3') return EventEmitter;
        if (name === fontImport) return fontPath;
        throw new Error('Unexpected hook dependency: ' + name);
    } }, { filename });
    const controller = module.exports(); controller.containerRef.current = {};
    const cleanups = effects.map(fn => fn());
    return { controller, calls, close: () => cleanups.forEach(fn => fn?.()) };
}

test('load adds the product Arabic font without changing stream identity, caller options or other commands', () => {
    for (const pageUrl of ['http://127.0.0.1:18080/#/player', 'https://app.fixture.invalid/private/#/player']) {
        const h = videoHook(pageUrl), customFonts = Object.freeze(['/fonts/provider.ttf']);
        const transport = {}, options = Object.freeze({ shellTransport: transport, fonts: customFonts });
        const args = Object.freeze({ stream: Object.freeze({ url: 'https://fixture.invalid/owned.mp4' }), assSubtitlesStyling: false });
        h.controller.load(args, options, {});
        assert.equal(h.calls[0].action.commandArgs, args);
        assert.equal(h.calls[0].options.shellTransport, transport);
        assert.deepEqual(plain(h.calls[0].options.fonts), [new URL(fontPath, pageUrl).href, ...customFonts]);
        assert.equal(options.fonts, customFonts); assert.deepEqual(customFonts, ['/fonts/provider.ttf']);
        h.controller.unload(); assert.equal(h.calls[1].options.fonts, undefined); h.close();
    }
});

test('initial ASS renderer receives product font options for the embedded-track path', () => {
    const fonts = Object.freeze([noto]), h = harness({ styled: true, fonts });
    assert.equal(h.renderers.length, 1); assert.equal(h.renderers[0].options.fonts, fonts); h.dispose();
});

test('replacement browser ASS renderer receives the same product defaults and keeps provider font metadata', async () => {
    const fonts = Object.freeze([noto]), h = harness({ styled: true, fonts });
    const providerFonts = Object.freeze(['/fonts/provider.ttf']);
    h.add('arabic', { ass: true, url: 'https://fixture.invalid/arabic.ass', fonts: providerFonts });
    h.select('arabic'); await tick(); h.requests[0].resolve(response(ass('اختبار الترجمة'))); await tick();
    assert.equal(h.renderers.length, 2); const staged = h.renderers[1];
    assert.equal(staged.options.fonts, fonts);
    assert.deepEqual(plain(staged.loads[0].track.fonts), [...providerFonts]);
    staged.loads[0].resolve(staged.loads[0].track); await tick();
    assert.equal(h.state.selectedExtraSubtitlesTrackId, 'arabic');
    assert.deepEqual(providerFonts, ['/fonts/provider.ttf']); h.dispose();
});

test('ordinary plain captions do not load an ASS renderer or its font URLs', async () => {
    const h = harness({ fonts: [noto] }); await h.ready('plain', 'اختبار الترجمة');
    assert.equal(h.renderers.length, 1); assert.equal(h.renderers[0].loads.length, 0);
    assert.equal(h.text(), 'اختبار الترجمة'); h.dispose();
});

async function rendererOptions(fonts, track) {
    const filename = require.resolve('@stremio/stremio-video/src/withHTMLSubtitles/assRenderer');
    const source = fs.readFileSync(filename, 'utf8');
    assert.equal(source.split('var libassPromise = null;').length, 2);
    const created = [], module = { exports: {} };
    class Element {
        constructor() { this.style = {}; this.children = []; }
        appendChild(child) { child.parentElement = this; this.children.push(child); }
        removeChild(child) { child.parentElement = null; this.children.splice(this.children.indexOf(child), 1); }
    }
    class Octopus {
        constructor(options) { created.push(options); queueMicrotask(() => options.onReady()); }
        resize() {} setCurrentTime() {} setTrack() {} dispose() {}
    }
    const libass = { SubtitlesOctopus: Octopus, fallbackFont: liberation, workerOptions: { workerUrl: 'blob:owned-worker' } };
    vm.runInNewContext(source.replace('var libassPromise = null;', 'var libassPromise = Promise.resolve(testLibass);'), {
        module, testLibass: libass, HTMLElement: Element, window: { devicePixelRatio: 1 },
        document: { createElement: () => new Element() }, console, performance, queueMicrotask,
        requestAnimationFrame: () => 1, cancelAnimationFrame() {},
        require(name) { assert.equal(name, './getContentRect'); return () => ({ left: 0, top: 0, width: 640, height: 360 }); }
    }, { filename });
    const container = new Element(), renderer = module.exports({ containerElement: container, fonts });
    assert.equal(created.length, 0, 'no font consumer is created before a styled track loads');
    const loaded = await renderer.load(track, ass('اختبار الترجمة'));
    assert.equal(loaded, track); assert.equal(created.length, 1);
    const options = created[0]; await renderer.destroy(); assert.equal(container.children.length, 0);
    return options;
}

const cases = [
    ['existing Latin fallback remains first', undefined, undefined, [liberation]],
    ['product Noto is registered when a track supplies no fonts', [noto], undefined, [liberation, noto]],
    ['an empty provider list cannot discard the product fallback', [noto], [], [liberation, noto]],
    ['provider fonts augment product defaults in their original order', [noto], ['/fonts/provider-a.ttf', '/fonts/provider-b.ttf'], [liberation, noto, '/fonts/provider-a.ttf', '/fonts/provider-b.ttf']],
    ['duplicate URLs load once and distinct query URLs remain distinct', [noto, noto, '/font.ttf?a=1'], [liberation, noto, '/font.ttf?a=1', '/font.ttf?a=2'], [liberation, noto, '/font.ttf?a=1', '/font.ttf?a=2']],
    ['provider-only input retains its existing support', undefined, ['/fonts/provider.ttf'], [liberation, '/fonts/provider.ttf']],
];
for (const [name, input, supplied, expected] of cases) test(name, async () => {
    const fonts = input && Object.freeze([...input]), trackFonts = supplied && Object.freeze([...supplied]);
    const availableFonts = Object.freeze({ 'provider family': '/fonts/provider.ttf' });
    const track = Object.freeze({ id: 'owned-arabic', fonts: trackFonts, availableFonts });
    const result = await rendererOptions(fonts, track);
    assert.equal(result.fallbackFont, liberation); assert.deepEqual(plain(result.fonts), expected);
    assert.equal(result.availableFonts, availableFonts); assert.equal(track.fonts, trackFonts);
    if (fonts) assert.deepEqual([...fonts], input);
    if (trackFonts) assert.deepEqual([...trackFonts], supplied);
});

test('the shipped font and license retain upstream bytes and the font remains outside precache', () => {
    const frontend = path.resolve(__dirname, '..'), directory = path.join(frontend, 'assets/fonts');
    const provenance = JSON.parse(fs.readFileSync(path.join(directory, 'NotoSansArabic-2.013-provenance.json'), 'utf8'));
    const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
    assert.equal(hash(fs.readFileSync(path.join(directory, provenance.file))), '7ed3fe069312aceac454f17cf613a30f95271d6ed7ce58005ed4d016bd3823d7');
    assert.equal(hash(fs.readFileSync(path.join(directory, provenance.license.file))), 'a7a5a25eb188bf1cd96982030d53e23c33485c69b1044a562254226857ee13af');
    const config = fs.readFileSync(path.join(frontend, 'webpack.config.js'), 'utf8');
    const line = config.split(/\r?\n/).find(value => value.includes('exclude: [') && value.includes('^manifest.*'));
    const exclusions = vm.runInNewContext(line.trim().replace(/^exclude: /, '').replace(/,$/, ''));
    assert.ok(exclusions.some(rule => rule.test(fontPath.slice(1))));
    assert.ok(!exclusions.some(rule => rule.test('fonts/PlusJakartaSans.ttf')));
    assert.ok(config.includes('assets/fonts/NotoSansArabic-2.013-OFL.txt'));
    assert.ok(config.includes('assets/fonts/NotoSansArabic-2.013-provenance.json'));
});
