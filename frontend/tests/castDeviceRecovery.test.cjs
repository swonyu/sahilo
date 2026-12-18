const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { EventEmitter } = require('node:events');

// Run the actual hook/controller; only React scheduling, clock and the native core are synthetic.
function harness({ paused = false } = {}) {
    const slots = [], cleanups = new Map(), timers = new Map();
    let cursor = 0, effects = [], serial = 0, session = null, source = 'https://media.example/movie.mp4';
    const react = {
        useRef(value) { const i = cursor++; return slots[i] ||= { current: value }; },
        useState(value) { const i = cursor++; if (!(i in slots)) slots[i] = value; return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }]; },
        useMemo(fn, deps) { const i = cursor++; if (!slots[i] || deps.some((v,n) => !Object.is(v,slots[i].deps[n]))) slots[i] = { value: fn(), deps }; return slots[i].value; },
        useEffect(fn, deps) { const i = cursor++; if (!deps || !slots[i] || deps.some((v,n) => !Object.is(v,slots[i][n]))) { effects.push(() => { cleanups.get(i)?.(); cleanups.set(i,fn()); }); slots[i] = deps; } },
    };
    const core = new EventEmitter(), actions = [], pauses = [], notices = [], external = { current: false };
    core.transport = { dispatch(action) { actions.push(action.args); if (core.failure) throw new Error('private provider URL'); return core.result; } };
    const video = { state: { paused, time: 12345, subtitlesTracks: [], selectedSubtitlesTrackId: null,
        extraSubtitlesTracks: [], selectedExtraSubtitlesTrackId: null, extraSubtitlesDelay: 0 },
    setPaused(value) { pauses.push(value); video.state.paused = value; } };
    const module = { exports: {} }, filename = path.resolve(__dirname, '../src/routes/Player/useCastDevice.ts');
    const sourceCode = ts.transpileModule(fs.readFileSync(filename,'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    vm.runInNewContext(sourceCode, { module, exports: module.exports,
        setTimeout(fn, delay) { const id = ++serial; timers.set(id,{fn,delay}); return id; }, clearTimeout(id) { timers.delete(id); },
        require(name) { if (name === 'react') return react; if (name === 'stremio/core') return { useCore: () => core };
            if (name === 'stremio/common') return { useToast: () => ({ show: (x) => notices.push(x) }) }; throw new Error(name); },
    }, { filename });
    function render() { cursor = 0; effects = []; const result = module.exports.default(source,session,video,external); effects.forEach(fn => fn()); return result; }
    render();
    return { render, core, actions, pauses, notices, external, video, timers,
        session(value) { session = value; render(); return render(); },
        source(value) { source = value; render(); return render(); },
        fire(delay) { for (const [id,t] of Array.from(timers)) if (t.delay === delay) { timers.delete(id); t.fn(); } return render(); },
        unmount() { cleanups.forEach(fn => fn?.()); },
    };
}
const session = (id, status = 'Playing', device = 'tv') => ({ id, device, status: { type: status } });

test('local playback continues until the exact device reports Playing; pause happens once', () => {
    const h = harness(); assert.equal(h.render().castToDevice('tv'), 'started');
    assert.deepEqual(h.pauses, []); assert.equal(h.external.current, false);
    assert.equal(h.render().connecting, true); assert.equal(h.render().castToDevice('tv'), 'busy');
    h.session(session(1,'Starting')); assert.deepEqual(h.pauses, []);
    assert.equal(h.session(session(1)).connected, true); assert.deepEqual(h.pauses, [true]);
    h.session(session(1)); assert.deepEqual(h.pauses, [true]); assert.equal(h.external.current, true);
    assert.equal(h.actions.filter(a => a.action === 'CastToDevice').length, 1);
    h.unmount(); assert.deepEqual(h.pauses, [true]); assert.equal(h.timers.size, 0);
});

test('pause chosen by user before connection is preserved when casting ends', () => {
    const h = harness(); h.render().castToDevice('tv'); h.video.state.paused = true;
    h.session(session(1)); h.session(null);
    assert.deepEqual(h.pauses, []); assert.equal(h.external.current, false); h.unmount();
});

test('dispatch error and timeout leave local playback intact with sanitized retryable errors', () => {
    const h = harness(); h.core.failure = true;
    assert.equal(h.render().castToDevice('tv'), 'failed'); assert.equal(h.render().isCasting(), false);
    assert.doesNotMatch(h.render().error, /private|URL/); assert.deepEqual(h.pauses, []);
    h.core.failure = false; h.render().castToDevice('tv'); h.fire(20000);
    assert.equal(h.render().connecting, false); assert.match(h.render().error, /respond in time/);
    assert.deepEqual(h.pauses, []); assert.equal(h.timers.size, 0); h.unmount();
});

