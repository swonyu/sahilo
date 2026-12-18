const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
// Replace only the module-loading boundary; run actual component lifecycle and cleanup.
const source = babel.transformSync(fs.readFileSync(require.resolve('../src/routes/Books/PdfReader.js'), 'utf8').replace(/await import\([^;]+\);/, 'await loadPdfJs();'), {
    configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')],
}).code;
const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const nodes = value => Array.isArray(value) ? value.flatMap(nodes) : value && typeof value === 'object' ? [value, ...nodes(value.children)] : [];
function harness(config = {}) {
    const slots = [], jobs = [], load = deferred(), pageRequests = [], renders = [], cleanups = [], workers = [];
    let clock = 0, timerId = 0;
    const timers = new Map(), visibilityListeners = new Set();
    const pageDocument = { visibilityState: 'visible', addEventListener(type, fn) { if (type === 'visibilitychange') visibilityListeners.add(fn); }, removeEventListener(type, fn) { if (type === 'visibilitychange') visibilityListeners.delete(fn); } };
    const schedule = config.clock ? (fn, delay) => { const id = ++timerId; timers.set(id, { fn, at: clock + delay }); return id; } : setTimeout;
    const cancel = config.clock ? id => timers.delete(id) : clearTimeout;
    class ReaderWorker {
        constructor(url, options) { this.url = url; this.options = options; this.listeners = new Map(); this.terminated = false; workers.push(this); }
        addEventListener(type, listener) { this.listeners.set(type, listener); }
        removeEventListener(type) { this.listeners.delete(type); }
        terminate() { this.terminated = true; }
        fail() { this.listeners.get('error')?.({}); }
    }
    let cursor = 0, tree, destroyed = 0, focus = 0, options, sessionExpired = 0;
    const onSessionExpired = () => { sessionExpired++; };
    const task = { promise: load.promise, async destroy() { destroyed++; } };
    const pdf = { numPages: config.pages || 3, fingerprints: ['abcdef1234567890'], getPage(number) { const request = deferred(); pageRequests.push({ number, ...request }); return request.promise; }, async destroy() { destroyed++; } };
    const canvas = { width: 0, height: 0, getContext: () => ({}) };
    const react = {
        createElement(type, attrs, ...children) { attrs ||= {}; if (attrs.ref) attrs.ref.current = type === 'canvas' ? canvas : { focus() { focus++; } }; return { type, attrs, children }; },
        useState(initial) { const index = cursor++; if (!(index in slots)) slots[index] = initial; return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }]; },
        useCallback(fn, deps) { const index = cursor++; if (!slots[index] || deps.some((v, i) => v !== slots[index].deps[i])) slots[index] = { deps, value: fn }; return slots[index].value; },
        useRef(initial) { const index = cursor++; if (!(index in slots)) slots[index] = { current: initial }; return slots[index]; },
        useEffect(effect, deps) { const index = cursor++; if (!slots[index] || deps.some((v, i) => v !== slots[index].deps[i])) jobs.push(() => { slots[index]?.cleanup?.(); slots[index] = { deps, cleanup: effect() }; }); },
    };
    let identity = config.deviceOnly ? null : 'a'.repeat(64), cachedOwner = identity;
    const listeners = new Map(), data = config.data || new Map();
    const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
    const book = config.book || { providerId: 'obp', id: 'obp-0104', title: 'Fixture', sourceUrl: 'https://example.test', license: { label: 'CC BY', url: 'https://example.test' } };
    const module = { exports: {} };
    vm.runInNewContext(source, { module, console, setTimeout: schedule, clearTimeout: cancel, performance: config.clock ? { now: () => clock } : performance, AbortController, Uint8Array, localStorage: storage, window: { document: pageDocument, Worker: ReaderWorker, addEventListener: (key, fn) => listeners.set(key, fn), removeEventListener: key => listeners.delete(key) }, loadPdfJs: async () => ({ GlobalWorkerOptions: {}, PDFWorker: class { constructor({ port }) { this.port = port; } destroy() { this.destroyed = true; } }, getDocument(value) { options = value; return task; } }), require(name) {
        if (name === 'react') return react;
        if (name === './ReadingCompanion') return 'ReadingCompanion'; // Child behavior has its own focused tests.
        if (name === './booksAvailability') return { preparePdf: config.preparePdf || (async () => 100) };
        if (name === '../../common/workspaceAccessRequest') return { peekWorkspaceAccess: () => cachedOwner ? { accountId: cachedOwner } : undefined,
            getWorkspaceAccess: async () => { const access = config.revalidate ? await config.revalidate() : { accountId: cachedOwner }; cachedOwner = access?.accountId; return access; } };
        if (name === './Books.less') return {};
        if (name.startsWith('./')) return require('../src/routes/Books/' + name.slice(2));
        return require(name);
    } });
    const render = () => { cursor = 0; tree = module.exports({ book, language: 'en', identity, deviceOnly: config.deviceOnly, onSessionExpired, onClose() {} }); while (jobs.length) jobs.shift()(); return tree; };
    const makePage = id => ({ getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }), render() { const pending = deferred(); const result = { ...pending, cancelled: false, cancel() { this.cancelled = true; } }; renders.push(result); return result; }, getTextContent: async () => ({ items: [{ str: 'Selectable page text', hasEOL: true }] }), cleanup() { cleanups.push(id); } });
    render();
    return { render, load, pdf, task, pageRequests, renders, cleanups, makePage, canvas, data, book, storage, workers,
        visibility(value) { pageDocument.visibilityState = value; for (const listener of Array.from(visibilityListeners)) listener(); },
        advance(ms) { const until = clock + ms; for (;;) { const next = [...timers.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0]; if (!next) break; clock = next[1].at; timers.delete(next[0]); next[1].fn(); } clock = until; },
        get visibilityListenerCount() { return visibilityListeners.size; },
        changeAccount(value) { cachedOwner = value; data.set('streamio-account', value); listeners.get('storage')?.({ key: 'streamio-account' }); },
        changeIdentity(value) { identity = value; cachedOwner = value; },
        changeCachedOwner(value) { cachedOwner = value; },
        click(label) { const button = nodes(tree).find(node => node.type === 'button' && node.children.includes(label)); assert.ok(button, label); button.attrs.onClick(); render(); },
        get options() { return options; }, get focus() { return focus; }, get destroyed() { return destroyed; }, get tree() { return tree; }, get sessionExpired() { return sessionExpired; },
        close() { for (const slot of slots) slot?.cleanup?.(); },
        next() { nodes(tree).find(node => node.type === 'button' && node.children.includes('Next page')).attrs.onClick(); render(); },
        jump(value) {
            nodes(tree).find(node => node.type === 'input' && node.attrs.type === 'number').attrs.onChange({ target: { value } }); render();
            let prevented = false;
            nodes(tree).find(node => node.type === 'form' && node.attrs['aria-label'] === 'Go to page').attrs.onSubmit({ preventDefault() { prevented = true; } }); render();
            assert.equal(prevented, true);
        },
    };
}
test('background rendering pauses the deadline, preserves its visible budget and removes listeners after completion', async t => {
    const h = harness({ clock: true }); t.after(h.close); await open(h);
    h.pageRequests[0].resolve(h.makePage('background')); await flush();
    h.advance(7000); h.visibility('hidden'); h.advance(60000); h.render();
    assert.equal(nodes(h.tree).some(node => node.attrs.role === 'alert'), false);
    assert.equal(h.destroyed, 0);
    h.visibility('visible'); h.advance(12000); h.renders[0].resolve(); await flush(); h.render();
    assert.equal(nodes(h.tree).find(node => node.type === 'canvas').attrs.style.visibility, 'visible');
    assert.equal(h.visibilityListenerCount, 0);
    h.visibility('hidden'); h.visibility('visible'); h.advance(100000); h.render();
    assert.equal(nodes(h.tree).some(node => node.attrs.role === 'alert'), false);
    const stalled = harness({ clock: true }); t.after(stalled.close); await open(stalled);
    stalled.advance(7000); stalled.visibility('hidden'); stalled.advance(60000);
    stalled.visibility('visible'); stalled.advance(12999); stalled.render();
    assert.equal(nodes(stalled.tree).some(node => node.attrs.role === 'alert'), false);
    stalled.advance(1); stalled.render();
    assert.equal(nodes(stalled.tree).some(node => node.attrs.role === 'alert'), true);
    assert.equal(stalled.destroyed, 1); assert.equal(stalled.visibilityListenerCount, 0);
    const closed = harness({ clock: true }); await open(closed);
    closed.visibility('hidden'); closed.close(); closed.visibility('visible'); closed.advance(100000);
    assert.equal(closed.visibilityListenerCount, 0); assert.equal(closed.destroyed, 1);
});
test('reader owns a fresh module worker and terminates it after closing', async () => {
    const h = harness(); await flush();
    try {
        assert.equal(h.workers.length, 1);
        assert.equal(h.options.worker.port, h.workers[0]);
        assert.equal(h.workers[0].url, require('../src/routes/Books/booksPdfRuntime').PDF_WORKER_URL);
        assert.equal(h.workers[0].options.type, 'module');
    } finally { h.close(); }
    await flush();
    assert.equal(h.workers[0].terminated, true);
});
test('reader lazy load uses same-origin worker options, focuses controls and destroys on close', async () => {
    const h = harness(); await flush();
    assert.equal(h.options.url, '/books/api/pdf/obp-0104'); assert.equal(h.options.isEvalSupported, false); assert.equal(h.options.enableXfa, false);
    assert.ok(h.focus > 0); h.close(); assert.equal(h.destroyed, 1);
    h.load.resolve(h.pdf); await flush(); assert.equal(h.destroyed, 1);
});
test('cancelled rendering settles before page cleanup, late pages are cleaned and stale canvas hidden', async () => {
    const h = harness(); await open(h);
    h.pageRequests[0].resolve(h.makePage('first')); await flush();
    h.next();
    assert.equal(h.renders[0].cancelled, true); assert.deepEqual(h.cleanups, []);
    assert.equal(nodes(h.tree).find(node => node.type === 'canvas').attrs.style.visibility, 'hidden');
    h.renders[0].reject(Object.assign(new Error('cancel'), { name: 'RenderingCancelledException' })); await flush();
    assert.deepEqual(h.cleanups, ['first']);
    h.close();
    h.pageRequests[1].resolve(h.makePage('late')); await flush();
    assert.deepEqual(h.cleanups, ['first', 'late']);
});
test('successful render exposes selectable page text and zoom expands the scrollable viewport', async () => {
    const h = harness(); await open(h);
    h.pageRequests[0].resolve(h.makePage('first')); await flush(); h.renders[0].resolve(); await flush(); h.render();
    assert.equal(nodes(h.tree).find(node => node.type === 'canvas').attrs.style.visibility, 'visible');
    assert.equal(nodes(h.tree).find(node => node.type === 'canvas').attrs.dir, 'ltr');
    assert.ok(nodes(h.tree).some(node => node.type === 'p' && node.children.includes('Selectable page text\n')));
    const select = nodes(h.tree).find(node => node.type === 'select'); select.attrs.onChange({ target: { value: '2' } }); h.render();
    assert.equal(nodes(h.tree).find(node => node.type === 'canvas').attrs.style.width, '200%');
    assert.ok(nodes(h.tree).some(node => node.attrs.role === 'region' && node.attrs.tabIndex === 0)); h.close();
});
test('oversized page counts and transfer progress fail closed', async () => {
    const h = harness(); await flush(); h.load.resolve({ ...h.pdf, numPages: 5001 }); await flush(); h.render();
    assert.ok(nodes(h.tree).some(node => node.attrs.role === 'alert')); assert.equal(h.destroyed, 1); h.close();
    const h2 = harness(); await flush(); h2.task.onProgress({ total: 128 * 1024 * 1024, loaded: 1 }); h2.render();
    assert.ok(nodes(h2.tree).some(node => node.attrs.role === 'alert')); assert.equal(h2.destroyed, 1); h2.close();
});

