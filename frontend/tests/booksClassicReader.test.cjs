const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
const { createClassicProgress } = require('../src/routes/Books/booksClassics');
const filename = require.resolve('../src/routes/Books/ClassicReader');
const source = babel.transformSync(fs.readFileSync(process.env.CLASSIC_READER_SOURCE || filename, 'utf8'), { configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')], filename }).code;
const nodes = tree => !tree || typeof tree !== 'object' ? [] : [tree, ...[tree.children].flat(Infinity).flatMap(nodes)];
function harness(book, transport, saved, options = {}) {
    const owner = 'a'.repeat(64), storage = new Map([['streamio-account', owner]]), listeners = new Map(), calls = [], writes = [];
    const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => { writes.push({ key, value }); storage.set(key, value); } };
    const progress = createClassicProgress({ storage: localStorage, owner, currentOwner: () => localStorage.getItem('streamio-account') });
    if (saved) progress.save(saved.edition, saved.mode, saved.index, saved.position);
    let cursor = 0, slots = [], pending = [], tree, expired = 0, modelIdentity = owner;
    const react = { createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
        useState(value) { const i = cursor++; if (!(i in slots)) slots[i] = { value: typeof value === 'function' ? value() : value }; return [slots[i].value, next => { slots[i].value = typeof next === 'function' ? next(slots[i].value) : next; }]; },
        useRef(value) { const i = cursor++; if (!(i in slots)) slots[i] = { current: value }; return slots[i]; },
        useEffect(fn, deps) { const i = cursor++, old = slots[i]; if (!old || deps.some((v, n) => v !== old.deps[n])) pending.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; }); },
    };
    react.useLayoutEffect = react.useEffect;
    const documentListeners = new Map();
    const document = { addEventListener: (name, fn) => documentListeners.set(name, fn), removeEventListener: name => documentListeners.delete(name), ...options.document };
    const mod = { exports: {} }, onSessionExpired = () => expired++;
    vm.runInNewContext(source, { module: mod, exports: mod.exports, localStorage, document, Date: options.now ? class extends Date { static now() { return options.now(); } } : Date, window: { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name) }, require(name) {
        if (name === 'react') return react;
        if (name === './ReadingCompanion') return 'ReadingCompanion'; // Child behavior has its own focused tests.
        if (name === 'react-focus-lock') return { default: 'FocusLock' };
        if (name === 'prop-types') return require('prop-types');
        if (name === './Books.less') return new Proxy({}, { get: (_, name) => name });
        if (name === '../../common/workspaceAccessRequest') return { peekWorkspaceAccess: () => ({ accountId: localStorage.getItem('streamio-account') }) };
        if (name === './booksSearch') return { startBooksSearchRequest: (url, options) => require('../src/routes/Books/booksSearch').startBooksSearchRequest(url, { ...options, fetchImpl: (url, options) => { calls.push({ url, options }); return transport(url, options); } }) };
        return require('../src/routes/Books/' + name.slice(2));
    } }, { filename });
    const render = () => { cursor = 0; pending = []; tree = mod.exports({ book, identity: modelIdentity, onClose() {}, onSessionExpired }); if (options.frame) { const frame = nodes(tree).find(n => n.props.className?.split(' ').includes('reader-frame')); if (frame) frame.props.ref.current = options.frame; } pending.forEach(fn => fn()); return tree; };
    return { calls, writes, listeners, progress, storage, render, document, documentListeners, replaceBook(next) { book = next; }, replaceIdentity(next) { modelIdentity = next; }, get expired() { return expired; }, async flush() { for (let n = 0; n < 5; n++) { await new Promise(resolve => setTimeout(resolve, 0)); render(); } return tree; }, dispose() { slots.forEach(slot => slot.cleanup?.()); }, changeAccount() { storage.set('streamio-account', 'b'.repeat(64)); listeners.get('storage')?.({ key: 'streamio-account' }); } };
}
test('actual text reader requests the saved section first, cancels stale pages and stops on account change', async () => {
    const { CLASSIC_BOOKS, publicClassic, createClassicReader } = await import('./fixtures/books.mjs');
    const book = publicClassic(CLASSIC_BOOKS[0]), reader = createClassicReader();
    const h = harness(book, async url => new Response(JSON.stringify(reader.text(book.id, new URL(url, 'https://test.invalid').searchParams.get('page')))), { edition: book.editionVersion, mode: 'text', index: 3, position: 120 });
    try {
        h.render(); let tree = await h.flush();
        assert.equal(h.calls.length, 1); assert.match(h.calls[0].url, /page=4$/);
        const sources = nodes(tree).find(n => n.type === 'details');
        assert.equal(sources.props.open, undefined);
        assert.ok(nodes(sources).some(n => n.type === 'p' && n.children.includes(require('../src/routes/Books/booksClassicsCopy').gutenbergNoticeBefore)));
        assert.equal(h.progress.load(book.editionVersion, 'text').position, 120);
        const previousText = nodes(tree).find(n => n.props['aria-label'] === `Read ${book.title}`);
        const next = nodes(tree).find(n => n.type === 'button' && n.children.includes('Next')); next.props.onClick(); tree = await h.flush();
        assert.match(h.calls.at(-1).url, /page=5$/); assert.equal(h.calls[0].options.signal.aborted, true);
        const currentText = nodes(tree).find(n => n.props['aria-label'] === `Read ${book.title}`);
        currentText.props.ref.current = { scrollTop: 80 };
        currentText.props.onBlur({ currentTarget: { scrollTop: 80 } });
        previousText.props.onBlur({ currentTarget: { scrollTop: 999 } });
        assert.equal(h.progress.load(book.editionVersion, 'text').index, 4);
        assert.equal(h.progress.load(book.editionVersion, 'text').position, 80);
        nodes(tree).find(n => n.type === 'button' && n.children.includes('Previous')).props.onClick(); tree = await h.flush();
        const reopenedText = nodes(tree).find(n => n.props['aria-label'] === `Read ${book.title}`);
        reopenedText.props.ref.current = { scrollTop: 40 };
        reopenedText.props.onBlur({ currentTarget: { scrollTop: 40 } });
        previousText.props.onBlur({ currentTarget: { scrollTop: 999 } });
        assert.equal(h.progress.load(book.editionVersion, 'text').index, 3);
        assert.equal(h.progress.load(book.editionVersion, 'text').position, 40);
        h.changeAccount(); assert.equal(h.expired, 1); assert.equal(nodes(h.render()).some(n => n.props['aria-label'] === 'Read The Republic'), false);
    } finally { h.dispose(); }
});
test('actual audio reader restores position, ignores old track callbacks and unloads media on account change', async () => {
    const { CLASSIC_BOOKS, publicClassic } = await import('./fixtures/books.mjs');
    const raw = CLASSIC_BOOKS[0], book = { ...publicClassic(raw), readerMode: 'audio' };
    const payload = { ...raw.audio, id: raw.id, editionVersion: raw.editionVersion };
    const h = harness(book, async () => new Response(JSON.stringify(payload)), { edition: raw.audio.version, mode: 'audio', index: 2, position: 45 });
    let paused = 0, unloaded = 0;
    try {
        h.render(); let tree = await h.flush();
        const node = nodes(tree).find(n => n.type === 'audio');
        const audio = { duration: 1000, currentTime: 0, pause() { paused++; }, removeAttribute(name) { if (name === 'src') unloaded++; }, load() {} };
        node.props.ref.current = audio; node.props.onLoadedMetadata({ currentTarget: audio }); assert.equal(audio.currentTime, 45);
        audio.currentTime = 72; node.props.onPause({ currentTarget: audio }); assert.equal(h.progress.load(raw.audio.version, 'audio').position, 72);
        node.props.onPause({ currentTarget: { currentTime: 999 } }); assert.equal(h.progress.load(raw.audio.version, 'audio').position, 72);
        h.changeAccount(); assert.equal(h.expired, 1); assert.ok(paused >= 1); assert.equal(unloaded, 1);
        assert.equal(nodes(h.render()).some(n => n.type === 'audio'), false);
    } finally { h.dispose(); }
});

