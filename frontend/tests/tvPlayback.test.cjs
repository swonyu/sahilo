const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const ts = require('typescript');
const React = require('react');
const policy = require('../src/routes/Player/tvPlaybackPolicy');

const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
function target(fields = {}) {
    const events = new EventEmitter();
    return { ...fields, addEventListener: (name, cb) => events.on(name, cb), removeEventListener: (name, cb) => events.off(name, cb),
        emit: (name) => events.emit(name), count: () => events.eventNames().reduce((sum, name) => sum + events.listenerCount(name), 0) };
}
function harness() {
    const hooks = [], cleanups = new Map(); let index = 0, effects = [], current;
    const react = {
        useRef(value) { const i = index++; return hooks[i] ||= { current: value }; },
        useState(value) { const i = index++; if (!(i in hooks)) hooks[i] = value; return [hooks[i], (next) => { hooks[i] = typeof next === 'function' ? next(hooks[i]) : next; }]; },
        useEffect(effect, deps) { const i = index++; if (!hooks[i] || deps.some((v, n) => !Object.is(v, hooks[i][n]))) { effects.push(() => { cleanups.get(i)?.(); cleanups.set(i, effect()); }); hooks[i] = deps; } },
        useCallback(fn) { index++; return fn; },
    };
    const events = new EventEmitter(), transportEvents = new EventEmitter();
    const requests = [], transport = { on: (...args) => transportEvents.on(...args), off: (...args) => transportEvents.off(...args),
        getCastState: () => transport.state || 'NOT_CONNECTED', getCastDevice: () => ({ friendlyName: transport.deviceName || 'Living room' }),
        requestSession: () => { const call = deferred(); requests.push(call); return call.promise; },
        endCurrentSession: () => { transport.stopped = true; } };
    const chromecast = { active: true, starting: false, transport, on: (...args) => events.on(...args), off: (...args) => events.off(...args) };
    let video = target({ currentSrc: 'https://media.example/clip.mp4' }), observer;
    const ref = { current: { querySelector: () => video } };
    const module = { exports: {} }, filename = path.resolve(__dirname, '../src/routes/Player/useTvPlayback.js');
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, Promise, Error,
        MutationObserver: class { constructor(cb) { observer = this; this.callback = cb; } observe() {} disconnect() { this.disconnected = true; } },
        require(name) { return name === 'react' ? react : name === 'stremio/services' ? { useServices: () => ({ chromecast }) } : policy; },
    }, { filename });
    const render = (enabled = true) => { index = 0; effects = []; current = module.exports(ref, enabled); effects.forEach((fn) => fn()); return current; };
    render(); render();
    return { render, requests, transport, transportEvents, events, chromecast, ref,
        get video() { return video; }, replace(next) { video = next; observer.callback(); },
        get observer() { return observer; }, unmount() { cleanups.forEach((fn) => fn?.()); },
    };
}

test('native picker is called synchronously and never pauses or rewrites the video', () => {
    let calls = 0; const video = { currentSrc: 'https://example.test/movie.mp4', paused: false,
        webkitShowPlaybackTargetPicker() { calls++; }, pause() { assert.fail('Must not interrupt local playback'); } };
    policy.requestNativeTvPlayback(video);
    assert.equal(calls, 1); assert.equal(video.paused, false); assert.equal(video.currentSrc, 'https://example.test/movie.mp4');
    assert.equal(policy.getNativeTvCapabilities(video).connected, false);
});

test('Remote Playback fallback respects disabled playback and reports actual connection only', async () => {
    let calls = 0;
    const video = { remote: { state: 'connecting', prompt: () => { calls++; return Promise.resolve(); } } };
    await policy.requestNativeTvPlayback(video); assert.equal(calls, 1);
    assert.equal(policy.getNativeTvCapabilities(video).connected, false);
    video.remote.state = 'connected'; assert.equal(policy.getNativeTvCapabilities(video).connected, true);
    video.disableRemotePlayback = true; video.webkitShowPlaybackTargetPicker = () => assert.fail('Must respect disabled remote playback');
    assert.throws(() => policy.requestNativeTvPlayback(video), { name: 'NotSupportedError' });
});

test('error copy never echoes device URLs, provider keys or arbitrary SDK messages', () => {
    const message = 'https://private.invalid/?token=secret';
    for (const code of ['NotAllowedError', 'NotSupportedError', 'channel_error', 'session_error']) {
        const copy = policy.getTvPlaybackError({ code, message });
        assert.ok(copy.length); assert.doesNotMatch(copy, /private|secret|token/);
    }
    assert.equal(policy.getTvPlaybackError({ code: 'cancel', message }), '');
    assert.equal(policy.getTvPlaybackError({ name: 'AbortError', message }), '');
    assert.match(policy.getTvSourceNotice({ currentSrc: 'blob:private-value' }), /browser playback/);
    assert.doesNotMatch(policy.getTvSourceNotice({ currentSrc: 'blob:private-value' }), /private-value/);
});