test('reader auth failure signals boundary and account-key replacement unmounts reader cleanup', async () => {
    const h = harness(); await flush();
    h.load.reject(Object.assign(new Error('Unexpected server response (401)'), { status: 401 })); await flush();
    assert.equal(h.sessionExpired, 1);
    h.close(); assert.equal(h.destroyed, 1);
});

const { STORAGE_KEY, curatedDocumentId, localDocumentId, createProgressStore } = require('../src/routes/Books/booksProgress');
async function until(predicate) { const deadline = Date.now() + 2000; while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 1)); assert.ok(predicate(), 'condition settled'); }
async function open(h) { await flush(); h.load.resolve(h.pdf); await until(() => { h.render(); return h.pageRequests.length; }); }
async function finishPage(h, index = h.pageRequests.length - 1, customPage) {
    h.pageRequests[index].resolve(customPage || h.makePage(`page-${index}`)); await flush();
    h.renders.at(-1).resolve(); await flush(); h.render();
}
function saved(h) { return JSON.parse(h.data.get(STORAGE_KEY) || '{"records":[]}').records; }
async function seed(h, page = 2, completed = false) {
    const id = await curatedDocumentId(h.book, h.pdf);
    createProgressStore({ storage: h.storage, owner: 'a'.repeat(64), currentOwner: () => 'a'.repeat(64) }).save(id, page, h.pdf.numPages, completed);
}
test('a save waits for refreshed ownership and only the latest successful page is written', async t => {
    const refresh = deferred(); let checks = 0;
    const h = harness({ revalidate: () => { checks++; return refresh.promise; } }); t.after(h.close);
    await open(h); await finishPage(h); h.next(); h.changeCachedOwner(undefined);
    await finishPage(h); assert.equal(saved(h)[0].page, 1); assert.equal(checks, 1);
    assert.ok(!nodes(h.tree).some(node => node.children.includes('Reading progress could not be saved on this device. You can keep reading.')));
    h.next(); await finishPage(h); refresh.resolve({ accountId: 'a'.repeat(64) }); await flush(); h.render();
    assert.equal(saved(h)[0].page, 3);
    assert.ok(nodes(h.tree).some(node => node.children.includes('Page saved on this device.')));
});
test('pending ownership checks cannot resurrect cleared progress or save for a changed or closed account', async t => {
    for (const action of ['clear', 'clear-reset', 'reset', 'close', 'account']) {
        const refresh = deferred(), h = harness({ revalidate: () => refresh.promise }); t.after(h.close);
        await open(h); await finishPage(h); h.next(); h.changeCachedOwner(undefined); await finishPage(h);
        if (action.startsWith('clear')) { h.changeCachedOwner('a'.repeat(64)); h.click('Clear saved progress'); }
        if (action === 'clear-reset' || action === 'reset') { h.changeCachedOwner('a'.repeat(64)); h.click('Start over'); }
        if (action === 'close') h.close();
        refresh.resolve({ accountId: (action === 'account' ? 'b' : 'a').repeat(64) }); await flush(); h.render();
        assert.equal(saved(h).length, action.startsWith('clear') ? 0 : 1);
        if (!action.startsWith('clear')) assert.equal(saved(h)[0].page, 1);
        if (action === 'account') assert.equal(h.sessionExpired, 1);
    }
});
test('a pending finished action survives zoom while refreshed ownership is checked', async t => {
    for (const restored of [false, true]) {
        const refresh = deferred(), h = harness({ revalidate: () => refresh.promise }); t.after(h.close);
        if (restored) await seed(h, 2);
        await open(h); await finishPage(h); h.changeCachedOwner(undefined); h.click('Mark finished');
        nodes(h.tree).find(node => node.type === 'select').attrs.onChange({ target: { value: '2' } }); h.render();
        await finishPage(h); refresh.resolve({ accountId: 'a'.repeat(64) }); await flush(); h.render();
        assert.equal(saved(h)[0].completed, true);
        assert.ok(nodes(h.tree).some(node => node.children.includes('Marked as finished on this device.')));
    }
});
test('a verified pending checkpoint remains the last successful page when the next page never renders', async t => {
    const refresh = deferred(), h = harness({ revalidate: () => refresh.promise }); t.after(h.close);
    await open(h); await finishPage(h); h.next(); h.changeCachedOwner(undefined); await finishPage(h);
    h.next(); refresh.resolve({ accountId: 'a'.repeat(64) }); await flush(); h.render();
    assert.equal(saved(h)[0].page, 2);
    assert.equal(nodes(h.tree).find(node => node.type === 'canvas').attrs.style.visibility, 'hidden');
    assert.ok(!nodes(h.tree).some(node => node.children.includes('Page saved on this device.')));
});
test('ownership refreshed during zoom shows the verified Saved status', async t => {
    const refresh = deferred(), h = harness({ revalidate: () => refresh.promise }); t.after(h.close);
    await open(h); await finishPage(h); h.next(); h.changeCachedOwner(undefined); await finishPage(h);
    nodes(h.tree).find(node => node.type === 'select').attrs.onChange({ target: { value: '2' } }); h.render();
    refresh.resolve({ accountId: 'a'.repeat(64) }); await flush(); h.render(); await finishPage(h);
    assert.equal(saved(h)[0].page, 2);
    assert.ok(nodes(h.tree).some(node => node.children.includes('Page saved on this device.')));
    assert.ok(!nodes(h.tree).some(node => node.children.includes('Reading progress could not be saved on this device. You can keep reading.')));
});
test('initial ownership refresh restores an existing bookmark before requesting its first page', async t => {
    const refresh = deferred(); let checks = 0;
    const h = harness({ revalidate: () => { checks++; return refresh.promise; } }); t.after(h.close);
    await seed(h, 2); h.changeCachedOwner(undefined); await flush(); h.load.resolve(h.pdf);
    await until(() => { h.render(); return checks === 1; });
    assert.equal(h.pageRequests.length, 0); assert.equal(saved(h)[0].page, 2);
    refresh.resolve({ accountId: 'a'.repeat(64) }); await until(() => { h.render(); return h.pageRequests.length; });
    assert.equal(h.pageRequests[0].number, 2); await finishPage(h); assert.equal(saved(h)[0].page, 2);
});
test('close or changed ownership during initial refresh prevents page and bookmark access', async t => {
    for (const action of ['close', 'account']) {
        const refresh = deferred(); let checks = 0;
        const h = harness({ revalidate: () => { checks++; return refresh.promise; } }); t.after(h.close);
        await seed(h, 2); h.changeCachedOwner(undefined); await flush(); h.load.resolve(h.pdf);
        await until(() => { h.render(); return checks === 1; });
        if (action === 'close') h.close();
        refresh.resolve({ accountId: (action === 'account' ? 'b' : 'a').repeat(64) }); await flush(); h.render();
        assert.equal(h.pageRequests.length, 0); assert.equal(saved(h)[0].page, 2);
        if (action === 'account') assert.equal(h.sessionExpired, 1);
    }
});
test('a failed initial progress verification never overwrites an unread bookmark after access returns', async t => {
    const refresh = deferred(); let checks = 0;
    const h = harness({ revalidate: () => { checks++; return refresh.promise; } }); t.after(h.close);
    await seed(h, 2); h.changeCachedOwner(undefined); await flush(); h.load.resolve(h.pdf);
    await until(() => { h.render(); return checks === 1; }); refresh.resolve(null);
    await until(() => { h.render(); return h.pageRequests.length; }); h.changeCachedOwner('a'.repeat(64));
    await finishPage(h); assert.equal(saved(h)[0].page, 2);
    assert.ok(nodes(h.tree).some(node => node.children.includes('Reading progress could not be saved on this device. You can keep reading.')));
});
test('a saved Finished status from the preceding page does not disable the current page action', async t => {
    const first = deferred(), second = deferred(); let checks = 0;
    const h = harness({ revalidate: () => checks++ === 0 ? first.promise : second.promise }); t.after(h.close);
    await open(h); await finishPage(h); h.changeCachedOwner(undefined); h.click('Mark finished'); h.next();
    first.resolve({ accountId: 'a'.repeat(64) }); await flush(); h.render();
    h.changeCachedOwner(undefined); await finishPage(h);
    const button = nodes(h.tree).find(node => node.type === 'button' && node.children.includes('Mark finished'));
    assert.equal(button.attrs.disabled, false);
    h.click('Mark finished'); second.resolve({ accountId: 'a'.repeat(64) }); await flush(); h.render();
    assert.equal(saved(h)[0].page, 2); assert.equal(saved(h)[0].completed, true);
});
test('actual reader restores before first render, and only successful pages are saved', async () => {
    const h = harness(); await seed(h, 2); await open(h);
    assert.equal(h.pageRequests[0].number, 2);
    await finishPage(h); assert.equal(saved(h)[0].page, 2);
    assert.ok(nodes(h.tree).some(node => node.children.includes('Resumed from page 2 on this device.')));
    h.next(); assert.equal(saved(h)[0].page, 2);
    h.pageRequests[1].reject(new Error('page failure')); await flush(); h.render();
    assert.equal(saved(h)[0].page, 2); h.close();
});
test('rapid navigation and close reject old page/text results without an unload write', async () => {
    const h = harness(); await open(h); await finishPage(h); assert.equal(saved(h)[0].page, 1);
    h.next(); const text = deferred(), pendingPage = h.makePage('pending-text'); pendingPage.getTextContent = () => text.promise;
    h.pageRequests[1].resolve(pendingPage); await flush(); h.renders[1].resolve(); await flush();
    h.render(); assert.equal(saved(h)[0].page, 2);
    assert.equal(nodes(h.tree).find(node => node.type === 'canvas').attrs.style.visibility, 'visible');
    h.next(); text.resolve({ items: [{ str: 'stale' }] }); await flush(); h.render();
    assert.equal(saved(h)[0].page, 2);
    assert.ok(!nodes(h.tree).some(node => node.children.includes('stale ')));
    h.click('Back to books'); // invalidates immediately, even before React unmount cleanup
    h.pageRequests[2].resolve(h.makePage('late-close')); await flush();
    assert.equal(saved(h)[0].page, 2); assert.ok(h.cleanups.includes('late-close')); h.close();
});
test('a failed text layer leaves the rendered page readable and resumes from it', async t => {
    const h = harness(); t.after(h.close);
    await open(h); await finishPage(h); h.next();
    const text = deferred(), page = h.makePage('unreadable-text-layer');
    page.getTextContent = () => text.promise;
    await finishPage(h, 1, page);
    assert.equal(saved(h)[0].page, 2);
    assert.equal(nodes(h.tree).find(node => node.type === 'canvas').attrs.style.visibility, 'visible');
    text.reject(new Error('malformed text content')); await flush(); h.render();
    assert.equal(nodes(h.tree).find(node => node.type === 'canvas').attrs.style.visibility, 'visible');
    assert.ok(!nodes(h.tree).some(node => node.attrs.role === 'alert' || (node.type === 'details' && nodes(node).some(child => child.type === 'summary' && child.children.includes('Page text')))));
    const reopened = harness({ data: h.data }); t.after(reopened.close);
    await open(reopened); assert.equal(reopened.pageRequests[0].number, 2);
});
test('finished survives reopening and zoom, while backward reading starts a new in-progress page', async () => {
    const h = harness(); await seed(h, 3, true); await open(h); await finishPage(h);
    assert.equal(saved(h)[0].completed, true);
    nodes(h.tree).find(node => node.type === 'select').attrs.onChange({ target: { value: '2' } }); h.render(); await finishPage(h);
    assert.equal(saved(h)[0].completed, true);
    h.click('Previous page'); await finishPage(h);
    assert.equal(saved(h)[0].page, 2); assert.equal(saved(h)[0].completed, false);
    h.click('Mark finished'); assert.equal(saved(h)[0].completed, true); h.close();
    const reopened = harness({ data: h.data }); await open(reopened); assert.equal(reopened.pageRequests[0].number, 2); reopened.close();
});
test('clear during a pending render stays cleared through later rendering and zoom', async () => {
    const h = harness(); await open(h); await finishPage(h); h.next(); h.click('Clear saved progress');
    assert.equal(saved(h).length, 0); await finishPage(h); assert.equal(saved(h).length, 0);
    h.next(); await finishPage(h); assert.equal(saved(h).length, 0);
    assert.ok(nodes(h.tree).some(node => node.children.includes('Saved progress cleared. Saving is paused until you reopen this PDF or choose Start over.')));
    nodes(h.tree).find(node => node.type === 'select').attrs.onChange({ target: { value: '1.5' } }); h.render(); await finishPage(h); assert.equal(saved(h).length, 0);
    h.click('Start over'); assert.equal(h.pageRequests.at(-1).number, 1); await finishPage(h);
    assert.equal(saved(h)[0].page, 1); assert.equal(saved(h)[0].completed, false); h.close();
});
test('start over on the same first page invalidates an older render and saves only its new successful page', async () => {
    const h = harness(); await open(h);
    h.pageRequests[0].resolve(h.makePage('old-first')); await flush(); h.click('Start over');
    assert.equal(h.renders[0].cancelled, true); h.renders[0].resolve(); await flush(); assert.equal(saved(h).length, 0);
    await finishPage(h); assert.equal(saved(h)[0].page, 1); h.close();
});
test('account change clears labels/canvas and blocks pending page saves for both accounts', async () => {
    const h = harness(); await open(h); await finishPage(h); h.next();
    const before = h.data.get(STORAGE_KEY); h.changeAccount('b'.repeat(64)); h.render();
    assert.equal(h.sessionExpired, 1); assert.equal(h.canvas.width, 0);
    h.pageRequests[1].resolve(h.makePage('old-account')); await flush(); h.render();
    assert.equal(h.data.get(STORAGE_KEY), before);
    assert.ok(!nodes(h.tree).some(node => node.children.includes('Page saved on this device.'))); h.close();
    const other = harness({ data: h.data }); other.changeIdentity('b'.repeat(64)); await open(other); assert.equal(other.pageRequests[0].number, 1); other.close();
});
test('late local File bytes after close do not create a worker or progress, and reselected content resumes', async () => {
    const bytes = deferred();
    const h = harness({ book: { id: 'local', title: 'Private name.pdf', file: { size: 12, arrayBuffer: () => bytes.promise } } });
    await flush(); h.click('Back to books'); bytes.resolve(new TextEncoder().encode('%PDF fixture').buffer); await flush();
    assert.equal(h.options, undefined); assert.equal(saved(h).length, 0); h.close();
    const data = new TextEncoder().encode('%PDF fixture');
    const local = harness({ book: { id: 'local', title: 'Private name.pdf', file: { size: data.length, arrayBuffer: async () => data.slice().buffer } } });
    const id = await localDocumentId(data);
    createProgressStore({ storage: local.storage, owner: 'a'.repeat(64), currentOwner: () => 'a'.repeat(64) }).save(id, 2, 3, false);
    await open(local); assert.equal(local.pageRequests[0].number, 2); assert.ok(local.options.data instanceof Uint8Array);
    assert.doesNotMatch(local.data.get(STORAGE_KEY), /Private|%PDF/); local.close();
});
test('quota failures leave a readable document and an honest unavailable status', async () => {
    const h = harness(); h.storage.setItem = () => { throw Error('QuotaExceeded'); };
    await open(h); await finishPage(h);
    assert.equal(nodes(h.tree).find(node => node.type === 'canvas').attrs.style.visibility, 'visible');
    assert.equal(nodes(h.tree).find(node => node.type === 'canvas').attrs.dir, 'ltr');
    assert.ok(nodes(h.tree).some(node => node.children.includes('Reading progress could not be saved on this device. You can keep reading.'))); h.close();
});

