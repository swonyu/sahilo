const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const bencode = require('bencode');
const { preparePublic, receivePublic } = require('../src/routes/ReadingTorrents/publicTransfer');
const sha = bytes => createHash('sha1').update(bytes).digest('hex');
const owner = 'a'.repeat(64);
function fixture() {
    // Selected PDF starts partway through a piece and ends in the next one.
    const payloads = [Buffer.alloc(12000, 1), Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(9000, 2)]), Buffer.alloc(13000, 3)];
    const names = ['before.bin', 'selected.pdf', 'after.bin'], all = Buffer.concat(payloads), hashes = [];
    for (let start = 0; start < all.length; start += 16384) hashes.push(createHash('sha1').update(all.subarray(start, start + 16384)).digest());
    const meta = { info: { name: 'fixture', files: names.map((name, i) => ({ path: [name], length: payloads[i].length })), 'piece length': 16384, pieces: Buffer.concat(hashes) }, 'url-list': ['https://archive.org/download/'] };
    const bytes = bencode.encode(meta), torrent = { name: 'fixture_archive.torrent', size: bytes.length, sha1: sha(bytes) };
    const manifest = { id: 'fixture', title: 'Fixture edition', sourceUrl: 'https://archive.org/details/fixture', license: { label: 'CC0 1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' }, token: 'fixture-token', torrent,
        files: [...names.map((name, i) => ({ name, size: payloads[i].length, sha1: sha(payloads[i]) })), torrent] };
    return { meta, manifest, bytes, payloads, names };
}
function mockArchive(t, f, alter, rangeResponse) {
    const calls = [];
    t.mock.method(global, 'fetch', async (url, options) => {
        options.signal.throwIfAborted(); assert.equal(options.headers['X-Streamio-Account'], owner); assert.equal(options.credentials, 'same-origin'); assert.equal(options.redirect, 'error');
        const body = JSON.parse(options.body); calls.push({ url, ...body });
        if (url.endsWith('/inspect')) return Response.json(f.manifest);
        if (url.endsWith('/refresh')) return Response.json({ ready: true });
        assert.ok(url.endsWith('/range')); assert.equal(body.token, f.manifest.token);
        const bytes = body.name === f.manifest.torrent.name ? f.bytes : f.payloads[f.names.indexOf(body.name)];
        let part = bytes.subarray(body.start, body.start + body.length);
        if (alter) part = alter(part, body);
        if (rangeResponse && body.name !== f.manifest.torrent.name) return rangeResponse(part, body, options.signal);
        return new Response(part, { headers: { 'content-length': String(part.length) } });
    });
    return calls;
}
test('actual v1 pieces spanning neighboring files and complete SHA1 verify before returning a selected PDF', async t => {
    const f = fixture(), calls = mockArchive(t, f), signal = new AbortController().signal;
    const context = await preparePublic('fixture', owner, signal); assert.equal(context.files.length, 1); assert.equal(context.files[0].reason, '');
    assert.equal(context.torrentBlob.type, 'application/x-bittorrent');
    assert.equal(context.torrentBlob.size, f.manifest.torrent.size);
    const descriptor = Buffer.from(await context.torrentBlob.arrayBuffer());
    assert.deepEqual(descriptor, f.bytes); assert.equal(sha(descriptor), f.manifest.torrent.sha1);
    assert.equal(bencode.decode(descriptor)['url-list'][0].toString(), 'https://archive.org/download/');
    const progress = [], blob = await receivePublic(context, context.files[0], owner, signal, bytes => progress.push(bytes));
    assert.deepEqual(Buffer.from(await blob.arrayBuffer()), f.payloads[1]);
    assert.equal(progress.at(-1), f.payloads[1].length);
    assert.ok(calls.some(row => row.name === 'before.bin')); assert.ok(calls.some(row => row.name === 'after.bin'));
    assert.equal(calls.filter(row => row.url.endsWith('/refresh')).length, 1);
});
test('corrupted torrent metadata and a corrupt boundary byte fail verification without import', async t => {
    const f = fixture(); mockArchive(t, f, (part, body) => body.name === f.manifest.torrent.name ? Buffer.alloc(part.length) : part);
    await assert.rejects(preparePublic('fixture', owner, new AbortController().signal), /metadata hash/);
    t.mock.restoreAll(); mockArchive(t, f, (part, body) => body.name === 'before.bin' ? Buffer.alloc(part.length) : part);
    const signal = new AbortController().signal, context = await preparePublic('fixture', owner, signal);
    await assert.rejects(receivePublic(context, context.files[0], owner, signal), /piece failed/);
});
test('a matching torrent cannot substitute for the separately declared full-file hash', async t => {
    const f = fixture(); f.manifest.files[1].sha1 = '0'.repeat(40); mockArchive(t, f);
    const signal = new AbortController().signal, context = await preparePublic('fixture', owner, signal);
    await assert.rejects(receivePublic(context, context.files[0], owner, signal), /completed file/);
});
test('missing neighboring source bytes disable the file, and unsupported webseeds or private torrents cannot start', async t => {
    const f = fixture(); f.manifest.files = f.manifest.files.filter(row => row.name !== 'before.bin'); mockArchive(t, f);
    const signal = new AbortController().signal, context = await preparePublic('fixture', owner, signal);
    assert.match(context.files[0].reason, /unavailable/);
    await assert.rejects(receivePublic(context, context.files[0], owner, signal), /available file/);
    for (const patch of [{ private: 1 }, { name: 'another-item' }]) {
        t.mock.restoreAll(); const next = fixture(); Object.assign(next.meta.info, patch); next.bytes = bencode.encode(next.meta); next.manifest.torrent.size = next.bytes.length; next.manifest.torrent.sha1 = sha(next.bytes); mockArchive(t, next);
        await assert.rejects(preparePublic('fixture', owner, signal));
    }
    t.mock.restoreAll(); const noSeed = fixture(); noSeed.meta['url-list'] = ['https://evil.test']; noSeed.bytes = bencode.encode(noSeed.meta); noSeed.manifest.torrent.size = noSeed.bytes.length; noSeed.manifest.torrent.sha1 = sha(noSeed.bytes); mockArchive(t, noSeed);
    await assert.rejects(preparePublic('fixture', owner, signal), /webseed/);
});
test('cancellation reaches the actual range reader and returns no partial file', async t => {
    const f = fixture(), calls = mockArchive(t, f), controller = new AbortController();
    const context = await preparePublic('fixture', owner, controller.signal); controller.abort();
    await assert.rejects(receivePublic(context, context.files[0], owner, controller.signal), { name: 'AbortError' });
    assert.equal(calls.filter(row => row.name === 'selected.pdf').length, 0);
});
function streamRange(part, pull) {
    // Backpressure makes each fake-clock step coincide with the actual reader's next read.
    const stream = new ReadableStream({ pull }, { highWaterMark: 0 });
    return new Response(stream, { headers: { 'content-length': String(part.length) } });
}