test('matching failure clears cast state while stale and uncorrelated events cannot stop a new attempt', () => {
    const h = harness(); h.render().castToDevice('tv'); h.session(session(11,'Starting'));
    h.core.emit('error', { event: 'PlayingOnDevice', args: { id: 10, device: 'tv' } });
    assert.equal(h.render().connecting, true);
    h.core.emit('event', 'StoppedCasting', { id: 10 }); assert.equal(h.render().connecting, true);
    h.core.emit('error', { event: 'PlayingOnDevice', args: {} }); assert.equal(h.render().connecting, true);
    h.session(session(11,'Err')); assert.equal(h.render().isCasting(), false); assert.deepEqual(h.pauses, []); h.unmount();
});

test('cancel during connection does not pause or resume and can be retried', () => {
    const h = harness({ paused: true }); h.render().castToDevice('tv');
    assert.equal(h.render().stopBeforeLocalPlay(), false); assert.equal(h.render().isCasting(), false);
    assert.deepEqual(h.pauses, []); assert.equal(h.render().castToDevice('tv'), 'started');
    h.render().stopCasting(); assert.deepEqual(h.pauses, []); assert.equal(h.timers.size, 0); h.unmount();
});

test('confirmed stop restores playing state, but source change and unmount never resume', () => {
    const h = harness(); h.render().castToDevice('tv'); h.session(session(1));
    h.render().stopBeforeLocalPlay(); assert.equal(h.render().stopping, true);
    h.session(null); assert.deepEqual(h.pauses, [true,false]);
    h.render().castToDevice('tv'); h.session(session(2));
    h.source('https://media.example/next.mp4'); assert.deepEqual(h.pauses, [true,false,true]);
    h.core.emit('event','StoppedCasting',{id:2}); assert.deepEqual(h.pauses, [true,false,true]);
    h.unmount(); assert.equal(h.core.listenerCount('event'),0); assert.equal(h.core.listenerCount('error'),0);
});

test('asynchronous dispatch rejection after source change is ignored', async () => {
    const h = harness(); let reject; h.core.result = new Promise((_,no) => { reject = no; });
    h.render().castToDevice('tv'); h.source('https://media.example/next.mp4'); reject(new Error('secret')); await Promise.resolve();
    assert.equal(h.render().error,null); assert.deepEqual(h.pauses,[]); h.unmount();
});

test('only selected HTTP captions and delay are sent, with no local file or blob URLs', () => {
    const h = harness(); Object.assign(h.video.state,{extraSubtitlesTracks:[{id:'ar',url:'https://captions.example/arabic.vtt'}],selectedExtraSubtitlesTrackId:'ar',extraSubtitlesDelay:1250});
    h.render().castToDevice('tv'); const args = h.actions[0].args;
    assert.equal(args.time,12345); assert.equal(args.subtitles.subtitlesDelay,1250); assert.equal(args.subtitles.subtitlesSrc,'https://captions.example/arabic.vtt');
    h.render().stopCasting(); h.video.state.extraSubtitlesTracks[0].url = 'blob:private-file'; h.render().castToDevice('tv');
    assert.equal(h.actions.findLast(a => a.action === 'CastToDevice').args.subtitles.subtitlesSrc,null); h.unmount();
});

test('a pre-existing TV session is never taken over or stopped by a new request', () => {
    const h = harness(); h.session(session(7,'Starting')); assert.equal(h.render().castToDevice('tv'),'busy');
    h.session(session(7)); assert.equal(h.render().connected,false); assert.deepEqual(h.pauses,[]);
    h.fire(20000); h.unmount(); assert.equal(h.actions.length,0);
});

test('an older failed session changing status cannot confirm a newer attempt', () => {
    const h = harness(); h.session(session(7,'Err')); h.render().castToDevice('tv');
    h.session(session(7)); assert.equal(h.render().connected,false); assert.deepEqual(h.pauses,[]);
    h.fire(20000); assert.equal(h.actions.filter(a => a.action === 'StopCasting').length,0); h.unmount();
});

test('a different session replacing ours is never sent a global stop', () => {
    const h = harness(); h.render().castToDevice('tv'); h.session(session(1,'Starting'));
    h.session(session(2,'Playing','other-tv')); h.render().stopCasting(); h.unmount();
    assert.equal(h.actions.filter(a => a.action === 'StopCasting').length,0); assert.deepEqual(h.pauses,[]);
});