for (const action of ['Back to books', 'Next chapter']) test(`audio ${action} preserves the last sample before a queued error`, async () => {
    const { CLASSIC_BOOKS, publicClassic } = await import('./fixtures/books.mjs');
    const raw = CLASSIC_BOOKS[0], book = { ...publicClassic(raw), readerMode: 'audio' };
    for (const failure of ['empty', 'error']) {
        const h = harness(book, async () => new Response(JSON.stringify({ ...raw.audio, id: raw.id, editionVersion: raw.editionVersion })), { edition: raw.audio.version, mode: 'audio', index: 2, position: 45 });
        try {
            h.render(); const tree = await h.flush(), node = nodes(tree).find(n => n.type === 'audio');
            const audio = { duration: 1000, currentTime: 0, readyState: 4, pause() {}, removeAttribute() {}, load() {} };
            node.props.ref.current = audio; node.props.onLoadedMetadata({ currentTarget: audio });
            audio.currentTime = 72; node.props.onTimeUpdate({ currentTarget: audio });
            audio.currentTime = 0;
            if (failure === 'empty') audio.readyState = 0;
            else audio.error = { code: 2 };
            nodes(tree).find(n => n.type === 'button' && n.children.includes(action)).props.onClick();
            assert.equal(h.progress.load(raw.audio.version, 'audio').position, 72, failure);
            assert.equal(h.progress.load(raw.audio.version, 'audio').index, 2);
        } finally { h.dispose(); }
    }
});

