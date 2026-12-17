const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

// The real useVideo hook, with a synchronous engine and deliberately deferred
// React state updater queue. No browser/decoder or real React scheduling claim.
function harness() {
    const effects = [], pending = [], instances = [], refs = [];
    let state, cursor = 0;
    const react = {
        useRef: (value) => refs[cursor++] ??= { current: value },
        useState: (initial) => { state ??= initial; return [state, (update) => pending.push(update)]; },
        useCallback: (fn) => fn,
        useEffect: (fn) => effects.push(fn),
    };
    class Engine extends EventEmitter {
        constructor() { super(); instances.push(this); }
        dispatch(action) {
            if (action.commandName === 'load') {
                this.emit('propChanged', 'stream', null);
                this.emit('propChanged', 'stream', structuredClone(action.commandArgs.stream));
            }
            if (action.commandName === 'unload') this.emit('propChanged', 'stream', null);
        }
        destroy() { this.emit('propChanged', 'stream', null); this.removeAllListeners(); }
    }
    const filename = path.resolve(__dirname, '../src/routes/Player/useVideo.js'), module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, console, URL, window: { location: { href: 'https://fixture.invalid/' } }, require: (name) => {
        if (name === 'react') return react;
        if (name === '@stremio/stremio-video') return Engine;
        if (name === 'eventemitter3') return EventEmitter;
        if (name === '../../../assets/fonts/NotoSansArabic-Regular-2.013.ttf') return '/fonts/NotoSansArabic-Regular-2.013.ttf';
        throw Error(name);
    } }, { filename });
    const controller = module.exports(); controller.containerRef.current = {};
    const cleanups = effects.map((fn) => fn());
    return { controller, engine: instances[0],
        flush(count = pending.length) { while (count-- > 0) state = pending.shift()(state); return state; },
        unmount() { cleanups.forEach((cleanup) => cleanup?.()); },
    };
}

test('stream ownership is snapshotted before queued updater execution or the next load', () => {
    const h = harness(), a = { stream: { url: 'https://fixture.invalid/A' } }, b = { stream: { url: 'https://fixture.invalid/B' } };
    h.controller.load({ stream: a.stream }, {}, a); h.controller.load({ stream: b.stream }, {}, b);
    const first = h.flush(2); assert.equal(first.stream.url, a.stream.url); assert.equal(first.streamSelection, a);
    const next = h.flush(); assert.equal(next.stream.url, b.stream.url); assert.equal(next.streamSelection, b); h.unmount();
});

test('unload clears published ownership while non-stream properties preserve it', () => {
    const h = harness(), owner = { stream: { url: 'https://fixture.invalid/A' } };
    h.controller.load({ stream: owner.stream }, {}, owner); h.flush();
    h.engine.emit('propChanged', 'time', 500); assert.equal(h.flush().streamSelection, owner);
    h.controller.unload(); const unloaded = h.flush(); assert.equal(unloaded.stream, null); assert.equal(unloaded.streamSelection, null);
    h.engine.emit('propChanged', 'stream', owner.stream); assert.equal(h.flush().streamSelection, null); h.unmount();
});

test('unowned loads and teardown never acquire a core source owner', () => {
    const h = harness(); h.controller.load({ stream: { url: 'https://fixture.invalid/local' } });
    assert.equal(h.flush().streamSelection, null); h.unmount(); assert.equal(h.flush().streamSelection, null);
});
