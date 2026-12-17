const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const filename = path.join(__dirname, '../src/routes/Player/useMediaSession.ts');
const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const artworkUrl = 'https://example.invalid/fixture-logo.png';

// Execute the actual hook's effects with local browser/shell recording doubles.
// This checks published metadata and action wiring, not native OS presentation.
function mount({ video = {}, selectedId = 'video', nextVideo = null, shellActive = true, browser = true } = {}) {
    const effects = [], messages = [], calls = [], actions = new Map(), listeners = new Map();
    const mediaSession = {
        metadata: null, playbackState: 'none',
        setActionHandler: (action, handler) => actions.set(action, handler),
    };
    const shell = {
        active: shellActive,
        send: (event, payload) => messages.push([event, structuredClone(payload)]),
        on: (event, listener) => listeners.set(event, listener),
        off: (event, listener) => { if (listeners.get(event) === listener) listeners.delete(event); },
    };
    const dependencies = {
        react: { useEffect: effect => effects.push(effect) },
        'stremio/common': { usePlatform: () => ({ shell }) },
    };
    const module = { exports: {} };
    vm.runInNewContext(code, {
        module, exports: module.exports,
        navigator: browser ? { mediaSession } : {},
        MediaMetadata: class {
            constructor(value) { Object.assign(this, structuredClone(value)); }
        },
        require(name) {
            assert.ok(Object.hasOwn(dependencies, name), 'Unexpected hook dependency: ' + name);
            return dependencies[name];
        },
    }, { filename });
    module.exports.default({ loaded: true, paused: false }, {
        metaItem: { type: 'Ready', content: {
            name: 'Fixture series', logo: artworkUrl,
            videos: [{ id: 'video', title: 'Fixture title', ...video }],
        } },
        selected: { streamRequest: { path: { id: selectedId } } },
        nextVideo,
    }, false, () => calls.push('play'), () => calls.push('pause'), () => calls.push('next'));
    const cleanups = effects.map(effect => effect());
    return {
        mediaSession, messages, calls, actions, listeners,
        shellMetadata: () => messages.find(([event]) => event === 'media.metadata')?.[1],
        cleanup: () => cleanups.splice(0).forEach(cleanup => cleanup?.()),
    };
}

const titleCases = [
    ['no episode coordinates', {}, 'Fixture title'],
    ['season only', { season: 2 }, 'Fixture title'],
    ['episode only', { episode: 3 }, 'Fixture title'],
    ['season-zero special', { season: 0, episode: 1 }, 'Fixture title (0x1)'],
    ['episode zero', { season: 1, episode: 0 }, 'Fixture title (1x0)'],
    ['both coordinates zero', { season: 0, episode: 0 }, 'Fixture title (0x0)'],
    ['ordinary episode', { season: 1, episode: 2 }, 'Fixture title (1x2)'],
    ['Arabic title', { title: 'حلقة خاصة', season: 0, episode: 1 }, 'حلقة خاصة (0x1)'],
];
for (const [name, video, expected] of titleCases) {
    test('browser and shell media metadata preserve the title for ' + name, t => {
        const h = mount({ video });
        t.after(h.cleanup);
        assert.equal(h.mediaSession.metadata.title, expected);
        assert.equal(h.shellMetadata().title, expected);
        assert.equal(h.mediaSession.metadata.artist, 'Fixture series');
    });
}

test('an unmatched selected video keeps the parent title and artwork fallback', t => {
    const h = mount({ selectedId: 'unmatched' });
    t.after(h.cleanup);
    assert.equal(h.mediaSession.metadata.title, 'Fixture series');
    assert.equal(h.mediaSession.metadata.artist, undefined);
    assert.deepEqual(h.mediaSession.metadata.artwork, [{ src: artworkUrl }]);
    assert.deepEqual(h.shellMetadata(), { title: 'Fixture series', artist: undefined, artUrl: artworkUrl });
});

test('ordinary episode metadata keeps artwork, playback actions and their cleanup', t => {
    const h = mount({ video: { season: 1, episode: 2 }, nextVideo: { id: 'next' } });
    t.after(h.cleanup);
    assert.equal(h.mediaSession.playbackState, 'playing');
    assert.deepEqual(h.mediaSession.metadata.artwork, [{ src: artworkUrl }]);
    assert.deepEqual(h.shellMetadata(), { title: 'Fixture title (1x2)', artist: 'Fixture series', artUrl: artworkUrl });
    for (const action of ['play', 'pause', 'nexttrack']) h.actions.get(action)();
    h.listeners.get('media.status')({ paused: true });
    assert.deepEqual(h.calls, ['play', 'pause', 'next', 'pause']);
    h.cleanup();
    assert.equal(h.mediaSession.playbackState, 'none');
    assert.deepEqual([...h.actions.values()], [null, null, null]);
    assert.equal(h.listeners.size, 0);
});

test('browser-only and shell-only metadata paths retain their existing behavior', t => {
    for (const options of [{ shellActive: false }, { browser: false }]) {
        const h = mount({ ...options, video: { season: 1, episode: 2 } });
        t.after(h.cleanup);
        if (options.browser === false) {
            assert.equal(h.mediaSession.metadata, null);
            assert.equal(h.shellMetadata().title, 'Fixture title (1x2)');
            assert.equal(h.actions.size, 0);
        } else {
            assert.equal(h.mediaSession.metadata.title, 'Fixture title (1x2)');
            assert.equal(h.shellMetadata(), undefined);
            assert.equal(h.actions.get('nexttrack'), null);
        }
    }
});
