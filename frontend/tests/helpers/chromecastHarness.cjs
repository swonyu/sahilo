const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const EventEmitter = require('eventemitter3');

const NAMESPACE = 'urn:x-cast:com.stremio';
// Google Cast Web Sender SDK exports these values on SessionEventType, not
// CastSession. Keep the fixture's event values faithful to the public SDK.
const SESSION_EVENTS = Object.freeze({
    APPLICATION_STATUS_CHANGED: 'applicationstatuschanged',
    APPLICATION_METADATA_CHANGED: 'applicationmetadatachanged',
    ACTIVE_INPUT_STATE_CHANGED: 'activeinputstatechanged',
    VOLUME_CHANGED: 'volumechanged',
    MEDIA_SESSION: 'mediasession',
});
const plain = (value) => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(setImmediate);
const deferred = () => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
};

// Only the Cast SDK and DOM are synthetic. The transport, pinned sender,
// selection branch, facade, and useVideo hook execute their actual source.
// React state updates are queued deterministically, not a browser/React claim.
class Element {
    constructor() { this.style = {}; this.children = []; }
    appendChild(child) { this.children.push(child); }
    removeChild(child) { this.children.splice(this.children.indexOf(child), 1); }
}

function loadModule(filename, globals, overrides = {}) {
    const module = { exports: {} }, localRequire = createRequire(filename);
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module, exports: module.exports, console, ...globals,
        require: (name) => Object.hasOwn(overrides, name) ? overrides[name] : localRequire(name),
    }, { filename });
    return module.exports;
}

class Session {
    constructor(name) {
        this.name = name;
        this.messages = new EventEmitter();
        this.events = new EventEmitter();
        this.sent = [];
        this.added = [];
        this.removed = [];
        this.deferSends = false;
    }
    getCastDevice() { return { friendlyName: this.name }; }
    addMessageListener(namespace, listener) { this.added.push(['message', namespace, listener]); this.messages.on(namespace, listener); }
    removeMessageListener(namespace, listener) { this.removed.push(['message', namespace, listener]); this.messages.off(namespace, listener); }
    addEventListener(name, listener) { this.added.push(['event', name, listener]); this.events.on(name, listener); }
    removeEventListener(name, listener) { this.removed.push(['event', name, listener]); this.events.off(name, listener); }
    sendMessage(namespace, message) {
        const pending = deferred();
        this.sent.push({ namespace, message: plain(message), ...pending });
        if (!this.deferSends) pending.resolve();
        return pending.promise;
    }
    receive(frame) { this.messages.emit(NAMESPACE, NAMESPACE, JSON.stringify(frame)); }
    savedMessageListener() { return this.messages.listeners(NAMESPACE)[0]; }
}

function frames(message, id = 'message', count = 1) {
    const serialized = JSON.stringify(message), size = Math.ceil(serialized.length / count);
    return Array.from({ length: count }, (_, index) => ({
        id, chunk: serialized.slice(index * size, (index + 1) * size), index, length: count,
    }));
}