test('authoritative owner change without a storage event invalidates pending text and saves', async () => {
    const h = harness(); await open(h); await finishPage(h); h.next();
    const content = deferred(), page = h.makePage('late-owner'); page.getTextContent = () => content.promise;
    h.pageRequests[1].resolve(page); await flush(); h.renders[1].resolve(); await flush();
    const before = h.data.get(STORAGE_KEY); h.changeCachedOwner('b'.repeat(64));
    content.resolve({ items: [{ str: 'private' }] }); await flush(); h.render();
    assert.equal(h.sessionExpired, 1); assert.equal(h.data.get(STORAGE_KEY), before); assert.equal(h.canvas.width, 0); h.close();
});


test('DOAB preparation completes before PDF.js and closing cancels a pending preparation', async () => {
    const pending = deferred(); let signal;
    const h = harness({ book: { providerId: 'doab', id: 'doab-fixture', title: 'Fixture', sourceUrl: 'https://example.test', license: { label: 'CC BY', url: 'https://example.test' } },
        preparePdf: async (_book, options) => { signal = options.signal; return pending.promise; } });
    await flush(); assert.equal(h.options, undefined); assert.equal(signal.aborted, false);
    h.close(); assert.equal(signal.aborted, true); pending.resolve(100); await flush(); assert.equal(h.options, undefined);
});
test('worker failure hides stale content and explicit retry creates a new worker without clearing progress', async t => {
    const h = harness(); t.after(h.close);
    await open(h); await finishPage(h);
    const before = h.data.get(STORAGE_KEY);
    h.workers[0].fail(); await flush(); h.render();
    assert.equal(h.workers[0].terminated, true);
    assert.equal(h.canvas.width, 0);
    assert.ok(nodes(h.tree).some(node => node.attrs.role === 'alert'));
    assert.equal(h.data.get(STORAGE_KEY), before);
    h.click('Try again'); await flush(); h.render();
    assert.equal(h.workers.length, 2);
    assert.notEqual(h.options.worker.port, h.workers[0]);
    assert.equal(h.sessionExpired, 0);
    assert.equal(h.data.get(STORAGE_KEY), before);
});
test('provider cooldown reports the wait, preserves saved progress, and disables retry', async t => {
    let preparations = 0;
    const h = harness({ preparePdf: async () => { preparations++; throw Object.assign(new Error('busy'), { status: 503, retryAfterSeconds: 120 }); } });
    t.after(h.close);
    await seed(h, 2);
    const previousProgress = h.data.get(STORAGE_KEY);
    await flush(); h.render();
    assert.equal(h.options, undefined); assert.equal(h.sessionExpired, 0);
    assert.equal(preparations, 1); assert.equal(h.data.get(STORAGE_KEY), previousProgress);
    assert.ok(nodes(h.tree).some(node => node.type === 'p' && String(node.children).includes('Try again in 2 minutes.')));
    assert.equal(nodes(h.tree).find(node => node.type === 'button' && node.children.includes('Try again')).attrs.disabled, true);
});