test('repeated failed stop dispatches keep local playback paused until confirmation', () => {
    const h = harness(); h.render().castToDevice('tv'); h.session(session(1));
    h.core.failure = true;
    h.render().stopCasting(); h.render().stopCasting();
    assert.deepEqual(h.pauses, [true]);
    assert.equal(h.render().connected, true);
    assert.match(h.render().error, /Could not confirm/);
    h.core.failure = false; h.render().stopCasting();
    assert.equal(h.render().stopping, true);
    h.session(null); assert.deepEqual(h.pauses, [true, false]); h.unmount();
});

test('repeated stop timeouts never imply confirmation and an explicit play waits for stop', () => {
    const h = harness(); h.render().castToDevice('tv'); h.session(session(1));
    h.render().stopCasting(); h.fire(10000);
    assert.equal(h.render().connected, true);
    h.render().stopBeforeLocalPlay(); h.fire(10000);
    assert.deepEqual(h.pauses, [true]); assert.equal(h.render().isCasting(), true);
    h.core.emit('event', 'StoppedCasting', { id: 1, device: 'tv' });
    assert.deepEqual(h.pauses, [true, false]); h.unmount();
});

test('a stalled device-originated stop cannot resume local playback on timeout', () => {
    const h = harness(); h.render().castToDevice('tv'); h.session(session(1));
    h.session(session(1, 'Stopping')); h.fire(10000);
    assert.deepEqual(h.pauses, [true]); assert.equal(h.render().connected, true);
    assert.match(h.render().error, /Could not confirm/);
    h.session(null); assert.deepEqual(h.pauses, [true, false]); h.unmount();
});

test('a late rejection from an earlier stop does not fail a newer stop retry', async () => {
    const h = harness(); h.render().castToDevice('tv'); h.session(session(1));
    let reject; h.core.result = new Promise((_, no) => { reject = no; });
    h.render().stopCasting(); h.fire(10000);
    h.core.result = undefined; h.render().stopCasting();
    reject(new Error('private')); await Promise.resolve();
    assert.equal(h.render().stopping, true); assert.equal(h.render().error, null);
    assert.deepEqual(h.pauses, [true]);
    h.session(null); assert.deepEqual(h.pauses, [true, false]); h.unmount();
});

for (const stop of ['requested', 'receiver', 'none']) {
    test(`a matching session Err after ${stop} stop keeps playback paused until confirmed`, () => {
        const h = harness(); h.render().castToDevice('tv'); h.session(session(1));
        if (stop === 'requested') h.render().stopCasting();
        if (stop === 'receiver') h.session(session(1, 'Stopping'));
        h.session(session(1, 'Err'));
        assert.deepEqual(h.pauses, [true]); assert.equal(h.external.current, true);
        assert.equal(h.render().connected, true); assert.match(h.render().error, /Could not confirm/);
        const notices = h.notices.length;
        h.core.emit('event', 'PlayingOnDevice', { id: 1, device: 'tv' });
        assert.equal(h.notices.length, notices);
        h.render().stopBeforeLocalPlay();
        assert.equal(h.render().stopping, true); assert.deepEqual(h.pauses, [true]);
        h.core.emit('event', 'StoppedCasting', {});
        assert.equal(h.render().isCasting(), true); assert.deepEqual(h.pauses, [true]);
        h.render().stopCasting();
        h.core.emit('event', 'StoppedCasting', { id: 99, device: 'tv' });
        assert.deepEqual(h.pauses, [true]);
        h.core.emit('event', 'StoppedCasting', { id: 1, device: 'tv' });
        assert.deepEqual(h.pauses, [true, false]); assert.equal(h.external.current, false);
        assert.equal(h.timers.size, 0); h.unmount();
    });
}

test('a matching playback-error event after a failed stop cannot resume local playback', () => {
    const h = harness(); h.render().castToDevice('tv'); h.session(session(1));
    h.render().stopCasting(); h.fire(10000);
    h.core.emit('error', { event: 'PlayingOnDevice', args: { id: 1, device: 'tv' } });
    assert.deepEqual(h.pauses, [true]); assert.equal(h.render().connected, true);
    assert.match(h.render().error, /Could not confirm/);
    h.render().stopCasting(); h.session(null);
    assert.deepEqual(h.pauses, [true, false]); h.unmount();
});

test('a late start rejection cannot clear a confirmed session or bypass the local play guard', async () => {
    const h = harness(); let reject;
    h.core.result = new Promise((_, no) => { reject = no; });
    h.render().castToDevice('tv'); h.session(session(1)); h.core.result = undefined;
    reject(new Error('private')); await Promise.resolve();
    assert.equal(h.render().connected, true); assert.equal(h.external.current, true);
    assert.equal(h.render().stopBeforeLocalPlay(), true); assert.deepEqual(h.pauses, [true]);
    assert.equal(h.render().stopping, true);
    h.session(null); assert.deepEqual(h.pauses, [true, false]); h.unmount();
});
