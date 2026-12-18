const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

class FakeEventTarget {
    constructor() { this.handlers = new Map(); }
    addEventListener(type, handler) {
        if (!this.handlers.has(type)) this.handlers.set(type, new Set());
        this.handlers.get(type).add(handler);
    }
    removeEventListener(type, handler) { this.handlers.get(type)?.delete(handler); }
    listeners(type) { return [...(this.handlers.get(type) || [])]; }
    fire(type, detail = {}) {
        const event = { type, target: this, ...detail };
        this['on' + type]?.(event);
        for (const handler of this.listeners(type)) handler(event);
    }
    listenerCount() { return [...this.handlers.values()].reduce((n, set) => n + set.size, 0); }
}

// Deliberately array-like, not an Array or iterable. AudioTrackList extends EventTarget.
class FakeAudioTrackList extends FakeEventTarget {
    constructor(tracks = []) { super(); this.items = []; this.replace(tracks, false); }
    get length() { return this.items.length; }
    reindex() {
        for (const key of Object.keys(this)) if (/^\d+$/.test(key)) delete this[key];
        this.items.forEach((track, index) => { this[index] = track; });
    }
    add(data, emit = true) {
        let enabled = Boolean(data.enabled);
        const track = { id: '', kind: 'main', label: '', language: '', ...data };
        Object.defineProperty(track, 'enabled', { enumerable: true, configurable: true,
            get: () => enabled,
            set: value => {
                const next = Boolean(value);
                if (enabled === next) return;
                enabled = next;
                queueMicrotask(() => this.fire('change'));
            } });
        this.items.push(track); this.reindex();
        if (emit) queueMicrotask(() => this.fire('addtrack', { track }));
        return track;
    }
    remove(track, emit = true) {
        this.items = this.items.filter(item => item !== track); this.reindex();
        if (emit) queueMicrotask(() => this.fire('removetrack', { track }));
    }
    replace(tracks, emit = true) {
        for (const track of Array.from(this.items)) this.remove(track, emit);
        for (const data of tracks) this.add(data, emit);
    }
    getTrackById(id) { return this.items.find(track => track.id === id) || null; }
}

const flush = () => new Promise(resolve => setImmediate(resolve));
const plain = value => JSON.parse(JSON.stringify(value));

