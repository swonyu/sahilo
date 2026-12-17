const test = require('node:test');
const assert = require('node:assert/strict');
const { matchPath } = require('react-router-dom');
const { COLLECTIONS, FILM_IDS, getCollection, getServicesHref, getServicesView, getMovieHref, getMovieArt } = require('../src/routes/StreamingServices/movieCollections');
const { getLibraryOwner, createLibraryReader, createCollectionSaver } = require('../src/routes/StreamingServices/collectionLibrary');

test('editorial manifest preserves six original release-order collections and adds fourteen, including all three Infinity Saga phases', () => {
    const expected = {
        'the-lord-of-the-rings': ['tt0120737', 'tt0167261', 'tt0167260'],
        'the-hobbit': ['tt0903624', 'tt1170358', 'tt2310332'],
        'marvel-infinity-saga': ['tt0371746', 'tt0800080', 'tt1228705', 'tt0800369', 'tt0458339', 'tt0848228', 'tt1300854', 'tt1981115', 'tt1843866', 'tt2015381', 'tt2395427', 'tt0478970', 'tt3498820', 'tt1211837', 'tt3896198', 'tt2250912', 'tt3501632', 'tt1825683', 'tt4154756', 'tt5095030', 'tt4154664', 'tt4154796', 'tt6320628'],
        'harry-potter': ['tt0241527', 'tt0295297', 'tt0304141', 'tt0330373', 'tt0373889', 'tt0417741', 'tt0926084', 'tt1201607'],
        'the-dark-knight': ['tt0372784', 'tt0468569', 'tt1345836'],
        'back-to-the-future': ['tt0088763', 'tt0096874', 'tt0099088'],
    };
    assert.deepEqual(Object.fromEntries(COLLECTIONS.filter((c) => Object.hasOwn(expected, c.id)).map((c) => [c.id, c.films.map((f) => f.id)])), expected);
    assert.equal(new Set(FILM_IDS).size, 102);
    assert.deepEqual(getCollection('marvel-infinity-saga').phases.map((phase) => phase.start), [0, 6, 12]);
    for (const collection of COLLECTIONS) {
        assert.ok(Object.isFrozen(collection.films));
        assert.ok(collection.films.every((f, i) => !i || collection.films[i - 1].year <= f.year));
        for (const { id } of collection.films) {
            assert.deepEqual(matchPath('/metadetails/:type/:id/:videoId?', getMovieHref(id)).params, { type: 'movie', id, videoId: undefined });
            assert.equal(new URL(getMovieArt(id)).origin, 'https://images.metahub.space');
        }
    }
});

test('deep links retain service filters and never turn arbitrary query values into targets', () => {
    const query = new URLSearchParams('type=series&order=az&other=%D8%B9&view=collections&collection=the-hobbit');
    assert.equal(getServicesView(query).collection.id, 'the-hobbit');
    assert.equal(getServicesHref(query, false), '/services?type=series&order=az&other=%D8%B9');
    assert.equal(getServicesHref(query, true), '/services?type=series&order=az&other=%D8%B9&view=collections');
    for (const id of ['constructor', '__proto__', '//evil.test', 'tt9999999', '%2F', '', '<img>']) {
        query.set('collection', id);
        assert.equal(getServicesView(query).missing, true);
        assert.equal(getMovieHref(id), null);
        assert.equal(getMovieArt(id), null);
        assert.equal(new URL(getServicesHref(query, true, id), 'https://fixture.invalid').searchParams.has('collection'), false);
    }
    assert.equal(getServicesView(new URLSearchParams('view=https://evil.test&collection=the-hobbit')).isCollections, false);
});

const [one, two, three] = getCollection('the-dark-knight').films.map(({ id }) => id);
const pack = (uid, items) => JSON.stringify({ uid, items: Object.fromEntries(items.map((item) => [item._id, item])) });
const record = (_id, date, flags = {}) => ({ _id, type: 'movie', removed: false, temp: false, _mtime: date, ...flags });

test('saved badges use the actual private library buckets, newest tombstones and exact movie identity', () => {
    const values = new Map([
        ['streamio-account', 'website-A'],
        ['library', pack(null, [record(one, '2025-01-01'), record(two, '2025-01-01', { type: 'series' })])],
        ['library_recent', pack(null, [record(one, '2025-01-02', { removed: true, temp: true }), record(three, '2025-01-01')])],
    ]);
    const storage = { getItem: (key) => values.get(key) ?? null };
    const read = createLibraryReader(storage, [one, two, three]);
    assert.deepEqual([...read(null)], [three]);
    values.set('library_recent', pack(null, [record(one, '2025-01-03'), record(three, '2025-01-01')]));
    assert.deepEqual([...read(null)], [one, three]);
    assert.equal(read('other-owner'), null);
    assert.equal(getLibraryOwner(storage, 'website-A', null), 'website:website-A');
    assert.equal(getLibraryOwner(storage, 'website-B', null), null);
    assert.equal(getLibraryOwner(storage, 'website-A', 'another-core-user'), null);
    values.delete('streamio-account');
    assert.equal(getLibraryOwner(storage, null, 'core-user'), 'core:core-user');
    assert.equal(getLibraryOwner(storage, null, null), null);
    values.set('library', 'not-json');
    assert.equal(read(null), null, 'unavailable snapshots must not imply an empty library');
});

