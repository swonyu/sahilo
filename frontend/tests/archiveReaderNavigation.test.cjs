const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
const filename = require.resolve('../src/routes/ReadingTorrents/ArchiveReader.js');
const nodes = tree => !tree || typeof tree !== 'object' ? [] : [tree, ...[tree.children].flat(Infinity).flatMap(nodes)];

for (const extension of ['epub', 'cbz']) test(`${extension} navigation and page jumps preserve validated resume`, async () => {
    const compiled = babel.transformSync(fs.readFileSync(filename, 'utf8').replace("import('./archive')", 'Promise.resolve({ openArchive: fixtureOpenArchive })'), {
        configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')], filename,
    }).code;
    let slots = [], cursor = 0, effects = [], closed = 0;
    const saved = new Map(), dialog = { top: 0, scrollTo({ top }) { this.top = top; } };
    const readingBody = { top: 500, scrollHeight: 912, lastScroll: null, scrollTo(options) { this.top = options.top; this.lastScroll = { ...options }; } }, jumpDetails = { open: true };
    let readerFocus = 0;
    const react = {
        createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
        useState(initial) {
            const i = cursor++;
            if (!(i in slots)) slots[i] = { value: typeof initial === 'function' ? initial() : initial };
            return [slots[i].value, value => { slots[i].value = typeof value === 'function' ? value(slots[i].value) : value; }];
        },
        useRef(initial) { const i = cursor++; if (!(i in slots)) slots[i] = { current: initial }; return slots[i]; },
        useId() { return 'reader-jump-' + cursor++; },
        useEffect(fn, deps) {
            const i = cursor++, old = slots[i];
            if (!old || deps.some((dep, n) => dep !== old.deps[n])) effects.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; });
        },
    };
    const mod = { exports: {} };
    vm.runInNewContext(compiled, { module: mod, exports: mod.exports, AbortController, URL,
        localStorage: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) },
        fixtureOpenArchive: async () => ({ count: 190, page: async n => ({ blocks: ['Section ' + n] }), close() { closed++; } }),
        require(name) {
            if (name === 'react') return react;
            if (name === 'prop-types') return require(name);
            if (name.endsWith('readingDiscovery.en.json')) return require('../src/translations/readingDiscovery.en.json');
            if (name === '../Books/booksRecent') return { updateRecent() {} };
            if (name === './reading.less') return new Proxy({}, { get: (_, key) => key });
            throw Error(name);
        },
    }, { filename });
    const identity = 'a'.repeat(64), file = { id: 'test:0', name: 'Book.' + extension, kind: extension === 'cbz' ? 'manga' : 'books' };
    function render() {
        cursor = 0; effects = [];
        const tree = mod.exports({ identity, file, blob: file, onClose() {} });
        if (tree.props.ref) tree.props.ref.current = { parentElement: readingBody, focus() { readerFocus++; }, closest(selector) { assert.equal(selector, 'dialog'); return dialog; } };
        for (const node of nodes(tree)) if (node.type === 'input' && node.props.ref) node.props.ref.current = { focus() {} };
        effects.forEach(effect => effect());
        return tree;
    }
    render(); await new Promise(setImmediate);
    render(); await new Promise(setImmediate);
    let tree = render();
    assert.equal(saved.get('sahilo-reading:' + identity + ':test:0'), '0');
    readingBody.top = 500;
    nodes(tree).find(n => n.type === 'button' && n.children.includes('Next')).props.onClick();
    render(); await new Promise(setImmediate); tree = render();
    assert.equal(readingBody.top, 0, 'advancing a long section must reset the reading body while the Close header stays outside it');
    assert.equal(saved.get('sahilo-reading:' + identity + ':test:0'), '1');
    assert.ok(nodes(tree).some(n => n.type === 'p' && n.children.includes('Section 1')));
    const input = () => nodes(tree).find(n => n.type === 'input' && n.props.type === 'number');
    const form = () => nodes(tree).find(n => n.type === 'form');
    assert.ok(form(), 'long volumes need a direct page or section jump');
    assert.equal(form().props['aria-label'], extension === 'cbz' ? 'Go to page' : 'Go to section');
    assert.equal(input().props.min, 1); assert.equal(input().props.max, 190);
    assert.equal(String(input().props.value), '2', 'Next also updates the jump field');
    const settle = async () => { render(); await new Promise(setImmediate); render(); await new Promise(setImmediate); tree = render(); };
    const submit = async value => {
        input().props.onChange({ target: { value } }); tree = render();
        let prevented = false;
        form().props.onSubmit({ preventDefault() { prevented = true; }, currentTarget: { closest(selector) { assert.equal(selector, 'details'); return jumpDetails; } } });
        assert.ok(prevented); await settle();
    };
    await submit('190');
    assert.equal(jumpDetails.open, false, 'a valid jump returns the space used by its disclosure to the page');
    assert.equal(readerFocus, 1, 'a valid jump returns keyboard focus to the reader');
    assert.equal(saved.get('sahilo-reading:' + identity + ':test:0'), '189');
    assert.ok(nodes(tree).some(n => n.type === 'p' && n.children.includes('Section 189')));
    assert.ok(nodes(tree).find(n => n.type === 'button' && n.children.includes('Next')).props.disabled);
    for (const value of ['', '0', '-1', '191', '1.5', '1e2', '9007199254740992']) {
        jumpDetails.open = true;
        await submit(value);
        assert.equal(jumpDetails.open, true, 'invalid input stays available for correction');
        assert.equal(readerFocus, 1, 'invalid input does not move focus to the reader');
        assert.equal(saved.get('sahilo-reading:' + identity + ':test:0'), '189', 'invalid input cannot alter saved progress');
        assert.ok(input().props['aria-invalid']);
        const error = nodes(tree).find(n => n.props.role === 'alert');
        assert.ok(error); assert.equal(input().props['aria-describedby'], error.props.id);
    }
    await submit('1');
    assert.equal(saved.get('sahilo-reading:' + identity + ':test:0'), '0');
    assert.equal(String(input().props.value), '1');
    assert.ok(!input().props['aria-invalid']);
    input().props.onChange({ target: { value: '0' } }); tree = render();
    let invalidPrevented = false;
    input().props.onInvalid({ preventDefault() { invalidPrevented = true; } }); tree = render();
    assert.ok(invalidPrevented); assert.ok(input().props['aria-invalid'], 'native validation uses the accessible inline error');
    nodes(tree).find(n => n.type === 'button' && n.children.includes('Next')).props.onClick();
    await settle();
    assert.equal(String(input().props.value), '2'); assert.ok(!input().props['aria-invalid']);
    assert.equal(tree.type, 'section');
    assert.equal(typeof tree.props.onKeyDown, 'function');
    const pressKey = (overrides) => {
        let prevented = false;
        tree.props.onKeyDown(Object.assign({
            key: 'End', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, defaultPrevented: false,
            nativeEvent: { isComposing: false }, target: { tagName: 'SECTION' },
            preventDefault() { prevented = true; },
        }, overrides));
        return prevented;
    };
    readingBody.top = 420;
    readingBody.scrollHeight = 912;
    readingBody.lastScroll = { top: 420, behavior: 'sentinel' };
    for (const target of [
        { tagName: 'INPUT' }, { tagName: 'TEXTAREA' }, { tagName: 'SELECT' },
        { tagName: 'SPAN', isContentEditable: true },
        { tagName: 'B', closest: (selector) => selector.includes('contenteditable') ? { tagName: 'DIV' } : null },
        { tagName: 'DIV', closest: (selector) => selector.includes('input') ? { tagName: 'INPUT' } : null },
    ]) {
        assert.equal(pressKey({ key: 'End', target }), false, 'editable ' + target.tagName);
        assert.equal(pressKey({ key: 'Home', target }), false, 'editable ' + target.tagName);
    }
    for (const modifier of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey']) {
        assert.equal(pressKey({ key: 'Home', [modifier]: true }), false, modifier);
        assert.equal(pressKey({ key: 'End', [modifier]: true }), false, modifier);
    }
    assert.equal(pressKey({ key: 'End', defaultPrevented: true }), false);
    assert.equal(pressKey({ key: 'Home', isComposing: false, nativeEvent: { isComposing: true } }), false);
    for (const key of ['ArrowDown', 'PageDown', ' ', 'a', 'Enter']) assert.equal(pressKey({ key }), false, key);
    assert.equal(readingBody.top, 420);
    assert.deepEqual(readingBody.lastScroll, { top: 420, behavior: 'sentinel' });
    assert.equal(pressKey({ key: 'Home' }), true);
    assert.deepEqual(readingBody.lastScroll, { top: 0, behavior: 'instant' });
    readingBody.top = 380;
    assert.equal(pressKey({ key: 'End', isComposing: true }), false);
    assert.equal(pressKey({ key: 'End' }), true);
    assert.equal(readingBody.top, readingBody.scrollHeight);
    assert.deepEqual(readingBody.lastScroll, { top: 912, behavior: 'instant' });
    const savedParent = tree.props.ref.current.parentElement;
    tree.props.ref.current.parentElement = null;
    readingBody.top = 460;
    assert.equal(pressKey({ key: 'End' }), false);
    assert.equal(readingBody.top, 460);
    tree.props.ref.current.parentElement = savedParent;
    const attached = tree.props.ref.current;
    tree.props.ref.current = null;
    assert.equal(pressKey({ key: 'Home' }), false);
    assert.equal(readingBody.top, 460);
    tree.props.ref.current = attached;
    assert.equal(saved.get('sahilo-reading:' + identity + ':test:0'), '1');
    slots.forEach(slot => slot?.cleanup?.());
    assert.equal(closed, 1);
});
