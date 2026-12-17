const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const bencode = require('bencode');
const { torrentRequest, listFiles, receive } = require('../src/routes/ReadingTorrents/transfer');
const payload = Buffer.from('%PDF-1.4\nfixture');
const info = { name: 'كتاب.pdf', length: payload.length, 'piece length': 16384, pieces: createHash('sha1').update(payload).digest() };
const hash = createHash('sha1').update(bencode.encode(info)).digest('hex');
const file = meta => new Blob([bencode.encode(meta)]);
test('metainfo and magnets select the same verified swarm; private source URLs stay local', async () => {
    const req = await torrentRequest(file({ info, 'url-list': ['https://unused.invalid/file'] }));
    assert.equal(req.hash, hash); assert.equal(req.path, '/server/create');
    assert.deepEqual(Object.keys(bencode.decode(Buffer.from(req.body.blob, 'hex'))), ['info']);
    assert.equal((await torrentRequest('magnet:?xt=urn:btih:' + hash)).hash, hash);
    await assert.rejects(torrentRequest(file({ info: { ...info, name: '../book' } })));
    await assert.rejects(torrentRequest(new Blob(['d4:info'])));
    await assert.rejects(torrentRequest(file({ info: { ...info, private: 1 } })));
});
test('uploaded directory seed downloads a selected file across piece boundaries and retries a corrupt mirror', async t => {
    const before = Buffer.from('before'), after = Buffer.from('end');
    const all = Buffer.concat([before, payload, after]);
    const pieces = [];
    for (let pos = 0; pos < all.length; pos += 8) pieces.push(createHash('sha1').update(all.subarray(pos, pos + 8)).digest());
    const rows = [['other', before], ['space #é.pdf', payload], ['last', after]];
    const meta = { info: { name: 'Shelf %', files: rows.map(([path, data]) => ({ path: ['nested', path], length: data.length })),
        'piece length': 8, pieces: Buffer.concat(pieces) }, 'url-list': ['http://unused.org/', 'https://a:b@unused.org/', 'https://bad.org/base/', 'https://good.org/base/?access=test'] };
    const signal = new AbortController().signal, sources = [], requests = [];
    t.mock.method(global, 'fetch', async (url, options) => {
        assert.equal(url, '/reading-webseed/range'); assert.equal(options.headers['X-Streamio-Account'], 'reader');
        const { url: href, start, length, total } = JSON.parse(options.body), at = new URL(href);
        assert.match(at.pathname, /^\/base\/Shelf%20%25\/nested\//);
        if (at.host === 'good.org') assert.equal(at.search, '?access=test');
        const data = rows.find(([path]) => href.includes('/' + encodeURIComponent(path)))[1];
        assert.equal(data.length, total);
        requests.push(at.host);
        return new Response(at.host === 'bad.org' ? Buffer.alloc(length) : data.subarray(start, start + length), { headers: { 'Content-Length': length } });
    });
    const [selected] = await listFiles(file(meta), signal);
    assert.equal(selected.index, 1); assert.equal(JSON.stringify(selected).includes('access=test'), false);
    const progress = [], saved = await receive(selected, signal, n => progress.push(n), 'reader', via => sources.push(via));
    assert.deepEqual(Buffer.from(await saved.arrayBuffer()), payload); assert.deepEqual(sources, ['webseed']);
    assert.deepEqual(requests, ['bad.org', 'bad.org', 'bad.org', 'good.org', 'good.org', 'good.org']);
    assert.equal(progress.at(-1), payload.length);
});
test('single-file seeds support exact URLs and directories, and respect account changes and private fallback', async t => {
    const signal = new AbortController().signal, sources = [], requests = [];
    const exact = 'https://files.org/blob?name=test';
    let status = 200;
    t.mock.method(global, 'fetch', async (url, options) => {
        requests.push(url);
        if (url === '/server/create') return Response.json({ infoHash: hash, files: [{ name: info.name, length: payload.length }] });
        if (url === '/server/' + hash + '/0') return new Response(payload);
        const { url: href } = JSON.parse(options.body);
        assert.ok([exact, 'https://files.org/dir/' + encodeURIComponent(info.name)].includes(href));
        return new Response(status === 200 ? payload : null, { status, headers: { 'Content-Length': payload.length } });
    });
    for (const seed of [exact, 'https://files.org/dir/']) {
        const [item] = await listFiles(file({ info, 'url-list': seed }), signal);
        assert.deepEqual(Buffer.from(await (await receive(item, signal, () => {}, 'reader')).arrayBuffer()), payload);
    }
    const [item] = await listFiles(file({ info, 'url-list': exact }), signal);
    status = 409;
    await assert.rejects(receive(item, signal, () => {}, 'reader'), { name: 'SecurityError' });
    status = 502;
    const [privateItem] = await listFiles(file({ info: { ...info, private: 1 }, 'url-list': exact }), signal);
    await assert.rejects(receive(privateItem, signal, () => {}, 'reader'), /could not supply/);
    await assert.rejects(receive(item, AbortSignal.abort(), () => {}, 'reader'), { name: 'AbortError' });
    assert.ok(requests.every(url => url === '/reading-webseed/range'));
    const blob = await receive(item, signal, () => {}, 'reader', via => sources.push(via));
    assert.deepEqual(sources, ['webseed', 'peers']); assert.deepEqual(Buffer.from(await blob.arrayBuffer()), payload);
    assert.deepEqual(requests.slice(-2), ['/server/create', '/server/' + hash + '/0']);
});
test('saves only the selected, complete, recognized file; abort interrupts transfer', async t => {
    const item = { hash, index: 2, name: 'Book.PDF', size: payload.length };
    const mock = t.mock.method(global, 'fetch', async (url, opts) => {
        assert.equal(url, '/server/' + hash + '/2'); opts.signal.throwIfAborted(); return new Response(payload);
    });
    const ctrl = new AbortController();
    assert.deepEqual(Buffer.from(await (await receive(item, ctrl.signal, () => {})).arrayBuffer()), payload);
    mock.mock.mockImplementation(async () => new Response(payload.subarray(1)));
    await assert.rejects(receive(item, ctrl.signal, () => {}), /incomplete/);
    mock.mock.mockImplementation(async () => new Response(Buffer.alloc(payload.length)));
    await assert.rejects(receive(item, ctrl.signal, () => {}), /format/);
    ctrl.abort(); mock.mock.mockImplementation(async (url, opts) => opts.signal.throwIfAborted());
    await assert.rejects(receive(item, ctrl.signal, () => {}), { name: 'AbortError' });
});

test('reading downloads preserve route and reader ownership through saving and automatic opening', async () => {
    const { loadActualModule, nodes } = require('./helpers/actualModuleHarness.cjs');
    const identity = 'a'.repeat(64), item = { id: hash + ':0', hash, index: 0, name: 'Volume.cbz', size: 10, kind: 'manga' };
    for (const outcome of ['saved', 'book', 'epub', 'quota', 'cancelled', 'account-changed', 'unreadable', 'large-pdf', 'auto-opening', 'auto-open-failed']) {
        const autoOpen = outcome.startsWith('auto-open');
        const slots = [], effects = [], stored = autoOpen
            ? [item, { ...item, id: hash + ':1', index: 1, name: 'Another volume.cbz' },
                { ...item, id: hash + ':2', index: 2, name: 'Another book.pdf', kind: 'books' },
                { ...item, id: hash + ':3', index: 3, name: 'Another book.epub', kind: 'books' }] : [];
        let cursor = 0, phase = 'before-save';
        const saved = Promise.withResolvers();
        const window = { location: { hash: '#/manga?downloads=Jujutsu+Kaisen', origin: 'https://streamio.example' }, setTimeout, clearTimeout };
        const react = {
            createElement: (type, attrs, ...children) => ({ type, attrs: attrs || {}, children }), lazy: () => 'PdfReader',
            useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], value => { slots[i] = value; }]; },
            useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
            useCallback: fn => fn,
            useEffect(fn, deps) { const i = cursor++; if (!slots[i] || deps.some((v, n) => v !== slots[i].deps[n])) effects.push(() => { slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; }); },
        };
        const shelf = {
            checkAccount: async (_, signal) => { signal.throwIfAborted(); if (phase === 'after-save' && outcome === 'account-changed') throw Error('Account changed'); },
            list: async () => stored,
            load: async () => { if (autoOpen) await saved.promise; return new Blob(['volume']); },
            save: async (_, file, blob, signal) => { await saved.promise; signal.throwIfAborted(); stored.push(file); phase = 'after-save'; },
        };
        const Entry = loadActualModule('routes/ReadingTorrents/ReadingTorrents.js', {
            react, './shelf': shelf, './ArchiveReader': 'ArchiveReader', './ShelfCover': 'ShelfCover', './PublicReading': 'PublicReading', './TorrentSources': 'TorrentSources', './CatalogEditionDownload': 'CatalogEditionDownload',
            './transfer': { MAX_FILE: 256 * 1024 * 1024, listFiles: async () => [{ ...item,
                name: outcome === 'unreadable' ? 'Volume.cbr' : outcome === 'epub' ? 'Book.epub' : ['book', 'large-pdf'].includes(outcome) ? 'Book.pdf' : item.name,
                size: outcome === 'large-pdf' ? 65 * 1024 * 1024 : item.size }], receive: async () => new Blob(['volume']) },
        }, { window, AbortController, File, clearTimeout, fetch: async () => Response.json({ streamingServerUrl: window.location.origin + '/server/' }) });
        const room = nodes(Entry({ identity, initiallyOpen: true, savedFile: autoOpen ? item.id : undefined })).find(n => n.type?.name === 'DownloadRoom');
        slots.length = 0;
        const render = () => {
            cursor = 0; const tree = room.type(room.attrs);
            tree.attrs.ref.current = { showModal() {} };
            for (const effect of effects.splice(0)) effect();
            return nodes(tree);
        };
        render(); await new Promise(setImmediate);
        if (autoOpen) {
            const opening = render();
            assert.equal(opening.some(n => n.type === 'button' && n.children.includes('Read')), false,
                'another shelf read must not compete with the pending saved-file route');
            assert.ok(opening.some(n => n.attrs.role === 'status' && n.children.includes('Opening reader…')));
            assert.ok(opening.some(n => n.attrs['aria-label'] === 'Close downloads'), 'the pending reader can still be closed');
            if (outcome === 'auto-open-failed') saved.reject(new Error('Could not open saved file.'));
            else saved.resolve();
            await new Promise(setImmediate);
            if (outcome === 'auto-open-failed') {
                const failed = render();
                assert.ok(failed.some(n => n.attrs.role === 'alert' && n.children.includes('Could not open saved file.')));
                assert.ok(failed.some(n => n.type === 'button' && n.children.includes('Add local file')), 'failure exposes the recovery controls');
            } else {
                assert.equal(render().find(n => n.type === 'ArchiveReader').attrs.file.id, item.id);
                window.location.hash = '#/manga?file=' + encodeURIComponent(item.id);
                for (const selection of [stored[1], stored[1], stored[2], stored[3]]) {
                    render().find(n => n.type === 'ArchiveReader' || n.type === 'PdfReader').attrs.onClose();
                    const read = render().filter(n => n.type === 'button' && n.children.includes('Read'))[stored.indexOf(selection)];
                    await read.attrs.onClick();
                    const opened = render().find(n => n.type === 'ArchiveReader' || n.type === 'PdfReader');
                    assert.equal((opened.attrs.file || opened.attrs.book).id, selection.id, 'same-file shelf reopening still opens the reader');
                    assert.equal(window.location.hash, '#/' + selection.kind + '?file=' + encodeURIComponent(selection.id),
                        'shelf Read must replace a stale file query, including a different collection');
                }
            }
            for (const slot of slots) slot?.cleanup?.();
            continue;
        }
        await render().find(n => n.type === 'TorrentSources').attrs.onInspect(new Blob(), new AbortController().signal, { kind: ['book', 'epub'].includes(outcome) ? 'books' : 'manga' });
        const work = render().find(n => n.type === 'button' && n.children.includes('Download')).attrs.onClick();
        await new Promise(setImmediate);
        assert.equal(window.location.hash, '#/manga?downloads=Jujutsu+Kaisen', 'do not open an uncommitted file');
        if (outcome === 'quota') saved.reject(Object.assign(Error('Full'), { name: 'QuotaExceededError' }));
        else {
            if (outcome === 'cancelled') render().find(n => n.type === 'button' && n.children.includes('Cancel')).attrs.onClick();
            saved.resolve();
        }
        await work;
        const expected = outcome === 'saved' ? '#/manga?file=' : ['book', 'epub'].includes(outcome) ? '#/books?file=' : null;
        assert.equal(window.location.hash, expected ? expected + encodeURIComponent(item.id) : '#/manga?downloads=Jujutsu+Kaisen', outcome);
        for (const slot of slots) slot?.cleanup?.();
    }
});