test('loaded audio still saves a real seek to zero and the new chapter after shorter media restoration', async () => {
    const { CLASSIC_BOOKS, publicClassic } = await import('./fixtures/books.mjs');
    const raw = CLASSIC_BOOKS[0], book = { ...publicClassic(raw), readerMode: 'audio' };
    const h = harness(book, async () => new Response(JSON.stringify({ ...raw.audio, id: raw.id, editionVersion: raw.editionVersion })), { edition: raw.audio.version, mode: 'audio', index: 2, position: 45 });
    try {
        h.render(); let tree = await h.flush(), node = nodes(tree).find(n => n.type === 'audio');
        const audio = { duration: 30, currentTime: 0, readyState: 4, pause() {}, removeAttribute() {}, load() {} };
        node.props.ref.current = audio; node.props.onLoadedMetadata({ currentTarget: audio });
        assert.equal(audio.currentTime, 29);
        audio.currentTime = 0;
        nodes(tree).find(n => n.type === 'button' && n.children.includes('Back to books')).props.onClick();
        assert.equal(h.progress.load(raw.audio.version, 'audio').position, 0);
        nodes(tree).find(n => n.type === 'button' && n.children.includes('Next chapter')).props.onClick();
        tree = await h.flush(); node = nodes(tree).find(n => n.type === 'audio');
        node.props.ref.current = audio; node.props.onLoadedMetadata({ currentTarget: audio });
        assert.equal(audio.currentTime, 0);
        audio.currentTime = 12; node.props.onPause({ currentTarget: audio });
        assert.equal(h.progress.load(raw.audio.version, 'audio').position, 12);
        assert.equal(h.progress.load(raw.audio.version, 'audio').index, 3);
    } finally { h.dispose(); }
});