test('device-only PDF renders without reading or writing account progress', async t => {
    const data = new TextEncoder().encode('%PDF device fixture');
    const h = harness({ deviceOnly: true, book: { id: 'local', title: 'Own file.pdf', file: { size: data.length, arrayBuffer: async () => data.slice().buffer } } });
    t.after(h.close);
    let storageReads = 0, storageWrites = 0;
    h.storage.getItem = () => { storageReads++; throw Error('Account storage must not be accessed'); };
    h.storage.setItem = () => { storageWrites++; throw Error('Account storage must not be written'); };
    await open(h); await finishPage(h);
    assert.equal(h.pageRequests[0].number, 1);
    assert.ok(h.options.data instanceof Uint8Array);
    assert.equal(h.options.url, undefined);
    assert.equal(nodes(h.tree).find(node => node.type === 'canvas').attrs.style.visibility, 'visible');
    assert.equal(nodes(h.tree).some(node => node.type === 'button' && node.children.includes('Mark finished')), false);
    assert.ok(nodes(h.tree).some(node => node.type === 'p' && node.children.includes('Device file only. Reading progress is not saved without a verified account.')));
    h.next(); await finishPage(h);
    assert.equal(h.pageRequests.at(-1).number, 2);
    assert.equal(h.data.size, 0);
    assert.equal(storageReads, 0); assert.equal(storageWrites, 0);
});