function harness(options = {}) {
    const runtime = process.env.STREMIO_VIDEO_RUNTIME || path.dirname(require.resolve('@stremio/stremio-video/package.json'));
    class Element extends FakeEventTarget {
        constructor() { super(); this.style = {}; this.children = []; }
        appendChild(node) { this.children.push(node); }
        removeChild(node) { this.children = this.children.filter(child => child !== node); }
    }
    const video = new Element();
    Object.assign(video, { textTracks: [], readyState: 0, HAVE_METADATA: 1, HAVE_FUTURE_DATA: 3,
        currentTime: 0, duration: NaN, paused: true, muted: false, volume: 1, playbackRate: 1,
        buffered: { length: 0 }, seekable: { length: 0 }, currentSrc: '', _src: '' });
    if (!options.noNativeAudio) video.audioTracks = new FakeAudioTrackList();
    Object.defineProperty(video, 'src', { get: () => video._src, set: value => { video._src = value; video.currentSrc = ''; } });
    video.load = () => { video.readyState = 0; video.currentSrc = ''; video.audioTracks?.replace([], false); };
    video.removeAttribute = name => { if (name === 'src') video._src = ''; };
    video.pause = () => { video.paused = true; };
    video.play = () => { video.paused = false; return Promise.resolve(); };
    video.webkitEnterFullscreen = () => { video.webkitDisplayingFullscreen = true; video.fire('webkitbeginfullscreen'); };
    video.webkitExitFullscreen = () => { video.webkitDisplayingFullscreen = false; video.fire('webkitendfullscreen'); };
    const style = { sheet: { cssRules: [{ style: { fontSize: '4vmin', textShadow: 'rgb(34,34,34)' } }], insertRule() {} } };
    const container = new Element();
    const instances = [];
    class Hls {
        constructor() {
            this.handlers = new Map(); this.allAudioTracks = []; this.audioTracks = [];
            this.audioTrack = -1; this.subtitleTracks = []; this.subtitleTrack = -1;
            this.selected = []; instances.push(this);
        }
        static isSupported() { return Boolean(options.hlsSupported); }
        on(type, handler) { if (!this.handlers.has(type)) this.handlers.set(type, []); this.handlers.get(type).push(handler); }
        emit(type, data = {}) { for (const handler of this.handlers.get(type) || []) handler(type, data); }
        loadSource(url) { this.url = url; }
        attachMedia(element) { this.media = element; }
        setAudioOption(track) { this.selected.push(track); this.audioTrack = this.audioTracks.indexOf(track); }
        destroy() { this.destroyed = true; }
    }
    Hls.Events = Object.fromEntries(['LEVEL_UPDATED', 'ERROR', 'AUDIO_TRACKS_UPDATED', 'AUDIO_TRACK_SWITCHED',
        'SUBTITLE_TRACKS_UPDATED', 'SUBTITLE_TRACKS_CLEARED', 'SUBTITLE_TRACK_SWITCH', 'MANIFEST_LOADING'].map(x => [x, x]));
    Hls.ErrorTypes = { NETWORK_ERROR: 'network', MEDIA_ERROR: 'media' };
    const pending = [];
    const getContentType = stream => {
        if (options.deferredContentType) return new Promise((resolve, reject) => pending.push({ stream, resolve, reject }));
        return options.rejectContentType ? Promise.reject(new Error('Fixture content type failure')) :
            Promise.resolve(options.contentType || 'application/vnd.apple.mpegurl');
    };
    const loaded = { exports: {} };
    const filename = path.join(runtime, 'src/HTMLVideo/HTMLVideo.js');
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module: loaded, exports: loaded.exports, HTMLElement: Element,
        document: { createElement: name => name === 'video' ? video : style, fullscreenElement: null },
        console, setTimeout, clearTimeout, Promise, Map, WeakMap,
        require(name) {
            if (name === 'eventemitter3') return EventEmitter;
            if (name === 'hls.js') return Hls;
            if (name === 'lodash.clonedeep') return structuredClone;
            if (name === 'deep-freeze') return value => value;
            if (name === 'color') return () => { throw new Error('Unused color fixture'); };
            if (name === '../error') return { UNKNOWN_ERROR: { code: 1 }, UNSUPPORTED_STREAM: { code: 2 }, HTML_VIDEO: {} };
            if (name === './getContentType') return getContentType;
            if (name === './hlsConfig') return {};
            if (name === './nativeAudioTracks') return require(path.join(runtime, 'src/HTMLVideo/nativeAudioTracks.js'));
            throw new Error('Unexpected HTMLVideo import ' + name);
        }
    }, { filename });
    const player = new loaded.exports({ containerElement: container });
    const values = {}, changes = [], loadedTracks = [], errors = [];
    player.on('propValue', (name, value) => { values[name] = value; });
    player.on('propChanged', (name, value) => { values[name] = value; changes.push({ name, value }); });
    player.on('audioTrackLoaded', track => loadedTracks.push(track));
    player.on('error', error => errors.push(error));
    const observe = name => { player.dispatch({ type: 'observeProp', propName: name }); return values[name]; };
    for (const name of ['audioTracks', 'selectedAudioTrackId', 'subtitlesTracks', 'selectedSubtitlesTrackId', 'fullscreen']) observe(name);
    const command = (commandName, commandArgs) => player.dispatch({ type: 'command', commandName, commandArgs });
    const set = (propName, propValue) => player.dispatch({ type: 'setProp', propName, propValue });
    const load = async (url = 'https://fixture.invalid/a.m3u8') => { command('load', { stream: { url }, autoplay: false }); await flush(); };
    const metadata = async tracks => {
        if (tracks) video.audioTracks.replace(tracks);
        video.currentSrc = video.src; video.readyState = video.HAVE_METADATA;
        video.fire('loadedmetadata'); await flush();
    };
    return { player, video, container, instances, pending, values, changes, loadedTracks, errors,
        observe, command, set, load, metadata, flush, plain };
}
module.exports = { harness, FakeAudioTrackList, flush };