for (const resetBeforeError of [false, true]) test(`audio retry retains position when native reset ${resetBeforeError ? 'precedes' : 'follows'} the error`, async () => {
    const { CLASSIC_BOOKS, publicClassic } = await import('./fixtures/books.mjs');
    const raw = CLASSIC_BOOKS[0], book = { ...publicClassic(raw), readerMode: 'audio' };
    const payload = { ...raw.audio, id: raw.id, editionVersion: raw.editionVersion };
    const h = harness(book, async () => new Response(JSON.stringify(payload)), { edition: raw.audio.version, mode: 'audio', index: 2, position: 45 });
    try {
        h.render(); let tree = await h.flush();
        const node = nodes(tree).find(n => n.type === 'audio');
        const audio = { duration: 1000, currentTime: 0, readyState: 4, pause() {}, removeAttribute() {}, load() { this.currentTime = 0; this.readyState = 0; node.props.onPause({ currentTarget: this }); node.props.onTimeUpdate({ currentTarget: this }); } };
        node.props.ref.current = audio; node.props.onLoadedMetadata({ currentTarget: audio });
        audio.currentTime = 70; node.props.onTimeUpdate({ currentTarget: audio });
        audio.currentTime = 72; node.props.onTimeUpdate({ currentTarget: audio });
        if (resetBeforeError) { audio.currentTime = 0; audio.readyState = 0; node.props.onPause({ currentTarget: audio }); node.props.onTimeUpdate({ currentTarget: audio }); }
        node.props.onError({ currentTarget: audio }); audio.currentTime = 0;
        tree = await h.flush(); nodes(tree).find(n => n.type === 'button' && n.children.includes('Try again')).props.onClick();
        audio.readyState = 1; node.props.onLoadedMetadata({ currentTarget: audio });
        assert.equal(audio.currentTime, 72);
        assert.equal(h.progress.load(raw.audio.version, 'audio').position, 72);
        assert.equal(h.progress.load(raw.audio.version, 'audio').index, 2);
    } finally { h.dispose(); }
});

test('Next keeps the reading frame mounted while loading and failure retry targets the requested section', async () => {
    const { CLASSIC_BOOKS, publicClassic, createClassicReader } = await import('./fixtures/books.mjs');
    const book = publicClassic(CLASSIC_BOOKS[0]), reader = createClassicReader();
    let pending, fail = true;
    const h = harness(book, async url => {
        const page = Number(new URL(url, 'https://test.invalid').searchParams.get('page'));
        if (page === 2 && fail) return new Promise(resolve => { pending = resolve; });
        return new Response(JSON.stringify(reader.text(book.id, String(page))));
    });
    try {
        h.render(); let tree = await h.flush();
        const pane = nodes(tree).find(n => n.props['aria-label'] === `Read ${book.title}`);
        pane.props.ref.current = { scrollTop: 210 };
        pane.props.onBlur({ currentTarget: { scrollTop: 210 } });
        nodes(tree).find(n => n.type === 'button' && n.children.includes('Next')).props.onClick();
        tree = await h.flush();
        assert.ok(nodes(tree).some(n => n.props['aria-label'] === `Read ${book.title}`), 'text viewport must not unmount while waiting');
        assert.ok(nodes(tree).some(n => n.type === 'nav'), 'navigation must retain its layout space');
        assert.equal(h.progress.load(book.editionVersion, 'text').position, 210);
        pending(new Response('{}', { status: 503 })); tree = await h.flush();
        assert.ok(nodes(tree).some(n => n.props['aria-label'] === `Read ${book.title}`), 'error must retain reader frame');
        fail = false;
        nodes(tree).find(n => n.type === 'button' && n.children.includes('Try again')).props.onClick();
        tree = await h.flush();
        assert.match(h.calls.at(-1).url, /page=2$/);
        assert.equal(h.progress.load(book.editionVersion, 'text').index, 1);
        assert.equal(h.progress.load(book.editionVersion, 'text').position, 0);
        assert.ok(nodes(tree).some(n => n.type === 'p' && n.children.includes(reader.text(book.id, '2').text)));
    } finally { pending?.(new Response('{}', { status: 503 })); h.dispose(); }
});

