const test = require('node:test');
const assert = require('node:assert/strict');
const { loadActualModule, nodes } = require('./helpers/actualModuleHarness.cjs');
const A = 'https://owned-fixture.invalid/logo-a.png', B = 'https://owned-fixture.invalid/logo-b.png';
function fixture() {
    // Controlled host lifecycle: commit refs before passive effects, as React
    // does. Only the DOM/event boundary is simulated; source is loaded unchanged.
    const slots = []; let cursor = 0, effects = [], closed = false, lateWrites = 0;
    const changed = (old, deps) => !old || deps.some((v, i) => !Object.is(v, old.deps[i]));
    const react = {
        createElement: (type, attrs, ...children) => ({ type, attrs: attrs || {}, children }), Fragment: Symbol('Fragment'),
        useRef(value) { const i = cursor++; return slots[i] ??= { current: value }; },
        useState(value) { const i = cursor++; if (!(i in slots)) slots[i] = value;
            return [slots[i], next => { if (closed) lateWrites++; else slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; },
        useCallback(value, deps) { const i = cursor++; if (changed(slots[i], deps)) slots[i] = { deps, value }; return slots[i].value; },
        useEffect(effect, deps) { const i = cursor++; if (changed(slots[i], deps)) effects.push(() => {
            slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: effect() };
        }); },
    };
    const Logo = loadActualModule('routes/Discover/Guide/ChannelColumn/Logo/Logo.tsx', { react }).default;
    let last = null, lastKey, lastSrc, image = null, ref = null;
    function draw(src) {
        const props = { src, name: 'Owned channel' };
        cursor = 0; effects = [];
        const tree = Logo(props);
        let img = nodes(tree).find(node => node.type === 'img') ?? null;
        // Host refs are the DOM boundary. A key change creates a new node, exactly
        // as React does; the actual component owns all loading/error state.
        if (img) {
            if (!image || img.attrs.key !== lastKey) image = { complete: false, naturalWidth: 0 };
            if (src !== lastSrc) { image.complete = false; image.naturalWidth = 0; }
            ref = img.attrs.ref; ref.current = image; lastKey = img.attrs.key;
        } else if (ref) ref.current = null;
        lastSrc = src;
        for (const effect of effects) effect();
        last = { tree, img, image }; return last;
    }
    return {
        draw,
        load(snapshot = last) { snapshot.image.complete = true; snapshot.image.naturalWidth = 120; snapshot.img.attrs.onLoad({ currentTarget: snapshot.image }); },
        fail(snapshot = last) { snapshot.img.attrs.onError({ currentTarget: snapshot.image }); },
        close() { if (ref) ref.current = null; closed = true; for (const slot of slots) slot?.cleanup?.(); },
        lateWrites: () => lateWrites,
    };
}
const nameVisible = tree => nodes(tree).some(node => node.type === 'div' && node.children.includes('Owned channel'));
const hasImage = tree => nodes(tree).some(node => node.type === 'img');
test('successful logo replaced by a failed URL keeps the channel name visible', () => {
    const h = fixture(); h.draw(A); h.load(); assert.equal(nameVisible(h.draw(A).tree), false);
    h.draw(B); h.fail(); const result = h.draw(B);
    assert.equal(nameVisible(result.tree), true); assert.equal(hasImage(result.tree), false); h.close();
});
test('a failed first URL does not prevent a later valid logo from being requested and shown', () => {
    const h = fixture(); h.draw(A); h.fail(); h.draw(A);
    const replacement = h.draw(B); assert.ok(replacement.img, 'a replacement URL must get an image');
    h.load(); assert.equal(nameVisible(h.draw(B).tree), false); h.close();
});
test('removing a successful logo restores the name immediately', () => {
    const h = fixture(); h.draw(A); h.load(); h.draw(A);
    const result = h.draw(null); assert.equal(nameVisible(result.tree), true); assert.equal(hasImage(result.tree), false); h.close();
});
test('new image loading keeps the name visible until that exact replacement is loaded', () => {
    const h = fixture(); h.draw(A); h.load(); h.draw(A);
    const replacement = h.draw(B); assert.equal(nameVisible(replacement.tree), true); assert.ok(replacement.img);
    h.load(replacement); assert.equal(nameVisible(h.draw(B).tree), false); h.close();
});
test('late previous-image errors cannot hide the current successful logo', () => {
    const h = fixture(); const old = h.draw(A); h.load(old); h.draw(A);
    const current = h.draw(B); h.load(current); h.draw(B);
    h.fail(old); const result = h.draw(B);
    assert.equal(hasImage(result.tree), true); assert.equal(nameVisible(result.tree), false); h.close();
});
test('late previous-image load cannot hide the current pending channel name', () => {
    const h = fixture(); const old = h.draw(A); h.draw(B); h.load(old);
    assert.equal(nameVisible(h.draw(B).tree), true); h.close();
});
test('A to B to A still rejects a callback from the original A DOM node', () => {
    const h = fixture(); const old = h.draw(A); h.draw(B); const current = h.draw(A);
    h.load(old); assert.equal(nameVisible(h.draw(A).tree), true);
    h.load(current); assert.equal(nameVisible(h.draw(A).tree), false); h.close();
});
test('load with zero natural width never hides the channel name', () => {
    const h = fixture(); const image = h.draw(A); image.img.attrs.onLoad({ currentTarget: image.image });
    assert.equal(nameVisible(h.draw(A).tree), true); h.close();
});
test('late detached events after cleanup are ignored', () => {
    const h = fixture(); const old = h.draw(A); h.close();
    h.load(old); h.fail(old); assert.equal(h.lateWrites(), 0, 'detached callbacks must not update component state');
});
test('returning to a previously loaded A URL after pending B does not reuse A completion for the new DOM node', () => {
    const h = fixture(); h.draw(A); h.load(); h.draw(A); h.draw(B);
    const current = h.draw(A); assert.equal(nameVisible(current.tree), true, 'the new A image is pending');
    h.load(current); assert.equal(nameVisible(h.draw(A).tree), false); h.close();
});
test('returning to a previously failed A URL after pending B retries the new A image', () => {
    const h = fixture(); h.draw(A); h.fail(); h.draw(A); h.draw(B);
    const current = h.draw(A); assert.ok(current.img, 'a new A request must not inherit the old failure');
    h.load(current); assert.equal(nameVisible(h.draw(A).tree), false); h.close();
});
