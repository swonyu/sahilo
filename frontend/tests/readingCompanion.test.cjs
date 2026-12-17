const test = require('node:test');
const assert = require('node:assert/strict');
const { createPrivateNotes, priorReferences, createPassage, readPassage, estimateMinutes } = require('../src/routes/Books/readingToolsModel');
const { alignDelay, publish, subscribe } = require('../src/routes/Player/subtitlePreviewModel');
const mangaContext = { module: { exports: {} } };
require('node:vm').runInNewContext(require('node:fs').readFileSync(require('node:path').resolve(__dirname, '../../gateway/manga/reader-tools.js'), 'utf8'), mangaContext);
const manga = mangaContext.module.exports;
const memory = () => { const values = new Map(); return { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) }; };
test('private notes persist exact positions and reject stale owners and editions', () => {
    const storage = memory(), owner = 'a'.repeat(64); let active = owner;
    const args = { storage, owner, resource: 'book:edition-1', currentOwner: () => active };
    const store = createPrivateNotes(args); store.add('Arabic name: سمير', 12, 304.5);
    assert.equal(createPrivateNotes(args).read()[0].offset, 304.5);
    assert.equal(createPrivateNotes({ ...args, resource: 'book:edition-2' }).read().length, 0);
    active = 'b'.repeat(64); assert.throws(() => store.read()); assert.throws(() => store.add('wrong account', 2));
    assert.deepEqual(createPrivateNotes({ ...args, owner: active }).read(), []);
});
test('prior references cannot expose later sections or current-page future context', () => {
    const pages = new Map([[1, 'Amir was a gardener.'], [2, 'Amir is innocent. FUTURE SECRET'], [3, 'Amir is the murderer.']]);
    assert.deepEqual(priorReferences(pages, 'Amir', 2, 0).map(row => row.text), ['Amir was a gardener.']);
    const result = priorReferences(pages, 'Amir', 2, 17).map(row => row.text).join(' ');
    assert.ok(!result.includes('SECRET')); assert.ok(!result.includes('murderer'));
});
test('passage links survive whitespace changes without notes, owners, or credentials', () => {
    const packet = createPassage({ title: 'A book', bookId: 'pg-123', section: 7, anchor: 'This  is\na short passage.' });
    const url = `https://example.test/#/books?passage=${encodeURIComponent(JSON.stringify(packet))}`;
    assert.deepEqual(readPassage(url), packet); assert.equal(packet.anchor, 'This is a short passage.');
    assert.throws(() => readPassage(JSON.stringify({ ...packet, section: -1 })));
    assert.throws(() => createPassage({ title: 'X', section: 1, anchor: 'x'.repeat(241) }));
    assert.equal('bookId' in createPassage({ title: 'Local file', bookId: 'local', section: 1, anchor: 'A locally shared passage.' }), false);
});
test('estimates require measured time; subtitle sync uses millisecond cue starts', () => {
    assert.equal(estimateMinutes(5, 0, 0), null); assert.equal(estimateMinutes(5, 2, 120), 5);
    assert.equal(alignDelay(12000, 10000), 2000); assert.equal(alignDelay(9000, 10000), -1000); assert.equal(alignDelay(null, 10000), null);
    const received = []; const off = subscribe(value => received.push(value)); publish({ text: 'مرحبا', start: 10000 }); off(); publish(null);
    assert.deepEqual(received, [{ text: 'مرحبا', start: 10000 }]);
});
test('manga pairs require explicit adjacent pages; private labels reopen exact chapter and offset', () => {
    assert.equal(JSON.stringify(manga.pairs(undefined, 20)), '[]');
    assert.equal(JSON.stringify(manga.pairs([[2, 3], [3, 4], [9, 12], [20, 21]], 20)), '[[2,3]]');
    const owner = 'a'.repeat(64); let active = owner;
    const store = manga.create({ storage: memory(), owner, series: 'series-1', currentOwner: () => active });
    store.add('chapter-4', 9, .65, 'The umbrella panel'); store.pair('chapter-4', 8, 20);
    assert.deepEqual(JSON.parse(JSON.stringify(store.read().notes[0])), { book: 'chapter-4', page: 9, offset: .65, label: 'The umbrella panel' });
    assert.equal(JSON.stringify(store.read().pairs['chapter-4']), '[[8,9]]'); store.pair('chapter-4', 8, 20); assert.equal(JSON.stringify(store.read().pairs['chapter-4']), '[]');
    active = 'b'.repeat(64); assert.throws(() => store.read()); assert.throws(() => store.add('chapter-4', 8, 0, 'Leak'));
});