for (const mode of ['missing', 'denied']) test(`fullscreen ${mode} uses an escapable expanded reader and retains loaded section`, async () => {
    const { CLASSIC_BOOKS, publicClassic, createClassicReader } = await import('./fixtures/books.mjs');
    const book = publicClassic(CLASSIC_BOOKS[0]), reader = createClassicReader();
    const frame = { getBoundingClientRect: () => ({ height: 600 }), ...(mode === 'denied' ? { requestFullscreen: () => Promise.reject(Error('denied')) } : {}) };
    const h = harness(book, async url => new Response(JSON.stringify(reader.text(book.id, new URL(url, 'https://test.invalid').searchParams.get('page')))), undefined, {frame});
    try {
        h.render(); let tree = await h.flush();
        nodes(tree).find(n => n.props['aria-label'] === 'Enter fullscreen').props.onClick(); tree = await h.flush();
        assert.ok(nodes(tree).some(n => n.props.className?.split(' ').includes('reader-expanded')));
        assert.equal(nodes(tree).find(n => n.type === 'FocusLock').props.disabled, false);
        const expanded = nodes(tree).find(n => n.props.className?.split(' ').includes('reader-expanded'));
        let prevented = false; expanded.props.onKeyDown({ key: 'Escape', preventDefault() { prevented = true; } }); tree = await h.flush();
        assert.equal(prevented, true);
        assert.equal(nodes(tree).some(n => n.props.className?.split(' ').includes('reader-expanded')), false);
        assert.equal(h.calls.length, 1, 'fullscreen must not reload the book');
    } finally { h.dispose(); }
});

test('late native fullscreen after closing exits only the reader that requested it', async () => {
    const { CLASSIC_BOOKS, publicClassic, createClassicReader } = await import('./fixtures/books.mjs');
    const book = publicClassic(CLASSIC_BOOKS[0]), reader = createClassicReader();
    for (const own of [true, false]) {
        let resolve, exited = 0;
        const frame = { getBoundingClientRect: () => ({height: 600}), requestFullscreen: () => new Promise(r => {resolve = r;}) };
        const h = harness(book, async url => new Response(JSON.stringify(reader.text(book.id, new URL(url, 'https://test.invalid').searchParams.get('page')))), undefined, {frame, document: {exitFullscreen: () => {exited++; return Promise.resolve();}}});
        try {
            h.render(); let tree = await h.flush();
            nodes(tree).find(n => n.props['aria-label'] === 'Enter fullscreen').props.onClick();
            nodes(tree).find(n => n.props['aria-label'] === 'Back to books').props.onClick(); h.dispose();
            h.document.fullscreenElement = own ? frame : {};
            resolve(); await h.flush(); assert.equal(exited, own ? 1 : 0);
        } finally { h.document.fullscreenElement = null; h.dispose(); }
    }
});


test('expanded reader hides higher-stacked shell siblings and restores their original styles', async () => {
    const { CLASSIC_BOOKS, publicClassic, createClassicReader } = await import('./fixtures/books.mjs');
    const book = publicClassic(CLASSIC_BOOKS[0]), reader = createClassicReader();
    const attributes = new Map([['aria-hidden', 'false']]), properties = new Map([['opacity', ['0.8', 'important']]]);
    const sibling = {hasAttribute: name => attributes.has(name), getAttribute: name => attributes.get(name) ?? null,
        setAttribute: (name, value) => attributes.set(name, value), removeAttribute: name => attributes.delete(name),
        style: {getPropertyValue: name => properties.get(name)?.[0] || '', getPropertyPriority: name => properties.get(name)?.[1] || '',
            setProperty: (name, value, priority) => properties.set(name, [value, priority]), removeProperty: name => properties.delete(name)}};
    const frame = { getBoundingClientRect: () => ({height: 600}) }; frame.parentElement = {children: [frame, sibling]};
    const h = harness(book, async url => new Response(JSON.stringify(reader.text(book.id, new URL(url, 'https://test.invalid').searchParams.get('page')))), undefined, {frame});
    try {
        h.render(); let tree = await h.flush();
        nodes(tree).find(n => n.props['aria-label'] === 'Enter fullscreen').props.onClick(); tree = await h.flush();
        assert.deepEqual(properties.get('opacity'), ['0', 'important']); assert.equal(attributes.get('aria-hidden'), 'true'); assert.ok(attributes.has('inert'));
        nodes(tree).find(n => n.props['aria-label'] === 'Exit expanded view').props.onClick(); await h.flush();
        assert.deepEqual(properties.get('opacity'), ['0.8', 'important']); assert.equal(attributes.get('aria-hidden'), 'false'); assert.equal(attributes.has('inert'), false);
    } finally { h.dispose(); }
});

