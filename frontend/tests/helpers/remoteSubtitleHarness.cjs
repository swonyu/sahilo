const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const wrapperPath = require.resolve('@stremio/stremio-video/src/withHTMLSubtitles/withHTMLSubtitles');
const localRequire = createRequire(wrapperPath);
const transport = localRequire('./boundedSubtitleTransport');
const VTT = localRequire('vtt.js');
const plain = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(setImmediate);
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const srt = text => `1\n00:00:00,000 --> 00:00:10,000\n${text}\n\n`;
const ass = text => `[Script Info]\nScriptType: v4.00+\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.00,0:00:10.00,Default,,0,0,0,,${text}\n`;
function response(value, options = {}) {
    const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
    let read = false; const state = { reads: 0, cancelled: 0, release: 0 };
    return { ok: options.ok ?? true, headers: { get: () => options.length ?? null }, state,
        body: { cancel() { state.cancelled++; }, getReader() { return { read() { state.reads++; if (read) return Promise.resolve({ done: true }); read = true; return Promise.resolve({ value: bytes, done: false }); }, cancel() { state.cancelled++; }, releaseLock() { state.release++; } }; } } };
}
class Element {
    constructor() { this.style = {}; this.children = []; this.listeners = {}; }
    appendChild(child) { this.children.push(child); return child; }
    removeChild(child) { this.children.splice(this.children.indexOf(child), 1); }
    get lastChild() { return this.children.at(-1); }
    hasChildNodes() { return this.children.length > 0; }
    querySelector() { return this.video || null; }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    removeEventListener(name) { delete this.listeners[name]; }
}
function harness({ styled = false, native = false, parser: parserOverride, mediaClock = false, fonts } = {}) {
    let time = 0, wallOffset = 0, tid = 0; const timers = new Map(), requests = [], loaded = [], errors = [], renderers = [], nativeCommands = [];
    const env = { now: () => time, setTimeout(fn, ms) { const id = ++tid; timers.set(id, { fn, due: time + ms }); return id; }, clearTimeout(id) { timers.delete(id); },
        fetch(url, options) { const pending = deferred(); requests.push({ url, options, ...pending }); return pending.promise; } };
    const context = { HTMLElement: Element, Uint8Array, ArrayBuffer, TextDecoder, TextEncoder, AbortController, Date: class extends Date { static now() { return time + wallOffset; } }, performance: { now: () => time }, console,
        VTTCue: class { constructor(startTime, endTime, text) { Object.assign(this, { startTime, endTime, text }); } },
        window: { VTTCue: class { constructor(startTime, endTime, text) { Object.assign(this, { startTime, endTime, text }); } }, VTTRegion: VTT.VTTRegion }, document: { createElement: () => new Element() },
        setTimeout: env.setTimeout, clearTimeout: env.clearTimeout, requestAnimationFrame: () => 1, cancelAnimationFrame() {}, fetch: env.fetch };
    const parseModule = { exports: {} };
    vm.runInNewContext(fs.readFileSync(localRequire.resolve('./subtitlesParser'), 'utf8'), { ...context, module: parseModule, require: localRequire });
    const factory = options => {
        const renderer = { options, destroyed: 0, opacity: 1, loads: [],
            load(track, text) { const pending = deferred(); renderer.loads.push({ track, text, ...pending }); return pending.promise; },
            destroy() { renderer.destroyed++; }, setDelay(value) { renderer.delay = value; }, setTime(value) { renderer.time = value; }, setOpacity(value) { renderer.opacity = value; }, preload() {}, setTrack() {}, addFonts() {} };
        renderers.push(renderer); return renderer;
    };
    class Video extends EventEmitter { dispatch(action) { if (action.type === 'setProp') this.emit('propChanged', action.propName, action.propValue); } }
    Video.manifest = { name: mediaClock ? 'HTMLVideo' : 'Fixture', props: ['subtitlesTracks', 'selectedSubtitlesTrackId'], events: ['propChanged', 'propValue', 'error'], commands: [] };
    let base; class CaptureVideo extends Video { constructor() { super(); base = this; } } CaptureVideo.manifest = Video.manifest;
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(wrapperPath, 'utf8'), { ...context, module, require(id) {
        if (id === './boundedSubtitleTransport') return { createTransport: () => transport.createTransport(env) };
        if (id === './subtitlesParser') return parserOverride || parseModule.exports;
        if (id === './subtitlesRenderer') return { render(cues, index) { return cues[cues.times[index]].map(cue => { const node = new Element(); node.text = cue.text; return node; }); } };
        if (id === './assRenderer' || id === './canvasASSRenderer') return factory;
        if (id === './usesCanvasASS') return () => false;
        return localRequire(id);
    } }, { filename: wrapperPath });
    const container = new Element(), video = new Element(); container.video = video; if (mediaClock) video.currentTime = 0.5;
    video.textTracks = []; video.addTextTrack = () => {
        const cues = []; let mode = 'hidden';
        const track = { modeChanges: [],
            get mode() { return mode; }, set mode(value) { mode = value; this.modeChanges.push(value); },
            // Real TextTrack.cues is null while the native captions menu is Off.
            get cues() { return mode === 'disabled' ? null : cues; },
            addCue(cue) { cues.push(cue); },
            removeCue(cue) { const index = cues.indexOf(cue); if (index < 0) throw new Error('NotFoundError'); cues.splice(index, 1); } };
        video.textTracks.push(track); return track;
    };
    context.VTTCue = VTT.VTTCue; // The wrapper has its own VM global below; fullscreen covered without entering platform UI.
    const Wrapper = module.exports(CaptureVideo);
    const player = new Wrapper({ containerElement: container, fonts, ...(native ? { shellTransport: { capabilities: { nativeAssSubtitles: true }, send: (...args) => nativeCommands.push(args) } } : {}) });
    const state = {}; player.on('propChanged', (key, value) => { state[key] = value; }); player.on('propValue', (key, value) => { state[key] = value; });
    player.on('extraSubtitlesTrackLoaded', track => loaded.push(track.id)); player.on('error', error => errors.push(error));
    Wrapper.manifest.props.forEach(propName => player.dispatch({ type: 'observeProp', propName }));
    const command = (commandName, commandArgs) => player.dispatch({ type: 'command', commandName, commandArgs });
    const set = (propName, propValue) => player.dispatch({ type: 'setProp', propName, propValue });
    command('load', { stream: {}, assSubtitlesStyling: styled }); base.emit('propChanged', 'paused', true); base.emit('propChanged', 'time', 500);
    const add = (id, fields = {}) => { const track = { id, lang: 'ara', label: id, origin: 'FIXTURE', url: `https://fixture.invalid/${id}.srt`, ...fields }; command('addExtraSubtitlesTracks', { tracks: [track] }); return track; };
    const select = id => set('selectedExtraSubtitlesTrackId', id);
    return { player, command, set, add, select, state, requests, loaded, errors, renderers, timers, nativeCommands, base, video, container,
        text: () => container.children.flatMap(node => node.children || []).map(node => node.text || '').join(''),
        jump(ms) { time += ms; },
        wallJump(ms) { wallOffset += ms; },
        render() { set('extraSubtitlesSize', 100); },
        advance(ms) { time += ms; for (const [id, timer] of timers) if (timer.due <= time) { timers.delete(id); timer.fn(); } },
        async ready(id, text = id) { add(id); select(id); await tick(); requests.at(-1).resolve(response(srt(text))); await tick(); }, dispose: () => command('destroy') };
}
module.exports = { harness, response, srt, ass, tick, deferred, plain };