test('device-only mode rejects a remote book before preparation or worker creation', async t => {
    let preparations = 0;
    const h = harness({ deviceOnly: true, preparePdf: async () => { preparations++; } });
    t.after(h.close); await flush(); h.render();
    assert.equal(preparations, 0);
    assert.equal(h.workers.length, 0);
    assert.ok(nodes(h.tree).some(node => node.attrs.role === 'alert'));
    assert.equal(h.sessionExpired, 0);
});

test('device-only account change clears pending content instead of attaching it to the new account', async t => {
    const data = new TextEncoder().encode('%PDF device fixture');
    const h = harness({ deviceOnly: true, book: { id: 'local', title: 'Own file.pdf', file: { size: data.length, arrayBuffer: async () => data.slice().buffer } } });
    t.after(h.close); await open(h); await finishPage(h); h.next();
    h.changeAccount('b'.repeat(64)); h.render();
    assert.equal(h.sessionExpired, 1);
    assert.equal(h.canvas.width, 0);
    h.pageRequests[1].resolve(h.makePage('late-device')); await flush(); h.render();
    assert.equal(h.data.has(STORAGE_KEY), false);
    assert.equal(nodes(h.tree).find(node => node.type === 'canvas').attrs.style.visibility, 'hidden');
});

test('PDF reading keeps primary navigation before the page and secondary actions in a closed disclosure', async () => {
    const h = harness();
    try {
        await open(h);
        const disclosure = nodes(h.tree).find(node => node.type === 'details' && nodes(node).some(child => child.type === 'summary' && child.children.includes('Details & reading progress')));
        assert.ok(disclosure); assert.equal(disclosure.attrs.open, undefined);
        const secondary = nodes(disclosure);
        for (const label of ['Start over', 'Mark finished', 'Clear saved progress', 'Download PDF']) assert.ok(secondary.some(node => node.type === 'button' && node.children.includes(label)), label);
        const all = nodes(h.tree), canvas = all.findIndex(node => node.type === 'canvas');
        assert.ok(canvas < all.indexOf(disclosure));
        for (const label of ['Previous page', 'Next page']) {
            const control = all.find(node => node.type === 'button' && node.children.includes(label));
            assert.ok(control); assert.ok(all.indexOf(control) < canvas); assert.ok(!secondary.includes(control));
        }
        assert.ok(all.some(node => node.attrs.role === 'status' && !secondary.includes(node)));
    } finally { h.close(); }
});