test('positive bytes keep a single slow archive range alive beyond five minutes', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const f = fixture(), progress = [];
    mockArchive(t, f, undefined, (part, body, signal) => {
        if (body.name !== 'before.bin') return new Response(part, { headers: { 'content-length': String(part.length) } });
        let offset = 0;
        return streamRange(part, controller => {
            if (offset === part.length) return controller.close();
            t.mock.timers.tick(75000);
            signal.throwIfAborted();
            assert.deepEqual(progress, [], 'neighbor bytes have not verified the selected PDF');
            const end = Math.min(part.length, offset + Math.ceil(part.length / 5));
            controller.enqueue(part.subarray(offset, end));
            offset = end;
        });
    });
    const signal = new AbortController().signal;
    const context = await preparePublic('fixture', owner, signal);
    const blob = await receivePublic(context, context.files[0], owner, signal, n => progress.push(n));
    assert.equal(Date.now(), 375000);
    assert.deepEqual(Buffer.from(await blob.arrayBuffer()), f.payloads[1]);
    assert.equal(progress.at(-1), f.payloads[1].length);
});

for (const stop of ['inactivity', 'user cancellation']) {
    test('an unfinished archive range stops for ' + stop + ' without returning partial bytes', async t => {
        t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
        const f = fixture(), user = new AbortController(), waiting = Promise.withResolvers();
        let responseSignal;
        mockArchive(t, f, undefined, (part, _body, signal) => {
            responseSignal = signal;
            let reads = 0;
            return streamRange(part, controller => {
                if (++reads === 1) {
                    t.mock.timers.tick(28000);
                    controller.enqueue(part.subarray(0, 1));
                } else if (reads === 2) {
                    t.mock.timers.tick(299000);
                    signal.throwIfAborted();
                    controller.enqueue(new Uint8Array(0));
                } else {
                    return new Promise(resolve => {
                        signal.addEventListener('abort', () => { controller.error(signal.reason); resolve(); }, { once: true });
                        waiting.resolve();
                    });
                }
            });
        });
        const context = await preparePublic('fixture', owner, user.signal);
        const transfer = receivePublic(context, context.files[0], owner, user.signal, () => assert.fail('No verified piece'));
        // Consume the rejection immediately so a premature deadline fails the test cleanly.
        const result = transfer.then(blob => ({ blob }), error => ({ error }));
        await Promise.race([waiting.promise, result]);
        assert.equal(responseSignal.aborted, false, 'positive bytes renew the deadline');
        if (stop === 'inactivity') {
            t.mock.timers.tick(999);
            assert.equal(responseSignal.aborted, false);
            t.mock.timers.tick(1);
        } else {
            user.abort();
        }
        assert.equal(responseSignal.aborted, true, 'empty chunks must not extend the deadline');
        const { blob, error } = await result;
        assert.equal(blob, undefined);
        if (stop === 'inactivity') assert.match(error.message, /No archive data arrived for five minutes/);
        else assert.equal(error.name, 'AbortError');
    });
}

