const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function harness() {
    const slots = [];
    let cursor = 0, onScroll;
    const calls = [];
    const callback = event => calls.push(event);
    const react = {
        useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
        useCallback(fn, deps) {
            const i = cursor++, previous = slots[i];
            if (!previous || !deps.every((value, j) => Object.is(value, previous.deps[j]))) slots[i] = { value: fn, deps };
            return slots[i].value;
        }
    };
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/common/useOnScrollToBottom.js'), 'utf8'), {
        module, require(name) { if (name === 'react') return react; throw Error(name); }
    });
    const render = (threshold = 400, cb = callback) => { cursor = 0; onScroll = module.exports(cb, threshold); };
    render();
    return { calls, callback, render,
        scroll(element, target = element) { const event = { currentTarget: element, target }; onScroll(event); return event; }
    };
}
const viewport = () => ({ scrollTop: 600, clientHeight: 500, scrollHeight: 1200 });

test('requests once inside the prefetch zone and preserves the original event', () => {
    const h = harness(), element = viewport();
    const event = h.scroll(element); h.scroll(element);
    assert.equal(h.calls.length, 1); assert.equal(h.calls[0], event);
});
test('a short appended page permits another load while still near the bottom', () => {
    const h = harness(), element = viewport(); h.scroll(element);
    element.scrollHeight += 100; element.scrollTop += 50; h.scroll(element); h.scroll(element);
    assert.equal(h.calls.length, 2);
});
test('leaving and reentering the prefetch zone permits another request', () => {
    const h = harness(), element = viewport(); h.scroll(element);
    element.scrollTop = 0; h.scroll(element); element.scrollTop = 600; h.scroll(element);
    assert.equal(h.calls.length, 2);
});
test('a replacement scroll container does not inherit the previous container latch', () => {
    const h = harness(); h.scroll(viewport()); h.scroll(viewport()); assert.equal(h.calls.length, 2);
});
test('a changed threshold is used by the next event', () => {
    const h = harness(), element = viewport(); h.render(0); h.scroll(element);
    assert.equal(h.calls.length, 0); h.render(400); h.scroll(element); assert.equal(h.calls.length, 1);
});
test('uses the registered scroll container when an event target is a descendant', () => {
    const h = harness(), element = viewport(); h.scroll(element, {}); assert.equal(h.calls.length, 1);
});
test('callback rerenders alone do not issue repeated requests for unchanged geometry', () => {
    const h = harness(), element = viewport(); h.scroll(element);
    h.render(400, event => h.callback(event)); h.scroll(element); assert.equal(h.calls.length, 1);
});
test('an absent callback does not consume a future real request', () => {
    const h = harness(), element = viewport(); h.render(400, null); h.scroll(element);
    h.render(); h.scroll(element); assert.equal(h.calls.length, 1);
});
test('an empty-height hidden container never requests pages', () => {
    const h = harness(), element = { scrollTop: 0, clientHeight: 0, scrollHeight: 0 };
    h.scroll(element); assert.equal(h.calls.length, 0);
});