test('page jump is a labelled numeric form, jumps to the final page and saves only after rendering', async t => {
    const h = harness({ pages: 465 }); t.after(h.close);
    await open(h); await finishPage(h);
    const form = nodes(h.tree).find(node => node.type === 'form' && node.attrs['aria-label'] === 'Go to page');
    const input = nodes(form).find(node => node.type === 'input');
    assert.equal(input.attrs.type, 'number'); assert.equal(input.attrs.inputMode, 'numeric');
    assert.equal(input.attrs.min, 1); assert.equal(input.attrs.max, 465); assert.equal(input.attrs.step, 1); assert.equal(input.attrs.required, true);
    assert.ok(nodes(form).some(node => node.type === 'label' && nodes(node).includes(input)));
    assert.equal(nodes(form).find(node => node.type === 'button').attrs.type, 'submit');
    h.jump('465'); assert.equal(h.pageRequests.at(-1).number, 465); assert.equal(saved(h)[0].page, 1);
    await finishPage(h); assert.equal(saved(h)[0].page, 465); assert.equal(saved(h)[0].pageCount, 465);
    assert.equal(nodes(h.tree).find(node => node.type === 'input').attrs.value, '465');
    h.click('Mark finished');
    const requests = h.pageRequests.length; h.jump('465'); assert.equal(h.pageRequests.length, requests); assert.equal(saved(h)[0].completed, true);
    const reopened = harness({ pages: 465, data: h.data }); t.after(reopened.close);
    await open(reopened); assert.equal(reopened.pageRequests[0].number, 465);
});