test('native fullscreen reflects browser entry and Escape exit events without refetching', async () => {
    const { CLASSIC_BOOKS, publicClassic, createClassicReader } = await import('./fixtures/books.mjs');
    const book = publicClassic(CLASSIC_BOOKS[0]), reader = createClassicReader();
    const frame = {getBoundingClientRect: () => ({height: 600}), requestFullscreen: () => Promise.resolve()};
    const h = harness(book, async url => new Response(JSON.stringify(reader.text(book.id, new URL(url, 'https://test.invalid').searchParams.get('page')))), undefined, {frame});
    try {
        h.render(); let tree = await h.flush();
        nodes(tree).find(n => n.props['aria-label'] === 'Enter fullscreen').props.onClick();
        h.document.fullscreenElement = frame; h.documentListeners.get('fullscreenchange')(); tree = await h.flush();
        assert.ok(nodes(tree).some(n => n.props['aria-label'] === 'Exit fullscreen'));
        h.document.fullscreenElement = null; h.documentListeners.get('fullscreenchange')(); tree = await h.flush();
        assert.ok(nodes(tree).some(n => n.props['aria-label'] === 'Enter fullscreen')); assert.equal(h.calls.length, 1);
    } finally { h.document.fullscreenElement = null; h.dispose(); }
});

test('repeated fullscreen clicks share one pending browser request', async () => {
    const { CLASSIC_BOOKS, publicClassic, createClassicReader } = await import('./fixtures/books.mjs');
    const book = publicClassic(CLASSIC_BOOKS[0]), reader = createClassicReader();
    let requested = 0, resolve;
    const frame = { getBoundingClientRect: () => ({height: 600}), requestFullscreen: () => { requested++; return new Promise(r => {resolve = r;}); } };
    const h = harness(book, async url => new Response(JSON.stringify(reader.text(book.id, new URL(url, 'https://test.invalid').searchParams.get('page')))), undefined, {frame});
    try {
        h.render(); let tree = await h.flush();
        nodes(tree).find(n => n.props['aria-label'] === 'Enter fullscreen').props.onClick(); tree = await h.flush();
        nodes(tree).find(n => n.props['aria-label'] === 'Enter fullscreen').props.onClick();
        assert.equal(requested, 1);
        resolve();
    } finally { h.dispose(); }
});

