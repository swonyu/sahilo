const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Execute the entire product hook. This small effect host models committed
// dependency changes and cleanup; it does not emulate native OS media controls.
const sourcePath = process.env.MEDIA_SESSION_SOURCE || path.join(__dirname, '../src/routes/Player/useMediaSession.ts');
const compiled = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function effectHost() {
    let effects = [], pending = [], cursor = 0;
    return {
        useEffect(callback, dependencies) {
            const index = cursor++;
            const previous = effects[index];
            const changed = !previous || !dependencies || !previous.dependencies
                || dependencies.length !== previous.dependencies.length
                || dependencies.some((value, i) => !Object.is(value, previous.dependencies[i]));
            pending[index] = changed ? { callback, dependencies } : previous;
        },
        render(callback) {
            cursor = 0; pending = [];
            callback();
            const next = pending;
            for (let i = 0; i < effects.length; i++) {
                if (next[i] !== effects[i]) effects[i].cleanup?.();
            }
            for (let i = 0; i < next.length; i++) {
                if (next[i] !== effects[i]) next[i].cleanup = next[i].callback();
            }
            effects = next;
        },
        unmount() {
            const current = effects;
            effects = [];
            for (const effect of current) effect.cleanup?.();
        },
    };
}

function readyPlayer({ id = 'episode-a', title = 'Episode A', name = 'Series A', next = true } = {}) {
    return {
        selected: { streamRequest: { path: { id } } },
        nextVideo: next ? { id: 'episode-next' } : null,
        metaItem: { type: 'Ready', content: {
            name, logo: 'https://artwork.invalid/series.png',
            videos: [{ id, title, season: 1, episode: 2 }],
        } },
    };
}

function fixture({ unsupported, shellActive = true, browserSession = true } = {}) {
    const host = effectHost();
    const handlers = new Map(), listeners = new Map(), calls = [];
    let reject = unsupported;
    const session = {
        metadata: null,
        playbackState: 'none',
        setActionHandler(action, handler) {
            if (reject?.(action, handler)) throw new DOMException('Action is unavailable', 'NotSupportedError');
            if (handler === null) handlers.delete(action);
            else handlers.set(action, handler);
        },
    };
    const shell = {
        active: shellActive,
        send: (type, payload) => calls.push(['shell', type, payload]),
        on: (type, callback) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(callback); },
        off: (type, callback) => listeners.get(type)?.delete(callback),
    };
    const navigator = { audioSession: { type: 'playback' }, ...(browserSession ? { mediaSession: session } : {}) };
    const module = { exports: {} };
    class MediaMetadata { constructor(init) { Object.assign(this, init); } }
    vm.runInNewContext(compiled, {
        module, exports: module.exports, navigator, MediaMetadata, DOMException, TypeError,
        require: name => {
            if (name === 'react') return { useEffect: host.useEffect };
            if (name === 'stremio/common') return { usePlatform: () => ({ shell }) };
            throw new Error('Unexpected import ' + name);
        },
    }, { filename: sourcePath });
    const callbacks = {
        play: () => calls.push(['play']),
        pause: () => calls.push(['pause']),
        next: () => calls.push(['next']),
    };
    let props = { video: { loaded: true, paused: false }, player: readyPlayer(), fullscreen: false, callbacks };
    return {
        session, handlers, listeners, calls, navigator,
        render(overrides = {}) {
            props = { ...props, ...overrides };
            host.render(() => module.exports.default(props.video, props.player, props.fullscreen,
                props.callbacks.play, props.callbacks.pause, props.callbacks.next));
        },
        unmount: host.unmount,
        rejectActions: value => { reject = value; },
        shellEvent: payload => { for (const listener of listeners.get('media.status') || []) listener(payload); },
    };
}

test('ready episode metadata retains title, series artist and artwork', () => {
    const f = fixture(); f.render();
    assert.equal(f.session.metadata.title, 'Episode A (1x2)');
    assert.equal(f.session.metadata.artist, 'Series A');
    assert.equal(f.session.metadata.artwork[0].src, 'https://artwork.invalid/series.png');
    f.unmount();
});