test('Cast chooser consumes rejections and prevents simultaneous picker requests', async () => {
    const h = harness(); const first = h.render().choose('cast');
    assert.equal(h.render().pending, true); assert.equal(h.render().choose('cast'), undefined);
    assert.equal(h.requests.length, 1);
    h.requests[0].reject({ code: 'channel_error', message: 'private credential' }); await first;
    assert.equal(h.render().pending, false); assert.match(h.render().error, /Could not connect/);
    assert.doesNotMatch(h.render().error, /credential/);
    const retry = h.render().choose('cast'); h.requests[1].reject('cancel'); await retry;
    assert.equal(h.render().error, ''); h.unmount();
});

test('resolved picker does not claim connected until Cast SDK confirms it', async () => {
    const h = harness(), chosen = h.render().choose('cast'); h.requests[0].resolve(); await chosen;
    assert.equal(h.render().castConnected, false);
    h.transport.state = 'CONNECTED'; h.transportEvents.emit('caststatechanged');
    assert.equal(h.render().castConnected, true); assert.equal(h.render().deviceName, 'Living room');
    h.render().disconnectCast(); assert.equal(h.transport.stopped, true); h.unmount();
});

test('late picker completion after unmount is ignored and listeners/observer are released', async () => {
    const h = harness(), chosen = h.render().choose('cast');
    assert.ok(h.video.count() > 0); h.unmount();
    h.requests[0].reject('channel_error'); await chosen;
    assert.equal(h.video.count(), 0); assert.equal(h.events.listenerCount('stateChanged'), 0);
    assert.equal(h.transportEvents.listenerCount('caststatechanged'), 0); assert.equal(h.observer.disconnected, true);
});

test('native media element replacement releases old listeners and tracks AirPlay availability', async () => {
    const h = harness(), old = h.video; let called = 0;
    const next = target({ webkitShowPlaybackTargetPicker: () => { called++; }, webkitCurrentPlaybackTargetIsWireless: false });
    h.replace(next); assert.equal(old.count(), 0); assert.equal(h.render().airplay, true);
    await h.render().choose('native'); assert.equal(called, 1); assert.equal(h.render().nativeConnected, false);
    next.webkitCurrentPlaybackTargetIsWireless = true; next.emit('webkitcurrentplaybacktargetiswirelesschanged');
    assert.equal(h.render().nativeConnected, true); h.unmount(); assert.equal(next.count(), 0);
});

test('Chromecast service replacement releases old subscription and unavailable browser stays honest', () => {
    const h = harness(); h.chromecast.active = false; h.chromecast.starting = false; h.events.emit('stateChanged');
    assert.equal(h.render().castAvailable, false); assert.equal(h.render().airplay, false);
    assert.equal(h.transportEvents.listenerCount('caststatechanged'), 0); h.unmount();
});

test('Escape after a system picker closes TV controls before the global player Back shortcut', () => {
    const effects = [], listeners = new Map(); let closed = 0, returned = 0;
    const previous = { isConnected: true, focus: () => returned++ };
    const document = { activeElement: previous, body: {} };
    const heading = { focus() { document.activeElement = heading; }, closest: () => ({ contains: (target) => target === heading }) };
    const filename = path.resolve(__dirname,'../src/routes/Player/TvPlaybackMenu.js'), module = { exports: {} };
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(filename,'utf8'), {fileName:'menu.tsx',compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React}}).outputText, {
        module, exports: module.exports, document,
        window: { addEventListener(name,fn,capture) { assert.equal(capture,true); listeners.set(name,fn); }, removeEventListener(name,fn,capture) { assert.equal(capture,true); assert.equal(listeners.get(name),fn); listeners.delete(name); } },
        require(name) {
            if (name === 'react') return {...React,useRef:()=>({current:heading}),useEffect:fn=>effects.push(fn)};
            if (name === './useTvPlayback') return () => ({});
            if (name.endsWith('.less')) return {};
            return require(name);
        },
    }, {filename});
    module.exports.render({containerRef:{current:null},devices:[],onClose:()=>closed++},null);
    const cleanups = effects.map(fn=>fn());
    document.activeElement = document.body; // Browser picker returned focus outside the panel.
    const event = {key:'Escape',preventDefault(){this.prevented=true;},stopPropagation(){this.stopped=true;},stopImmediatePropagation(){this.immediate=true;}};
    listeners.get('keydown')(event); assert.equal(closed,1); assert.ok(event.prevented && event.stopped && event.immediate);
    listeners.get('keydown')({...event,key:'ArrowLeft'}); assert.equal(closed,1);
    cleanups.forEach(fn=>fn?.()); assert.equal(listeners.size,0); assert.equal(returned,1);
});