const deferred = () => {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
};
const tick = () => new Promise((resolve) => setImmediate(resolve));
const metadata = (id, extras = {}) => ({ id, type: 'movie', name: 'Fixture', inLibrary: false, videos: [], ...extras });
function fixture({ hold, holdCtx, fail, mismatch, saved = [], coreSaved = [], movieTimeout = 250, batchTimeout = 1000 } = {}) {
    let state, current = true, owner = 'website:account-A', coreUid = null;
    const set = new Set(saved), calls = [], updates = [], listeners = new Set();
    const emit = (models = ['meta_details']) => { for (const listener of listeners) listener(models); };
    const core = {
        on: (_, listener) => listeners.add(listener),
        off: (_, listener) => listeners.delete(listener),
        transport: {
            getState: async (model) => model === 'ctx'
                ? (holdCtx ? holdCtx.promise : { profile: { auth: coreUid ? { user: { _id: coreUid } } : null } })
                : state,
            dispatch: async (action, model) => {
                calls.push({ action, model });
                if (action.action === 'Load') {
                    const { metaPath } = action.args.args;
                    state = { selected: { metaPath }, metaItem: null };
                    emit();
                    const deliver = () => {
                        const meta = metadata(metaPath.id === mismatch ? three : metaPath.id, { inLibrary: coreSaved.includes(metaPath.id) });
                        state = { selected: { metaPath }, metaItem: { content: metaPath.id === fail ? { type: 'Err' } : { type: 'Ready', content: meta } } };
                        emit();
                    };
                    if (hold) void hold.promise.then(deliver);
                    else setImmediate(deliver);
                } else if (action.args?.action === 'AddToLibrary') {
                    set.add(action.args.args.id);
                    state = { ...state, metaItem: { content: { type: 'Ready', content: { ...action.args.args, inLibrary: true } } } };
                    emit();
                }
            },
        },
    };
    return {
        set, calls, updates, listeners, core,
        setActive: (value) => { current = value; },
        switchAccount: () => { owner = 'website:account-B'; },
        switchCoreAccount: () => { coreUid = 'account-B'; },
        saver: createCollectionSaver({
            core, isActive: () => current, readOwner: () => owner, readLibrary: () => set,
            onProgress: (update) => updates.push(update), movieTimeout, batchTimeout,
        }),
    };
}
const actionNames = (fixture) => fixture.calls.map(({ action }) => action.args?.action || action.action);

test('bulk skips existing library films, handles null loading, rejects a second submission and reports a partial failure', async () => {
    const f = fixture({ saved: [one], fail: two });
    const operation = f.saver.run([one, two, two, 'tt9999999', three]);
    assert.equal(await f.saver.run([three]), null);
    assert.deepEqual(await operation, { total: 3, added: 1, skipped: 1, failed: [two], remaining: 0 });
    assert.deepEqual(actionNames(f), ['Load', 'Load', 'AddToLibrary', 'Unload']);
    assert.deepEqual([...f.set], [one, three]);
    const { action, model } = f.calls[1];
    assert.equal(model, 'meta_details');
    assert.deepEqual(action, { action: 'Load', args: { model: 'MetaDetails', args: {
        metaPath: { resource: 'meta', type: 'movie', id: three, extra: [] }, streamPath: null, guessStream: false,
    } } });
    assert.deepEqual(f.calls[2], { action: { action: 'Ctx', args: { action: 'AddToLibrary', args: metadata(three) } }, model: undefined });
    assert.equal(f.listeners.size, 0);
    assert.equal(f.updates.at(-1).busy, false);
});

test('core-confirmed saved metadata, mismatched title records, and an already saved individual never write', async () => {
    const f = fixture({ saved: [one], coreSaved: [three], mismatch: two });
    assert.deepEqual(await f.saver.run([one]), { total: 1, added: 0, skipped: 1, failed: [], remaining: 0 });
    assert.deepEqual(f.calls, []);
    assert.deepEqual(await f.saver.run([two, three]), { total: 2, added: 0, skipped: 1, failed: [two], remaining: 0 });
    assert.deepEqual(actionNames(f), ['Load', 'Load', 'Unload']);
});

test('account switch, invalidation, or leaving the view during loading suppresses late writes and shared model unloads', async () => {
    for (const change of [(f) => f.switchAccount(), (f) => f.saver.cancel(true), (f) => f.setActive(false)]) {
        const hold = deferred(), f = fixture({ hold });
        const operation = f.saver.run([one, two]);
        await tick();
        assert.deepEqual(actionNames(f), ['Load']);
        change(f);
        hold.resolve();
        const result = await operation;
        assert.equal(result.remaining, 2);
        assert.deepEqual(actionNames(f), ['Load']);
        assert.equal(f.set.size, 0);
        assert.equal(f.listeners.size, 0);
        assert.equal(f.updates.length, 1, 'old operation cannot publish into a new view/account');
    }
});