test('loading or missing metadata clears the previous episode from system media metadata', () => {
    const f = fixture(); f.render();
    f.render({ player: { ...readyPlayer({ id: 'episode-b' }), metaItem: { type: 'Loading' } } });
    assert.equal(f.session.metadata, null);
    f.render({ player: readyPlayer({ id: 'episode-b', title: 'Episode B' }) });
    assert.equal(f.session.metadata.title, 'Episode B (1x2)');
    f.render({ player: { ...readyPlayer(), metaItem: null } });
    assert.equal(f.session.metadata, null);
    f.unmount();
});

test('a route with no accepted selection cannot republish the retained prior model title', () => {
    const f = fixture(); f.render();
    f.render({ player: { ...readyPlayer(), selected: null } });
    assert.equal(f.session.metadata, null);
    f.unmount();
});

test('leaving the player clears its system metadata and all registered controls', () => {
    const f = fixture(); f.render(); f.unmount();
    assert.equal(f.session.metadata, null);
    assert.equal(f.session.playbackState, 'none');
    assert.equal(f.handlers.size, 0);
    assert.equal(f.listeners.get('media.status')?.size, 0);
});

test('cleanup does not erase metadata that another owner has already installed', () => {
    const f = fixture(); f.render();
    const newer = { title: 'Other media' };
    f.session.metadata = newer;
    f.unmount();
    assert.equal(f.session.metadata, newer);
});

for (const unsupported of ['play', 'pause', 'nexttrack']) {
    test('an unavailable ' + unsupported + ' action does not break other media controls or cleanup', () => {
        const f = fixture({ unsupported: action => action === unsupported });
        assert.doesNotThrow(() => f.render());
        for (const action of ['play', 'pause', 'nexttrack']) {
            if (action !== unsupported) assert.equal(typeof f.handlers.get(action), 'function');
        }
        assert.doesNotThrow(() => f.unmount());
        assert.equal(f.handlers.size, 0);
        assert.equal(f.listeners.get('media.status')?.size, 0);
    });
}

test('a cleanup capability failure does not leave later media actions registered', () => {
    const f = fixture(); f.render();
    f.handlers.delete('play');
    f.rejectActions((action, handler) => action === 'play' && handler === null);
    assert.doesNotThrow(() => f.unmount());
    assert.equal(f.handlers.size, 0);
    assert.equal(f.listeners.get('media.status')?.size, 0);
});

test('known WebIDL capability TypeError remains optional while unrelated failures remain visible', () => {
    const f = fixture();
    const register = f.session.setActionHandler.bind(f.session);
    f.session.setActionHandler = (action, handler) => {
        if (action === 'nexttrack') throw new TypeError('Unsupported enum value');
        return register(action, handler);
    };
    assert.doesNotThrow(() => f.render());
    assert.equal(typeof f.handlers.get('play'), 'function');
    assert.equal(typeof f.handlers.get('pause'), 'function');
    f.unmount();
    const broken = fixture();
    broken.session.setActionHandler = () => { throw new Error('Unexpected adapter failure'); };
    assert.throws(() => broken.render(), /Unexpected adapter failure/);
});

test('callback replacement and next-episode removal retain current browser and shell controls', () => {
    const f = fixture(); f.render();
    const calls = [];
    f.render({ player: readyPlayer({ next: false }), callbacks: {
        play: () => calls.push('new-play'), pause: () => calls.push('new-pause'), next: () => calls.push('new-next'),
    } });
    f.handlers.get('play')(); f.handlers.get('pause')();
    f.shellEvent({ paused: false }); f.shellEvent({ paused: true });
    assert.deepEqual(calls, ['new-play', 'new-pause', 'new-play', 'new-pause']);
    assert.equal(f.handlers.has('nexttrack'), false);
    assert.equal(f.listeners.get('media.status').size, 1);
    f.unmount();
});

test('browser without media-session support preserves native shell metadata and controls', () => {
    const f = fixture({ browserSession: false }); f.render();
    assert.equal(f.calls.find(call => call[1] === 'media.metadata')[2].title, 'Episode A (1x2)');
    f.shellEvent({ paused: true });
    assert.equal(f.calls.filter(call => call[0] === 'pause').length, 1);
    f.unmount();
    assert.equal(f.listeners.get('media.status').size, 0);
});
