const test = require('node:test');
const assert = require('node:assert/strict');
const { loadActualModule, nodes } = require('./helpers/actualModuleHarness.cjs');

const flush = () => new Promise(resolve => setImmediate(resolve));
const book = { key: 'the-last-wish', kind: 'books', id: 'book', name: 'Book.pdf', size: 100 };
const manga = { key: 'one-piece', kind: 'manga', id: 'manga', name: 'Volume.pdf', size: 100 };

// Exercise the actual event handlers and effect cleanup. Chrome covers native focus.
async function mount() {
    const slots = [], effects = [], requests = [], saves = [];
    const window = Object.assign(new EventTarget(), { location: { hash: '' } });
    let index = 0, props = { identity: 'reader-a', editionKey: book.key };
    const state = { entries: [book, manga], stored: null, offline: false };
    const React = {
        createElement: (type, attrs, ...children) => ({ type, attrs: attrs || {}, children }),
        useId: () => 'provenance',
        useState(initial) {
            const at = index++;
            if (!(at in slots)) slots[at] = initial;
            return [slots[at], value => { slots[at] = value; }];
        },
        useRef(initial) { const at = index++; return slots[at] ??= { current: initial }; },
        useCallback(fn) { const at = index++; return slots[at] ??= fn; },
        useLayoutEffect(effect, deps) {
            const at = index++, previous = slots[at];
            if (!previous || deps.some((v, i) => v !== previous.deps[i])) {
                effects.push(() => { previous?.cleanup(); slots[at] = { deps, cleanup: effect() }; });
            }
        },
    };
    const component = loadActualModule('routes/ReadingTorrents/CatalogEditionDownload.js', {
        react: React,
        './verifiedEditions': {
            listAvailableEditions: async () => {
                if (state.offline) throw new Error('Temporary lookup failure');
                return state.entries;
            },
            getVerifiedEdition: (key, entries) => entries.find(file => file.key === key),
            downloadVerifiedEdition: (key, identity, signal, progress) => {
                const request = { ...Promise.withResolvers(), key, identity, signal, progress };
                requests.push(request);
                return request.promise;
            },
        },
        './shelf': { get: async () => state.stored, checkAccount: async () => {},
            save: async (identity, file) => { saves.push([identity, file.id]); } },
        '../Books/booksRecent': { recentHref: file => '#/read/' + file.id },
    }, { AbortController, window });
    function render(next = props) {
        index = 0; props = next;
        const tree = component(props);
        for (const effect of effects.splice(0)) effect();
        return nodes(tree);
    }
    function button(label) {
        const control = render().find(n => n.type === 'button' && n.children.includes(label));
        assert.ok(control, 'Expected button ' + label);
        return control.attrs.onClick;
    }
    function text(role) {
        return render().filter(n => n.attrs.role === role).map(n => n.children.join('')).join(' ');
    }
    async function refresh() { window.dispatchEvent(new Event('focus')); await flush(); }
    render(); await flush();
    return { render, button, text, refresh, window, state, requests, saves };
}

test('cancel and restart ignores late progress, save and cleanup from the cancelled download', async () => {
    const h = await mount();
    const old = h.button('Download & read')();
    h.button('Cancel')();
    assert.ok(h.requests[0].signal.aborted);
    const next = h.button('Download & read')();
    h.requests[1].progress(25);
    h.requests[0].progress(90);
    assert.match(h.text('status'), /25%/);
    h.requests[0].resolve({ file: book, blob: new Blob(['old']) }); await old;
    assert.match(h.text('status'), /25%/);
    assert.ok(h.button('Cancel'));
    assert.deepEqual(h.saves, []);
    assert.equal(h.window.location.hash, '');
    h.requests[1].resolve({ file: book, blob: new Blob(['new']) }); await next;
    assert.deepEqual(h.saves, [['reader-a', book.id]]);
    assert.equal(h.window.location.hash, '#/read/book');
});

test('Cancel stays available across lookup outages and shelf updates; removing the edition aborts and explains why', async () => {
    const h = await mount(), pending = h.button('Download & read')();
    const request = h.requests[0];
    h.state.offline = true; await h.refresh();
    assert.ok(h.button('Cancel'));
    h.state.offline = false; h.state.stored = book; await h.refresh();
    assert.ok(h.button('Cancel'));
    assert.equal(h.render().some(n => n.type === 'a'), false);
    h.state.entries = []; await h.refresh();
    assert.equal(request.signal.aborted, true);
    assert.match(h.text('status'), /disconnect|no longer connected/i);
    request.reject(new Error('stale failure')); await pending;
    assert.equal(h.text('alert'), '');
    assert.deepEqual(h.saves, []);
    assert.equal(h.window.location.hash, '');
});

test('a late failure from the previous account cannot replace the current edition transfer', async () => {
    const h = await mount(), old = h.button('Download & read')();
    h.render({ identity: 'reader-b', editionKey: manga.key }); await flush();
    assert.ok(h.requests[0].signal.aborted);
    const next = h.button('Download & read volume 1')();
    h.requests[1].progress(13);
    h.requests[0].reject(new Error('old account failure')); await old;
    assert.equal(h.text('alert'), '');
    assert.match(h.text('status'), /13%/);
    h.requests[1].resolve({ file: manga, blob: new Blob(['new']) }); await next;
    assert.deepEqual(h.saves, [['reader-b', manga.id]]);
    assert.equal(h.window.location.hash, '#/read/manga');
});