async function harness() {
    const contextEvents = new EventEmitter();
    const context = {
        current: null, sessionState: 'SESSION_ENDED',
        addEventListener: (name, listener) => contextEvents.on(name, listener),
        getCurrentSession() { return this.current; },
        getCastState() { return this.current ? 'CONNECTED' : 'NOT_CONNECTED'; },
        getSessionState() { return this.sessionState; },
        setOptions(options) { this.options = options; },
        requestSession: () => Promise.resolve(), endCurrentSession() {},
    };
    const framework = {
        CastContext: { getInstance: () => context },
        CastContextEventType: { CAST_STATE_CHANGED: 'caststatechanged', SESSION_STATE_CHANGED: 'sessionstatechanged' },
        CastState: { CONNECTED: 'CONNECTED' },
        SessionState: Object.fromEntries(['SESSION_STARTED', 'SESSION_ENDED', 'SESSION_RESUMED', 'SESSION_STARTING', 'SESSION_ENDING'].map((name) => [name, name])),
        CastSession: class CastSession {},
        SessionEventType: SESSION_EVENTS,
    };
    const globals = { window: { location: { href: 'https://fixture.invalid/' } }, URL, cast: { framework }, HTMLElement: Element, document: { createElement: () => new Element() } };
    const frontend = path.resolve(__dirname, '../..');
    const Transport = loadModule(path.join(frontend, 'src/services/Chromecast/ChromecastTransport.js'), globals);
    globals.window.__onGCastApiAvailable(true);
    const transport = new Transport(), received = [], messageErrors = [];
    transport.on('message', (message) => received.push(plain(message)));
    transport.on('message-error', (error) => messageErrors.push(error));
    await tick();

    const videoRoot = path.dirname(require.resolve('@stremio/stremio-video/package.json'));
    const Sender = loadModule(path.join(videoRoot, 'src/ChromecastSenderVideo/ChromecastSenderVideo.js'), globals);
    const unused = () => { throw new Error('Unexpected non-Cast implementation'); };
    const selectors = Object.fromEntries([
        '../ShellVideo', '../HTMLVideo', '../TizenVideo', '../TitanVideo', '../VidaaVideo', '../WebOsVideo',
        '../YouTubeVideo', '../YouTubeIFrameVideo', '../withStreamingServer', '../withHTMLSubtitles', '../withVideoParams',
    ].map((name) => [name, unused]));
    const select = loadModule(path.join(videoRoot, 'src/StremioVideo/selectVideoImplementation.js'), globals, {
        ...selectors, '../ChromecastSenderVideo': Sender,
    });
    const Facade = loadModule(path.join(videoRoot, 'src/StremioVideo/StremioVideo.js'), globals, { './selectVideoImplementation': select });
    const effects = [], pendingState = [], videos = [];
    let state;
    const react = {
        useRef: (current) => ({ current }), useCallback: (fn) => fn,
        useState: (initial) => { state = initial; return [state, (update) => pendingState.push(update)]; },
        useEffect: (effect) => effects.push(effect),
    };
    class Video extends Facade { constructor() { super(); videos.push(this); } }
    const useVideo = loadModule(path.join(frontend, 'src/routes/Player/useVideo.js'), globals, {
        react, '@stremio/stremio-video': Video,
        '../../../assets/fonts/NotoSansArabic-Regular-2.013.ttf': '/fonts/NotoSansArabic-Regular-2.013.ttf',
    });
    const controller = useVideo();
    controller.containerRef.current = new Element();
    const cleanups = effects.map((effect) => effect());
    const video = videos[0], delivered = [];
    for (const event of ['propValue', 'propChanged', 'subtitlesTrackLoaded', 'audioTrackLoaded', 'extraSubtitlesTrackLoaded', 'error']) {
        video.on(event, (...args) => delivered.push({ event, args: plain(args) }));
    }
    return {
        transport, context, framework, received, messageErrors, controller, video, delivered,
        session(name = 'fixture') { return new Session(name); },
        state(sessionState, session) {
            if (sessionState === 'SESSION_STARTED' || sessionState === 'SESSION_RESUMED') context.current = session;
            if (sessionState === 'SESSION_ENDED' && context.current === session) context.current = null;
            context.sessionState = sessionState;
            contextEvents.emit(framework.CastContextEventType.SESSION_STATE_CHANGED, { sessionState, session });
        },
        emit(session, event, args, id = 'message') { frames({ event, args }, id).forEach((frame) => session.receive(frame)); },
        load(selection) { controller.load({ stream: selection.stream }, { chromecastTransport: transport }, selection); },
        flush() { while (pendingState.length) state = pendingState.shift()(state); return state; },
        cleanup() { cleanups.forEach((cleanup) => cleanup?.()); },
    };
}

module.exports = { harness, frames, plain, tick, NAMESPACE };