test('an older fullscreen completion cannot exit a newer request after native Escape and re-entry', async () => {
    const { CLASSIC_BOOKS, publicClassic, createClassicReader } = await import('./fixtures/books.mjs');
    const book = publicClassic(CLASSIC_BOOKS[0]), reader = createClassicReader();
    const requests = []; let exited = 0;
    const frame = { getBoundingClientRect: () => ({height: 600}), requestFullscreen: () => new Promise(resolve => requests.push(resolve)) };
    const h = harness(book, async url => new Response(JSON.stringify(reader.text(book.id, new URL(url, 'https://test.invalid').searchParams.get('page')))), undefined, {frame, document: {exitFullscreen: () => {exited++; return Promise.resolve();}}});
    try {
        h.render(); let tree = await h.flush();
        nodes(tree).find(n => n.props['aria-label'] === 'Enter fullscreen').props.onClick();
        h.document.fullscreenElement = frame; h.documentListeners.get('fullscreenchange')(); await h.flush();
        h.document.fullscreenElement = null; h.documentListeners.get('fullscreenchange')(); tree = await h.flush();
        nodes(tree).find(n => n.props['aria-label'] === 'Enter fullscreen').props.onClick();
        assert.equal(requests.length, 2, 'native Escape must allow re-entry');
        h.document.fullscreenElement = frame; h.documentListeners.get('fullscreenchange')(); await h.flush();
        requests[1](); await h.flush(); requests[0](); tree = await h.flush();
        assert.equal(exited, 0); assert.ok(nodes(tree).some(n => n.props['aria-label'] === 'Exit fullscreen'));
        assert.equal(h.calls.length, 1, 'fullscreen must not reload the book');
    } finally { h.document.fullscreenElement = null; h.dispose(); }
});

test('native Escape prevents an unsettled rejected request from reopening expanded mode', async () => {
    const { CLASSIC_BOOKS, publicClassic, createClassicReader } = await import('./fixtures/books.mjs');
    const book = publicClassic(CLASSIC_BOOKS[0]), reader = createClassicReader();
    let reject;
    const frame = { getBoundingClientRect: () => ({height: 600}), requestFullscreen: () => new Promise((_, no) => {reject = no;}) };
    const h = harness(book, async url => new Response(JSON.stringify(reader.text(book.id, new URL(url, 'https://test.invalid').searchParams.get('page')))), undefined, {frame});
    try {
        h.render(); let tree = await h.flush();
        nodes(tree).find(n => n.props['aria-label'] === 'Enter fullscreen').props.onClick();
        h.document.fullscreenElement = frame; h.documentListeners.get('fullscreenchange')(); await h.flush();
        h.document.fullscreenElement = null; h.documentListeners.get('fullscreenchange')(); await h.flush();
        reject(Error('cancelled')); tree = await h.flush();
        assert.ok(nodes(tree).some(n => n.props['aria-label'] === 'Enter fullscreen'));
        assert.equal(nodes(tree).some(n => n.props.className?.split(' ').includes('reader-expanded')), false);
    } finally { h.document.fullscreenElement = null; h.dispose(); }
});

async function loadedDepartureReader(mode) {
    const { CLASSIC_BOOKS, publicClassic, createClassicReader } = await import('./fixtures/books.mjs');
    const raw = CLASSIC_BOOKS[0], reader = createClassicReader();
    const book = { ...publicClassic(raw), ...(mode === 'audio' ? { readerMode: 'audio' } : {}) };
    const payload = { ...raw.audio, id: raw.id, editionVersion: raw.editionVersion };
    let now = 10000;
    const h = harness(book, async url => new Response(JSON.stringify(mode === 'audio' ? payload :
        reader.text(raw.id, new URL(url, 'https://test.invalid').searchParams.get('page')))), undefined, { now: () => now });
    h.render(); const tree = await h.flush();
    const node = nodes(tree).find(n => mode === 'audio' ? n.type === 'audio' : n.props['aria-label'] === 'Read ' + book.title);
    const element = mode === 'audio'
        ? { duration: 1000, currentTime: 0, readyState: 4, pause() {}, removeAttribute() {}, load() {} }
        : { scrollTop: 0 };
    node.props.ref.current = element;
    if (mode === 'audio') node.props.onLoadedMetadata({ currentTarget: element });
    const edition = mode === 'audio' ? raw.audio.version : book.editionVersion;
    const sample = position => {
        now += 10;
        if (mode === 'audio') { element.currentTime = position; node.props.onTimeUpdate({ currentTarget: element }); }
        else { element.scrollTop = position; node.props.onScroll({ currentTarget: element }); }
    };
    const depart = method => {
        if (method === 'unmount') h.dispose();
        else if (method === 'pagehide') h.listeners.get('pagehide')?.();
        else { h.document.hidden = true; h.documentListeners.get('visibilitychange')?.(); }
    };
    return { h, book, raw, node, element, edition, sample, depart };
}