const { loadActualModule } = require('./helpers/actualModuleHarness.cjs');
const nodes = tree => !tree || typeof tree !== 'object' ? [] : [tree, ...[tree.children].flat(Infinity).flatMap(nodes)];
function component(file, mocks = {}, globals = {}) {
    let cursor = 0; const slots = [];
    const React = { createElement: (type, props, ...children) => ({ type, props: props || {}, children }), Fragment: 'fragment',
        useState(initial) { const index = cursor++; if (!(index in slots)) slots[index] = initial; return [slots[index], value => { slots[index] = value; }]; } };
    const C = loadActualModule(file, { react: React, ...mocks }, globals);
    return props => { cursor = 0; return C(props); };
}
test('actual search component waits for user action, inspects a selected edition, then saves only verified bytes', async () => {
    const operations = [], item = { id: 'fixture', title: 'A real title', creator: 'An author', sourceUrl: 'https://archive.org/details/fixture', license: { label: 'CC0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' } };
    const torrent = { name: 'fixture_archive.torrent', size: 10 }, torrentBlob = new Blob(['descriptor']);
    const file = { id: 'hash:0', name: 'selected.pdf', size: 100, reason: '' }, context = { manifest: { ...item, torrent }, torrentBlob, files: [file] }, blob = new Blob(['%PDF-1.7']);
    const render = component('routes/ReadingTorrents/PublicReading.js', { './publicTransfer': {
        searchPublic: async (...args) => { operations.push(['search', ...args]); return [item]; },
        preparePublic: async (...args) => { operations.push(['inspect', ...args]); return context; },
        receivePublic: async (...args) => { operations.push(['receive', ...args]); args[5](); args[5](); args[4](100); return blob; },
    } });
    let pending, progress = null, activity = 0;
    const signal = new AbortController().signal;
    const props = { identity: owner, initialQuery: 'A real title', initialKind: 'manga', busy: '', savedIds: [], onProgress: value => { progress = value; },
        run: (_label, callback) => { pending = callback(signal, () => { activity++; }); return pending; },
        onSave: async (...args) => operations.push(['save', ...args]),
        onDownloadTorrent: (...args) => operations.push(['torrent', ...args]),
    };
    let tree = render(props); assert.equal(operations.length, 0);
    const torrentAction = tree => nodes(tree).find(node => node.type === 'button' && node.children.includes('Download .torrent'));
    assert.equal(torrentAction(tree), undefined);
    assert.equal(nodes(tree).find(node => node.props.id === 'public-reading-query').props.value, 'A real title');
    assert.equal(nodes(tree).find(node => node.props.id === 'public-reading-kind').props.value, 'manga');
    nodes(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }); await pending; tree = render(props);
    assert.deepEqual(operations[0].slice(0, 3), ['search', 'A real title', 'manga']); assert.equal(operations[0][3], owner); assert.equal(operations[0][4], signal);
    const image = nodes(tree).find(node => node.type === 'img'); assert.match(image.props.src, /^\/books-assets\/illustrations\//); assert.equal(image.props.alt, '');
    nodes(tree).find(node => node.type === 'button' && node.props.type === 'button').props.onClick(); await pending; tree = render(props);
    assert.equal(operations[1][0], 'inspect');
    assert.ok(torrentAction(tree));
    const action = nodes(tree).filter(node => node.type === 'button' && node.props.type === 'button').at(-1);
    action.props.onClick(); await pending;
    assert.equal(operations[2][0], 'receive'); assert.deepEqual(operations[3], ['save', file, blob, signal, 'manga']); assert.equal(progress, 1);
    assert.equal(activity, 2, 'the dialog receives body activity independently of verified-file progress');
    torrentAction(tree).props.onClick(); await pending;
    assert.deepEqual(operations[4], ['torrent', torrent, torrentBlob]);
    assert.equal(operations.filter(row => row[0] === 'receive').length, 1, 'Exporting metadata must not transfer reading-file bytes');
    tree = render({ ...props, busy: 'working' }); assert.ok(nodes(tree).filter(node => node.type === 'button').every(node => node.props.disabled));
    tree = render({ ...props, savedIds: [file.id] }); assert.equal(nodes(tree).filter(node => node.type === 'button' && node.props.type === 'button').length, 2);
    assert.ok(torrentAction(tree), 'A saved reading file does not hide external-client access');
});