test('core account is checked immediately before each mutation', async () => {
    const holdCtx = deferred(), f = fixture({ holdCtx });
    const operation = f.saver.run([one, two]);
    await tick();
    await tick();
    holdCtx.resolve({ profile: { auth: { user: { _id: 'different' } } } });
    assert.equal((await operation).remaining, 2);
    assert.deepEqual(actionNames(f), ['Load', 'Unload']);
    assert.equal(f.set.size, 0);
});

test('timeout stops the batch instead of stacking requests; manual stop can be retried', async () => {
    const hold = deferred(), f = fixture({ hold, movieTimeout: 12 });
    assert.deepEqual(await f.saver.run([one, two]), { total: 2, added: 0, skipped: 0, failed: [one], remaining: 1 });
    assert.deepEqual(actionNames(f), ['Load', 'Unload']);
    assert.equal(f.listeners.size, 0);
    const next = f.saver.run([one, two]);
    await tick();
    f.saver.cancel();
    assert.equal((await next).remaining, 2);
    assert.equal(f.updates.at(-1).busy, false);
    assert.deepEqual(actionNames(f), ['Load', 'Unload', 'Load', 'Unload']);
    hold.resolve();
    await tick();
    assert.equal(f.set.size, 0);
});

test('the pinned Stremio WASM confirms collection additions and writes the normal library bucket', async (t) => {
    const fs = require('node:fs');
    const path = require('node:path');
    const vm = require('node:vm');
    const { createRequire } = require('node:module');
    const { webcrypto } = require('node:crypto');
    const corePath = require.resolve('@stremio/stremio-core-web');
    const module = { exports: {} }, timers = new Set(), storage = new Map(), listeners = new Set(), requests = [];
    const timer = (start) => (...args) => {
        const handle = start(...args);
        timers.add(handle);
        return handle;
    };
    t.after(() => { for (const handle of timers) { clearTimeout(handle); clearInterval(handle); } });
    const context = vm.createContext({
        module, exports: module.exports, require: createRequire(corePath), console, URL, Request, Response, Headers,
        TextEncoder, TextDecoder, performance, crypto: webcrypto, queueMicrotask,
        setTimeout: timer(setTimeout), setInterval: timer(setInterval), clearTimeout, clearInterval,
        document: { baseURI: 'https://fixture.invalid/' }, location: { hash: '#/services?view=collections&collection=the-dark-knight' },
        app_version: '5.0.0-collections-fixture', shell_version: null,
        local_storage_get_item: async key => storage.get(key) ?? null,
        local_storage_set_item: async (key, value) => { storage.set(key, value); },
        local_storage_remove_item: async key => { storage.delete(key); },
        get_location_hash: async () => context.location.hash,
        fetch: async (request) => {
            const url = new URL(request.url);
            requests.push(url.pathname);
            const id = url.pathname.match(/\/meta\/movie\/(tt\d+)\.json$/)?.[1];
            return new Response(id ? JSON.stringify({ meta: {
                id, type: 'movie', name: 'Fixture title', posterShape: 'poster', releaseInfo: '2005',
            } }) : '{}', { status: id ? 200 : 503, headers: { 'Content-Type': 'application/json' } });
        },
        wasmBytes: fs.readFileSync(path.join(path.dirname(corePath), 'stremio_core_web_bg.wasm')),
    });
    vm.runInContext('self = globalThis; WorkerGlobalScope = class { static [Symbol.hasInstance](value) { return value === globalThis; } };', context);
    vm.runInContext(fs.readFileSync(corePath, 'utf8'), context, { filename: corePath });
    vm.runInContext('module.exports.initSync({ module: wasmBytes }); delete globalThis.wasmBytes;', context);
    const wasm = module.exports;
    await wasm.initialize_runtime((event) => {
        if (event.name === 'NewState') listeners.forEach((listener) => listener(event.args));
    });

    storage.set('streamio-account', 'fixture');
    const read = createLibraryReader({ getItem: (key) => storage.get(key) ?? null }, [one, two]);
    const saver = createCollectionSaver({
        core: {
            on: (_, listener) => listeners.add(listener),
            off: (_, listener) => listeners.delete(listener),
            transport: {
                getState: async (model) => wasm.get_state(model),
                dispatch: async (action, model) => wasm.dispatch(action, model, context.location.hash),
            },
        },
        isActive: () => true, readOwner: () => 'website:fixture', readLibrary: () => read(null),
        onProgress() {}, movieTimeout: 750, batchTimeout: 2000,
    });
    assert.deepEqual(await saver.run([one, two]), { total: 2, added: 2, skipped: 0, failed: [], remaining: 0 });
    assert.deepEqual([...read(null)], [one, two]);
    assert.deepEqual(await saver.run([one]), { total: 1, added: 0, skipped: 1, failed: [], remaining: 0 });
    assert.ok(requests.some((route) => route.endsWith(`/meta/movie/${one}.json`)));
    assert.ok(requests.every((route) => !route.includes('/stream/')), 'collection saves do not request playback streams');
});