for (const mode of ['text', 'audio']) for (const method of ['unmount', 'pagehide', 'hidden']) {
    test('actual ' + mode + ' reader flushes its trailing throttled position on ' + method, async () => {
        const r = await loadedDepartureReader(mode), first = mode === 'audio' ? 70 : 120, latest = mode === 'audio' ? 72 : 400;
        try {
            r.sample(first); r.sample(latest);
            assert.equal(r.h.progress.load(r.edition, mode).position, first, 'latest event is intentionally inside the save throttle');
            r.depart(method);
            assert.equal(r.h.progress.load(r.edition, mode).position, latest, 'departure must save the actual last accepted event');
            const writes = r.h.writes.length;
            r.depart(method); r.h.dispose(); r.h.dispose();
            assert.equal(r.h.writes.length, writes, 'repeat lifecycle notifications and cleanup do not write again');
            r.sample(latest + 100);
            assert.equal(r.h.writes.length, writes, 'late callbacks after disposal cannot resurrect progress');
        } finally { r.h.dispose(); }
    });
}

test('visible events do not bypass the reader throttle', async () => {
    const r = await loadedDepartureReader('text');
    try {
        r.sample(120); r.sample(400);
        r.h.document.hidden = false; r.h.documentListeners.get('visibilitychange')?.();
        assert.equal(r.h.progress.load(r.edition, 'text').position, 120);
    } finally { r.h.dispose(); }
});

for (const mode of ['text', 'audio']) for (const boundary of ['account-marker', 'account-cleared', 'account-event', 'identity-prop', 'book-prop']) {
    test('actual ' + mode + ' departure never writes a pending sample across ' + boundary, async () => {
        const r = await loadedDepartureReader(mode);
        try {
            r.sample(120); r.sample(400);
            const before = r.h.storage.get('streamio-classics-progress-v1');
            if (boundary === 'account-marker') r.h.storage.set('streamio-account', 'b'.repeat(64));
            if (boundary === 'account-cleared') r.h.storage.delete('streamio-account');
            if (boundary === 'account-event') r.h.changeAccount();
            if (boundary === 'identity-prop') { r.h.replaceIdentity('b'.repeat(64)); r.h.render(); }
            if (boundary === 'book-prop') { r.h.replaceBook({ ...r.book, editionVersion: 'f'.repeat(64) }); r.h.render(); }
            r.depart('pagehide'); r.depart('hidden'); r.h.dispose();
            const writes = r.h.writes.length;
            r.sample(999); r.h.dispose();
            assert.equal(r.h.storage.get('streamio-classics-progress-v1'), before);
            assert.equal(r.h.writes.length, writes, 'late old-session callback does not write');
        } finally { r.h.dispose(); }
    });
}

test('unloaded text and a late aborted response do not create a departure bookmark', async () => {
    const { CLASSIC_BOOKS, publicClassic, createClassicReader } = await import('./fixtures/books.mjs');
    const book = publicClassic(CLASSIC_BOOKS[0]), reader = createClassicReader(); let resolve;
    const h = harness(book, () => new Promise(done => { resolve = done; }));
    try {
        h.render();
        await new Promise(done => setTimeout(done, 0));
        assert.equal(typeof resolve, 'function', 'controlled request started before cancellation');
        h.listeners.get('pagehide')?.(); h.document.hidden = true; h.documentListeners.get('visibilitychange')?.();
        h.dispose();
        resolve(new Response(JSON.stringify(reader.text(book.id, '1'))));
        for (let n = 0; n < 5; n++) await new Promise(done => setTimeout(done, 0));
        assert.equal(h.storage.has('streamio-classics-progress-v1'), false);
        assert.equal(h.calls[0].options.signal.aborted, true);
    } finally { h.dispose(); }
});
