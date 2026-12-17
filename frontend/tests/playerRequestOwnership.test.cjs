// OR-C01 residual ownership audit: actual usePlayer, actual useModelState,
// actual useVideo queued state, actual Player reporting effect and installed core.
// Models deliberately refresh only when the test releases their real getState result.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const assert = require('node:assert/strict'), crypto = require('node:crypto');
const { createRequire } = require('node:module'), { EventEmitter } = require('node:events');
const test = require('node:test');
const root = path.resolve(__dirname, '../..'), frontend = path.join(root, 'frontend');
const repoRequire = createRequire(path.join(frontend, 'package.json')), ts = repoRequire('typescript');
const { createSettingsCore } = repoRequire('./tests/helpers/settingsCoreHarness.cjs');
const sourceUsePlayer = path.join(frontend, 'src/routes/Player/usePlayer.js');
const playerFile = path.join(frontend, 'src/routes/Player/Player.js');
const source = ts.createSourceFile(playerFile, fs.readFileSync(playerFile, 'utf8'), ts.ScriptTarget.ES2022, true, ts.ScriptKind.JSX);
const progressEffects = [];
const shouldReportTime = () => true;
(function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'React.useEffect'
        && node.arguments[0]?.getText(source).includes('timeChanged(video.state.time, video.state.duration, video.state.manifest?.name)')) progressEffects.push(node.getText(source));
    ts.forEachChild(node, visit);
})(source);
assert.equal(progressEffects.length, 1);
function loadActual(filename, imports) {
    const module = { exports: {} }, actualRequire = createRequire(path.join(frontend, 'package.json'));
    // Same realm as the actual core/React data: fast-equals intentionally checks
    // constructors, so isolated VM object literals are not an app-equivalent input.
    new Function('require', 'module', 'exports', fs.readFileSync(filename, 'utf8'))(
        name => Object.hasOwn(imports, name) ? imports[name] : actualRequire(name), module, module.exports);
    return module.exports;
}
function createVideo() {
    const filename = path.join(frontend, 'tests/videoSelectionOwnership.test.cjs');
    const required = createRequire(filename);
    const requireFixture = name => name === 'node:test' ? () => {} : required(name);
    requireFixture.resolve = required.resolve;
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nmodule.exports = { harness };\n', {
        module, exports: module.exports, require: requireFixture, __dirname: path.dirname(filename), console, URL, structuredClone
    }, { filename });
    const h = module.exports.harness();
    h.engine.emit('implementationChanged', { name: 'HTMLVideo', props: [] });
    return h;
}
const plain = value => JSON.parse(JSON.stringify(value));
async function scenario(label, filename) {
    const h = await createSettingsCore({ workerFile: path.join(frontend, 'tests/helpers/playerProgressCoreWorker.cjs') });
    const events = new EventEmitter(), dispatches = [], dispatchPromises = [], heldReads = [], decoded = new Map();
    const slots = [], records = [];
    let cursor = 0, effects = [], layouts = [], video, usePlayer, initialModel, returned, videoState;
    const changed = (slot, deps) => !slot || !deps || !slot.deps || deps.length !== slot.deps.length || deps.some((x, i) => !Object.is(x, slot.deps[i]));
    const react = {
        useMemo(fn, deps) { const i = cursor++; if (changed(slots[i], deps)) slots[i] = { deps, value: fn() }; return slots[i].value; },
        useCallback(fn, deps) { return react.useMemo(() => fn, deps); },
        useRef(current) { const i = cursor++; return slots[i] ??= { current }; },
        useReducer(reducer, initial, init) {
            const i = cursor++; slots[i] ??= { value: init ? init(initial) : initial, updates: [] };
            const slot = slots[i];
            while (slot.updates.length) slot.value = reducer(slot.value, slot.updates.shift());
            return [slot.value, next => slot.updates.push(next)];
        },
        useEffect(work, deps) {
            const i = cursor++, old = slots[i];
            if (changed(old, deps)) {
                slots[i] = { deps };
                effects.push(() => { old?.cleanup?.(); slots[i].cleanup = work(); });
            }
        },
        useLayoutEffect(work, deps) {
            const i = cursor++, old = slots[i];
            if (changed(old, deps)) {
                slots[i] = { deps };
                layouts.push(() => { old?.cleanup?.(); slots[i].cleanup = work(); });
            }
        },
    };
    const core = {
        transport: {
            ...h.transport,
            dispatch(action, model) {
                dispatches.push(plain(action));
                const pending = h.transport.dispatch(action, model); dispatchPromises.push(pending); return pending;
            },
            getState(model) {
                const actual = h.transport.getState(model);
                return new Promise((resolve, reject) => heldReads.push({ actual, resolve, reject }));
            },
        },
        on: events.on.bind(events), off: events.off.bind(events),
    };
    const raw = () => h.transport.getState('player');
    async function route(episode, stream, overrides = {}) {
        const encoded = await h.transport.encodeStream(stream);
        decoded.set(encoded, await h.transport.decodeStream(encoded));
        return { stream: encoded, type: 'series', id: 'qa-continuity', videoId: 'qa-continuity:1:' + episode,
            streamTransportUrl: 'https://continuity-fixture.invalid/manifest.json',
            metaTransportUrl: 'https://continuity-fixture.invalid/manifest.json', ...overrides };
    }
    const args = r => ({
        stream: decoded.get(r.stream),
        streamRequest: typeof r.streamTransportUrl === 'string' ? { base: r.streamTransportUrl, path: { resource: 'stream', type: r.type, id: r.videoId, extra: [] } } : null,
        metaRequest: typeof r.metaTransportUrl === 'string' ? { base: r.metaTransportUrl, path: { resource: 'meta', type: r.type, id: r.id, extra: [] } } : null,
        subtitlesPath: typeof r.type === 'string' && typeof r.videoId === 'string' ? { resource: 'subtitles', type: r.type, id: r.videoId, extra: [] } : null,
    });
    const timeCalls = () => dispatches.filter(x => x.action === 'Player' && x.args.action === 'TimeChanged').length;
    const loadCalls = () => dispatches.filter(x => x.action === 'Load').length;
    async function render(r) {
        cursor = 0; effects = []; layouts = [];
        const oldTimeCalls = timeCalls(), oldLoadCalls = loadCalls();
        returned = usePlayer(r);
        vm.runInNewContext(progressEffects[0], {
            React: react, player: returned[0], video: { state: videoState },
            seeking: false, shouldReportTime, timeChanged: returned[3]
        });
        layouts.forEach(fn => fn());
        effects.forEach(fn => fn());
        await Promise.all(dispatchPromises.splice(0));
        return { player: returned[0], timeCalls: timeCalls() - oldTimeCalls, loadCalls: loadCalls() - oldLoadCalls, actual: await raw() };
    }
    async function refresh() {
        events.emit('state', ['player']);
        await new Promise(resolve => setTimeout(resolve, 0));
        const reads = heldReads.splice(0);
        const values = await Promise.all(reads.map(x => x.actual));
        reads.forEach((x, i) => x.resolve(values[i]));
        await Promise.resolve(); await Promise.resolve();
    }
    function loadVideo(player, time) {
        assert.ok(player.selected, 'a settled matching request must expose its selected source');
        video.controller.load({ stream: player.selected.stream }, {}, player.selected);
        video.engine.emit('propChanged', 'duration', 30000);
        video.engine.emit('propChanged', 'time', time);
        videoState = video.flush();
    }
    function clock(time) { video.engine.emit('propChanged', 'time', time); videoState = video.flush(); }
    function record(name, result, accepted, extraPass = true, extra = {}) {
        const item = result.actual.libraryItem;
        const pass = result.timeCalls === (accepted ? 1 : 0) && extraPass
            && (!accepted || !result.actual.selected?.streamRequest || item?.state.video_id === result.actual.selected.streamRequest.path.id && item.state.timeOffset === videoState.time);
        records.push({ name, expectedTimeCalls: accepted ? 1 : 0, timeCalls: result.timeCalls, loadCalls: result.loadCalls,
            exposedSelectionId: result.player.selected?.streamRequest?.path?.id ?? null,
            coreSelectionId: result.actual.selected?.streamRequest?.path?.id ?? null,
            coreSource: result.actual.selected?.stream?.url ?? null, libraryItem: plain(item), pass, ...extra });
    }
    try {
        const a = await route(1, { url: 'https://continuity-fixture.invalid/A.mp4', title: 'Owned A' });
        const b = await route(2, { url: 'https://continuity-fixture.invalid/B.mp4', title: 'Owned B' });
        const c = await route(2, { url: 'https://continuity-fixture.invalid/C.mp4' });
        const d = await route(2, { url: 'https://continuity-fixture.invalid/C.mp4', behaviorHints: { proxyHeaders: { request: { 'X-Owned-Source': 'second' } } } });
        const e = { ...d, streamTransportUrl: 'https://second-provider.invalid/manifest.json' };
        await h.transport.dispatch({ action: 'Load', args: { model: 'Player', args: args(a) } }, 'player');
        const until = Date.now() + 5000;
        do { initialModel = await raw(); if (initialModel.metaItem?.type === 'Ready') break; await new Promise(resolve => setTimeout(resolve, 20)); } while (Date.now() < until);
        assert.equal(initialModel.metaItem?.type, 'Ready');
        const actualModelState = loadActual(path.join(frontend, 'src/common/useModelState.js'), {
            react, 'stremio/core': { useCore: () => core },
            'stremio/common/CoreSuspender': { useCoreSuspender: () => ({ getState: () => initialModel }) },
            'stremio/common/useRouteFocused': { useRouteActive: () => true },
        });
        usePlayer = loadActual(filename, {
            react, 'stremio/core': { useCore: () => core },
            'stremio/common': { useModelState: actualModelState, useCoreSuspender: () => ({ decodeStream: value => decoded.get(value) ?? null }) },
        });
        video = createVideo(); videoState = video.flush();
        await render(a);
        loadVideo(returned[0], 10000);
        record('valid A clock before transition', await render(a), true);
        const aOwner = returned[0].selected;
        clock(15000);
        record('actual useModelState Load B precedes progress while rendered model remains A', await render(b), false);
        await refresh();
        await render(b);
        loadVideo(returned[0], 2000);
        record('valid B clock after actual model refresh', await render(b), true);
        const bOwner = returned[0].selected;
        await refresh();
        const stable = await render({ ...b });
        record('ordinary model progress and equivalent params preserve loaded owner', stable, false, stable.player.selected === bOwner && stable.loadCalls === 0,
            { sameOwner: stable.player.selected === bOwner });
        clock(3000);
        record('same episode alternate URL rejects old clock during model lag', await render(c), false);
        await refresh(); await render(c); loadVideo(returned[0], 4000);
        record('valid alternate source clock after refresh', await render(c), true);
        clock(4500);
        record('same URL changed headers rejects old clock during model lag', await render(d), false);
        await refresh(); await render(d); loadVideo(returned[0], 5000);
        record('valid same-URL new-header source clock', await render(d), true);
        clock(5500);
        record('same canonical stream different provider request rejects old clock', await render(e), false);
        await refresh(); await render(e); loadVideo(returned[0], 6000);
        record('valid current provider source clock', await render(e), true);
        // Restore A, then skip applying B's model so the reducer retains A exactly.
        await render(a); await refresh(); await render(a); loadVideo(returned[0], 7000);
        record('valid A source before ABA sequence', await render(a), true);
        const firstA = returned[0].selected;
        clock(7500); await render(b);
        clock(8000); const revisited = await render(a);
        record('A1 to B to A2 rejects A1 clock even when reducer retained A', revisited, false, revisited.player.selected !== firstA,
            { freshOwnerOnRevisit: revisited.player.selected !== firstA, initialOwnerAlsoDistinct: revisited.player.selected !== aOwner });
        loadVideo(revisited.player, 9000);
        record('revisited A2 valid newly loaded clock persists', await render(a), true);
        const secondA = returned[0].selected;
        await refresh(); const refreshedA = await render(a);
        record('late model refresh preserves the new A2 owner', refreshedA, false, refreshedA.player.selected === secondA,
            { sameOwner: refreshedA.player.selected === secondA });
        clock(9500);
        record('Unload masks old source while model is stale', await render({ ...a, stream: undefined }), false);
        const local = await route(1, { url: 'https://continuity-fixture.invalid/local.mp4' },
            { type: undefined, id: undefined, videoId: undefined, streamTransportUrl: undefined, metaTransportUrl: undefined });
        await render(local); await refresh(); await render(local); loadVideo(returned[0], 1000);
        record('valid local stream with null requests still reports', await render(local), true);
        return { label, file: filename, sourceSha256: crypto.createHash('sha256').update(fs.readFileSync(filename)).digest('hex'),
            passed: records.filter(x => x.pass).length, total: records.length, records,
            actualUseModelState: true, interceptedRequests: h.blocked, warnings: h.errors };
    } finally {
        slots.forEach(slot => slot.cleanup?.());
        for (const held of heldReads.splice(0)) held.actual.then(held.resolve, held.reject);
        await Promise.all(dispatchPromises.splice(0));
        video?.unmount(); await h.close();
    }
}
test('player request generation rejects stale clocks before asynchronous model refresh', async (t) => {
    const result = await scenario('current source', sourceUsePlayer);
    assert.equal(result.actualUseModelState, true);
    assert.equal(result.total, 16);
    assert.deepEqual(result.warnings, []);
    for (const item of result.records) {
        await t.test(item.name, () => assert.equal(item.pass, true, JSON.stringify(item)));
    }
});