test('invalid page jump preserves the rendered page and bookmark and exposes linked validation', async t => {
    const h = harness({ pages: 465 }); t.after(h.close);
    await open(h); await finishPage(h); const before = h.data.get(STORAGE_KEY);
    for (const value of ['', '0', '-1', '466', '1.5', '1e2', 'letters']) {
        h.jump(value);
        assert.equal(h.pageRequests.length, 1); assert.equal(h.data.get(STORAGE_KEY), before);
        assert.equal(nodes(h.tree).find(node => node.type === 'canvas').attrs.style.visibility, 'visible');
        const input = nodes(h.tree).find(node => node.type === 'input');
        const alert = nodes(h.tree).find(node => node.attrs.role === 'alert');
        assert.equal(input.attrs['aria-invalid'], true); assert.equal(input.attrs['aria-describedby'], alert.attrs.id);
        assert.ok(alert.children.includes('Enter a whole page number from 1 to 465.'));
    }
    const input = nodes(h.tree).find(node => node.type === 'input'); let prevented = false;
    input.attrs.onInvalid({ preventDefault() { prevented = true; } }); h.render();
    assert.equal(prevented, true);
    h.jump('002'); assert.equal(h.pageRequests.at(-1).number, 2); await finishPage(h);
    assert.equal(nodes(h.tree).find(node => node.type === 'input').attrs.value, '2');
    assert.equal(nodes(h.tree).find(node => node.type === 'input').attrs['aria-invalid'], false);
});