function component(file, globals = {}, mocks = {}) {
    const slots = []; let cursor = 0, effects = [];
    const changed = (previous, deps) => !previous || deps.some((value, index) => value !== previous.deps[index]);
    const React = {
        createElement: (type, props, ...children) => ({ type, props: props || {}, children }), Fragment: 'fragment',
        useState(initial) { const index = cursor++; if (!(index in slots)) slots[index] = { value: typeof initial === 'function' ? initial() : initial }; return [slots[index].value, value => { slots[index].value = typeof value === 'function' ? value(slots[index].value) : value; }]; },
        useRef(value) { const index = cursor++; return slots[index] ||= { current: value }; },
        useMemo(fn, deps) { const index = cursor++; if (changed(slots[index], deps)) slots[index] = { value: fn(), deps }; return slots[index].value; },
        useCallback(fn, deps) { return this.useMemo(() => fn, deps); },
        useEffect(fn, deps) { const index = cursor++; if (changed(slots[index], deps)) effects.push(() => { slots[index]?.cleanup?.(); slots[index] = { deps, cleanup: fn() }; }); },
    };
    const render = require('./helpers/actualModuleHarness.cjs').loadActualModule(file, { react: React, ...mocks }, globals);
    return { render(props) { cursor = 0; effects = []; const tree = render(props); effects.forEach(fn => fn()); return tree; }, close() { slots.forEach(slot => slot.cleanup?.()); } };
}
const nodes = tree => !tree || typeof tree !== 'object' ? [] : [tree, ...[tree.children].flat(Infinity).flatMap(nodes)];
const node = (tree, type, text) => nodes(tree).find(value => value.type === type && (!text || value.children.includes(text)));
const flush = () => new Promise(resolve => setImmediate(resolve));
test('actual companion pins notes, restricts reference results after backward navigation, and receives a passage', async () => {
    const owner = 'a'.repeat(64), storage = memory(), jumps = []; let active = owner;
    const texts = { 1: 'Amir was a gardener and grew roses.', 2: 'The story continues.', 3: 'Amir is innocent.', 4: 'Amir secretly committed the crime.' };
    const props = { owner, resource: 'fixture-book', title: 'Fixture', bookId: 'pg-123', section: 3, total: 4, text: texts[3], offset: 128, currentOwner: () => active, onJump: (...args) => jumps.push(args), readSection: async index => texts[index] };
    const h = component('routes/Books/ReadingCompanion.js', { window: { localStorage: storage, location: { origin: 'https://example.test', pathname: '/' }, getSelection: () => ({ toString: () => texts[3] }) }, document: { hidden: false, hasFocus: () => true }, navigator: { clipboard: { writeText: async () => {} } }, setInterval: () => 1, clearInterval() {} });
    h.render(props); let tree = h.render(props);
    node(tree, 'textarea').props.onChange({ target: { value: 'Remember the gardener' } }); tree = h.render(props);
    node(tree, 'form').props.onSubmit({ preventDefault() {} }); tree = h.render(props);
    const store = createPrivateNotes({ storage, owner, resource: 'fixture-book', currentOwner: () => active });
    assert.equal(store.read()[0].offset, 128);
    nodes(tree).find(value => value.type === 'input' && value.props.type === 'search').props.onChange({ target: { value: 'Amir' } }); tree = h.render(props);
    nodes(tree).filter(value => value.type === 'form')[1].props.onSubmit({ preventDefault() {} }); await flush(); tree = h.render(props);
    assert.equal(node(tree, 'q').children[0], texts[1]);
    tree = h.render({ ...props, section: 1, text: texts[1] }); assert.equal(node(tree, 'q'), undefined);
    const packet = createPassage({ title: 'Fixture', bookId: 'pg-123', section: 2, anchor: texts[1] });
    const received = { ...props, initialPassage: JSON.stringify(packet) }; h.render(received); tree = h.render(received);
    nodes(tree).filter(value => value.type === 'form')[2].props.onSubmit({ preventDefault() {} }); await flush(); h.render(received);
    assert.deepEqual(jumps.at(-1), [1, 0, texts[1]], 'anchor relocates even when the supplied section differs');
    active = 'b'.repeat(64); tree = h.render(received); node(tree, 'form').props.onSubmit({ preventDefault() {} }); tree = h.render(received);
    assert.equal(nodes(tree).filter(value => value.type === 'li').length, 0); h.close();
});
test('actual subtitle preview aligns a chosen Arabic line then clears it on source replacement', () => {
    const changes = [], session = {};
    const h = component('routes/Player/SubtitleLinePreview.js', {}, { './SubtitlesMenu/styles': {} });
    const props = { time: 10000, trackId: 'ar', delay: 0, onDelay: value => changes.push(value), session };
    h.render(props); publish({ text: 'مرحبا بالعالم', start: 10000 }); let tree = h.render(props);
    assert.equal(nodes(tree).find(value => value.props.lang === 'ar').children[0], 'مرحبا بالعالم');
    node(tree, 'button', 'Use this line').props.onClick(); tree = h.render({ ...props, time: 12500 });
    node(tree, 'button', 'This line is spoken now').props.onClick(); assert.deepEqual(changes, [2500]);
    h.render({ ...props, session: {} }); tree = h.render({ ...props, session: {} });
    assert.equal(node(tree, 'button', 'This line is spoken now').props.disabled, true); h.close();
});