test('descriptor export stays unavailable while a replacement inspection is pending, failed or cancelled', async () => {
    const f = fixture(), item = f.manifest;
    const context = { manifest: item, files: [{ id: 'verified:0', name: 'selected.pdf', size: 10, reason: '' }], torrentBlob: new Blob([f.bytes]) };
    let inspect = async () => context, pending, exports = 0;
    const controller = new AbortController();
    const render = component('routes/ReadingTorrents/PublicReading.js', { './publicTransfer': {
        searchPublic: async () => [item], preparePublic: (...args) => inspect(...args),
        receivePublic: async () => { assert.fail('Metadata export must not receive a reading file'); },
    } });
    const props = { identity: owner, busy: '', savedIds: [], onSave() {}, onProgress() {}, onDownloadTorrent() { exports++; },
        run: (_label, callback) => { pending = callback(controller.signal); return pending; } };
    const action = (tree, label) => nodes(tree).find(node => node.type === 'button' && node.children.includes(label));
    let tree = render(props);
    nodes(tree).find(node => node.props.id === 'public-reading-query').props.onChange({ target: { value: 'fixture' } });
    tree = render(props); nodes(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }); await pending;
    tree = render(props); assert.equal(action(tree, 'Download .torrent'), undefined);
    action(tree, 'Check files').props.onClick(); await pending;
    tree = render(props); assert.ok(action(tree, 'Download .torrent'));
    let rejectInspection;
    inspect = () => new Promise((_resolve, reject) => { rejectInspection = reject; });
    action(tree, 'Check files').props.onClick();
    tree = render(props); assert.equal(action(tree, 'Download .torrent'), undefined, 'The previous descriptor is cleared when rechecking');
    rejectInspection(new Error('Hash verification failed'));
    await assert.rejects(pending, /Hash verification failed/);
    tree = render(props); assert.equal(action(tree, 'Download .torrent'), undefined);
    let resolveInspection;
    inspect = () => new Promise(resolve => { resolveInspection = resolve; });
    action(tree, 'Check files').props.onClick(); controller.abort(); resolveInspection(context);
    await assert.rejects(pending, { name: 'AbortError' });
    tree = render(props); assert.equal(action(tree, 'Download .torrent'), undefined); assert.equal(exports, 0);
});

test('a verified descriptor can be exported when the reading file exceeds the browser transfer limit', async () => {
    const f = fixture(), torrentBlob = new Blob([f.bytes], { type: 'application/x-bittorrent' });
    const file = { id: 'large:0', name: 'large.cbz', size: 100 * 1024 * 1024, reason: 'Over the 64 MiB browser limit' };
    const context = { manifest: f.manifest, torrentBlob, files: [file] }, exports = [];
    let pending;
    const render = component('routes/ReadingTorrents/PublicReading.js', { './publicTransfer': {
        searchPublic: async () => [f.manifest], preparePublic: async () => context,
        receivePublic: async () => { assert.fail('External descriptor export must not start the browser file transfer'); },
    } });
    const controller = new AbortController();
    const props = { identity: owner, busy: '', savedIds: [], onSave() {}, onProgress() {}, onDownloadTorrent: (...args) => exports.push(args),
        run: (_label, callback) => { pending = callback(controller.signal); return pending; } };
    const action = (tree, label) => nodes(tree).find(node => node.type === 'button' && node.children.includes(label));
    let tree = render(props);
    nodes(tree).find(node => node.props.id === 'public-reading-query').props.onChange({ target: { value: 'fixture' } });
    nodes(tree).find(node => node.props.id === 'public-reading-kind').props.onChange({ target: { value: 'manga' } });
    tree = render(props); nodes(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }); await pending;
    tree = render(props); action(tree, 'Check files').props.onClick(); await pending;
    tree = render(props); assert.equal(action(tree, 'Verify & save').props.disabled, true);
    assert.equal(action(tree, 'Download .torrent').props.disabled, false);
    action(tree, 'Download .torrent').props.onClick(); await pending;
    assert.deepEqual(exports, [[f.manifest.torrent, torrentBlob]]);
    controller.abort(); action(tree, 'Download .torrent').props.onClick();
    await assert.rejects(pending, { name: 'AbortError' }); assert.equal(exports.length, 1, 'A cancelled account operation cannot export stale metadata');
});

test('oversized archive descriptors are refused before their bytes are requested', async t => {
    const f = fixture(); f.manifest.torrent.size = 2 * 1024 * 1024 + 1;
    const calls = mockArchive(t, f);
    await assert.rejects(preparePublic('fixture', owner, new AbortController().signal), /Invalid archive file list/);
    assert.equal(calls.filter(call => call.url.endsWith('/range')).length, 0);
});