test('rapid absolute jumps cancel older pages and failed destinations never overwrite saved progress', async t => {
    const h = harness({ pages: 465 }); t.after(h.close);
    await open(h); await finishPage(h);
    h.jump('240'); h.jump('465');
    assert.deepEqual(h.pageRequests.map(request => request.number), [1, 240, 465]);
    h.pageRequests[1].resolve(h.makePage('discarded-jump')); await flush();
    assert.ok(h.cleanups.includes('discarded-jump')); assert.equal(saved(h)[0].page, 1);
    await finishPage(h, 2); assert.equal(saved(h)[0].page, 465);
    h.jump('200'); h.pageRequests[3].reject(new Error('page unavailable')); await flush(); h.render();
    assert.equal(saved(h)[0].page, 465); assert.ok(nodes(h.tree).some(node => node.attrs.role === 'alert'));
});

test('jump after clearing progress stays unsaved and stale forms cannot navigate after account change', async t => {
    const h = harness({ pages: 465 }); t.after(h.close);
    await open(h); await finishPage(h); h.click('Clear saved progress'); h.jump('200'); await finishPage(h);
    assert.equal(saved(h).length, 0);
    const form = nodes(h.tree).find(node => node.type === 'form');
    const requests = h.pageRequests.length; h.changeAccount('b'.repeat(64)); h.render();
    form.attrs.onSubmit({ preventDefault() {} }); h.render();
    assert.equal(h.pageRequests.length, requests); assert.equal(saved(h).length, 0);
    assert.equal(nodes(h.tree).some(node => node.type === 'form'), false);
});

test('device-only page jumps do not create account progress', async t => {
    const data = new TextEncoder().encode('%PDF device fixture');
    const h = harness({ pages: 465, deviceOnly: true, book: { id: 'local', title: 'Own file.pdf', file: { size: data.length, arrayBuffer: async () => data.slice().buffer } } });
    t.after(h.close); await open(h); await finishPage(h);
    h.jump('465'); await finishPage(h);
    assert.equal(h.pageRequests.at(-1).number, 465); assert.equal(h.data.size, 0);
});

test('remote reviewed PDF uses its exact larger transfer bound while generic and device readers retain 64 MiB', async () => {
    const large = { providerId: 'doab', id: 'doab-20.500.12854-151853', title: 'Reviewed fixture', sourceUrl: 'https://example.test',
        bytes: 93140974, pdfSource: { name: 'Open Book Publishers · Zenodo', url: 'https://zenodo.org/records/19850808' },
        license: { label: 'CC BY-SA', url: 'https://example.test' } };
    const h = harness({ book: large });
    try {
        await flush(); h.task.onProgress({ total: large.bytes, loaded: 67108865 }); h.render();
        assert.equal(h.destroyed, 0);
        h.task.onProgress({ total: large.bytes, loaded: large.bytes + 1 }); h.render();
        assert.equal(h.destroyed, 1);
    } finally { h.close(); }
    const generic = harness({ book: { ...large, pdfSource: undefined } });
    try { await flush(); generic.task.onProgress({ total: large.bytes, loaded: 1 }); assert.equal(generic.destroyed, 1); }
    finally { generic.close(); }
    let reads = 0;
    const local = harness({ book: { ...large, file: { size: large.bytes, arrayBuffer() { reads++; throw Error('must not read'); } } } });
    try { await flush(); local.render(); assert.equal(reads, 0); assert.equal(local.workers.length, 0);
        assert.ok(nodes(local.tree).some(node => node.attrs.role === 'alert')); }
    finally { local.close(); }
});