test('legacy external-player listener cannot pause on stale, unknown or TV cast events', () => {
    const core = new EventEmitter(); let pauses = 0;
    const stop = policy.subscribeExternalDevicePlayback(core, [
        { id: 'living-room', type: 'chromecast' }, { id: 'bedroom', type: 'dlna' }, { id: 'vlc', type: 'external' },
    ], () => { pauses++; });
    for (const device of ['living-room', 'bedroom', 'unknown', null]) core.emit('event', 'PlayingOnDevice', { device });
    core.emit('event', 'PlayingOnDevice');
    core.emit('event', 'StoppedCasting', { device: 'vlc' });
    assert.equal(pauses, 0);
    core.emit('event', 'PlayingOnDevice', { device: 'vlc' });
    assert.equal(pauses, 1, 'confirmed external playback still pauses locally');
    stop(); assert.equal(core.listenerCount('event'), 0);
    core.emit('event', 'PlayingOnDevice', { device: 'vlc' }); assert.equal(pauses, 1);
    const stopEmpty = policy.subscribeExternalDevicePlayback(core, null, () => { pauses++; });
    core.emit('event', 'PlayingOnDevice', { device: 'vlc' }); assert.equal(pauses, 1);
    stopEmpty();
});

test('real Cast context events refresh connected state, transferred device name, and disconnection on rerender', () => {
    const h = harness();
    assert.equal(h.transportEvents.listenerCount('caststatechanged'), 1);
    assert.equal(h.transportEvents.listenerCount('sessionstatechanged'), 1);
    h.transport.state = 'CONNECTED'; h.transportEvents.emit('caststatechanged');
    assert.equal(h.render().castConnected, true); assert.equal(h.render().deviceName, 'Living room');
    h.transport.deviceName = 'Bedroom'; h.transportEvents.emit('sessionstatechanged', { sessionState: 'SESSION_RESUMED' });
    assert.equal(h.render().deviceName, 'Bedroom');
    h.transport.state = 'NOT_CONNECTED'; h.transportEvents.emit('caststatechanged');
    assert.equal(h.render().castConnected, false); assert.equal(h.render().deviceName, '');
    h.unmount(); assert.equal(h.transportEvents.eventNames().length, 0);
});

test('disabling and reenabling the TV hook removes then restores both actual SDK listeners without duplicates', () => {
    const h = harness(), oldObserver = h.observer;
    h.render(false); assert.equal(oldObserver.disconnected, true); assert.equal(h.video.count(), 0);
    assert.equal(h.events.listenerCount('stateChanged'), 0); assert.equal(h.transportEvents.eventNames().length, 0);
    h.transport.state = 'CONNECTED'; h.transportEvents.emit('caststatechanged'); h.transportEvents.emit('sessionstatechanged');
    assert.equal(h.render(false).castConnected, false);
    h.render(true); assert.equal(h.render(true).castConnected, true);
    for (const name of ['caststatechanged', 'sessionstatechanged']) assert.equal(h.transportEvents.listenerCount(name), 1);
    h.render(true); assert.equal(h.events.listenerCount('stateChanged'), 1);
    h.unmount(); assert.equal(h.transportEvents.eventNames().length, 0); assert.equal(h.video.count(), 0);
});

test('replacement transport and unavailable service release both SDK listeners and ignore old notifications', () => {
    const h = harness(), replacementEvents = new EventEmitter();
    const replacement = { state: 'CONNECTED', on: (...args) => replacementEvents.on(...args), off: (...args) => replacementEvents.off(...args),
        getCastState: () => replacement.state, getCastDevice: () => ({ friendlyName: 'Replacement TV' }) };
    h.chromecast.transport = replacement; h.events.emit('stateChanged');
    assert.equal(h.transportEvents.eventNames().length, 0); assert.equal(h.render().deviceName, 'Replacement TV');
    h.transport.state = 'CONNECTED'; h.transport.deviceName = 'Obsolete TV'; h.transportEvents.emit('sessionstatechanged');
    assert.equal(h.render().deviceName, 'Replacement TV');
    h.chromecast.active = false; h.events.emit('stateChanged');
    assert.equal(h.render().castAvailable, false); assert.equal(h.render().castConnected, false); assert.equal(h.render().deviceName, '');
    assert.equal(replacementEvents.eventNames().length, 0);
    h.chromecast.active = true; h.events.emit('stateChanged');
    assert.equal(h.render().castAvailable, true); assert.equal(h.render().deviceName, 'Replacement TV');
    for (const name of ['caststatechanged', 'sessionstatechanged']) assert.equal(replacementEvents.listenerCount(name), 1);
    h.unmount(); assert.equal(replacementEvents.eventNames().length, 0); assert.equal(h.events.listenerCount('stateChanged'), 0);
});
