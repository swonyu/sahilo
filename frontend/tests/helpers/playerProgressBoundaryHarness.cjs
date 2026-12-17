// Real Player hooks and installed fixture core; controlled commits, no browser scheduling claim.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');

const root = path.resolve(__dirname, '../../..');
const req = createRequire(path.join(root, 'frontend/package.json'));
const ts = req('typescript');
const { createSettingsCore } = req(path.join(root, 'frontend/tests/helpers/settingsCoreHarness.cjs'));
const plain = value => JSON.parse(JSON.stringify(value));
const hash = value => createHash('sha256').update(value).digest('hex');
const usePlayerFile = path.join(root, 'frontend/src/routes/Player/usePlayer.js');
const playerFile = path.join(root, 'frontend/src/routes/Player/Player.js');

function loadCommonJS(filename, requireFn = createRequire(filename), source = fs.readFileSync(filename, 'utf8')) {
    const module = { exports: {} };
    // Keep real core objects and hook-created action objects in the same realm,
    // as in the app; fast-equals deliberately checks object constructors.
    const wrapper = vm.runInThisContext('(function (module, exports, require, __dirname) {\n' + source + '\n})', { filename });
    wrapper(module, module.exports, requireFn, path.dirname(filename));
    return module.exports;
}
const videoFile = path.join(root, 'frontend/tests/videoSelectionOwnership.test.cjs');
const videoRequire = createRequire(videoFile);
const createVideo = loadCommonJS(videoFile, name => name === 'node:test' ? () => {} : videoRequire(name),
    fs.readFileSync(videoFile, 'utf8') + '\nmodule.exports = { harness };\n').harness;

function progressEffect() {
    const text = fs.readFileSync(playerFile, 'utf8');
    const ast = ts.createSourceFile(playerFile, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JSX);
    const found = [];
    (function visit(node) {
        if (ts.isCallExpression(node) && node.expression.getText(ast) === 'React.useEffect'
            && node.arguments[0]?.getText(ast).includes('timeChanged(video.state.time, video.state.duration, video.state.manifest?.name)')) {
            found.push(node.getText(ast));
        }
        ts.forEachChild(node, visit);
    })(ast);
    assert.equal(found.length, 1);
    return found[0];
}

function createProgressHookHost(coreFixture, initial) {
    let slots = [], cursor = 0, layout = [], passive = [], stateCommits = [];
    let phase = 'setup', renderedModel;
    const pending = [], actions = [], modelEvents = new EventEmitter();
    const streams = new Map();
    const routes = new Map();
    const equal = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
    const track = promise => { pending.push(promise); return promise; };
    const core = {
        transport: {
            dispatch(action, model) {
                actions.push({ phase, action: plain(action), model });
                return track(coreFixture.transport.dispatch(action, model));
            },
            getState(model) { return track(coreFixture.transport.getState(model)); },
        },
        on: (name, fn) => modelEvents.on(name, fn),
        off: (name, fn) => modelEvents.off(name, fn),
    };
    function effect(kind, fn, deps) {
        const index = cursor++, prior = slots[index];
        if (prior && equal(prior.deps, deps)) return;
        const slot = slots[index] = { kind, deps, cleanup: prior?.cleanup };
        (kind === 'layout' ? layout : passive).push(() => {
            prior?.cleanup?.();
            slot.cleanup = fn();
        });
    }
    const react = {
        useRef(value) { const index = cursor++; return slots[index] ??= { kind: 'ref', current: value }; },
        useMemo(fn, deps) {
            const index = cursor++;
            if (!slots[index] || !equal(slots[index].deps, deps)) slots[index] = { kind: 'memo', deps, value: fn() };
            return slots[index].value;
        },
        useCallback(fn, deps) { return react.useMemo(() => fn, deps); },
        useReducer(reducer, arg, init) {
            const index = cursor++, prior = slots[index] ?? { kind: 'state', value: init ? init(arg) : arg, queue: [] };
            const count = prior.queue.length;
            const value = prior.queue.slice(0, count).reduce(reducer, prior.value);
            slots[index] = { ...prior, value };
            stateCommits.push(() => prior.queue.splice(0, count));
            return [value, update => prior.queue.push(update)];
        },
        useEffect(fn, deps) { effect('passive', fn, deps); },
        useLayoutEffect(fn, deps) { effect('layout', fn, deps); },
    };
    const suspender = { getState: () => initial, decodeStream: key => streams.get(key) ?? null };
    const useModelStateFile = path.join(root, 'frontend/src/common/useModelState.js');
    const useModelState = loadCommonJS(useModelStateFile, name => {
        if (name === 'react') return react;
        if (name === 'stremio/core') return { useCore: () => core };
        if (name === 'stremio/common/CoreSuspender') return { useCoreSuspender: () => suspender };
        if (name === 'stremio/common/useRouteFocused') return { useRouteActive: () => true };
        return req(name);
    });
    const usePlayer = loadCommonJS(usePlayerFile, name => {
        if (name === 'react') return react;
        if (name === 'stremio/core') return { useCore: () => core };
        if (name === 'stremio/common') return {
            useModelState(args) { renderedModel = useModelState(args); return renderedModel; },
            useCoreSuspender: () => suspender,
        };
        return req(name);
    });
    const effectSource = progressEffect();
    return {
        actions,
        label(value) { phase = value; },
        async route(episode, source = 1) {
            const input = { url: 'https://continuity-fixture.invalid/episode-' + episode + '-source-' + source + '.mp4',
                description: 'Owned episode ' + episode };
            const key = await coreFixture.transport.encodeStream(input);
            if (!streams.has(key)) streams.set(key, await coreFixture.transport.decodeStream(key));
            return { stream: key, streamTransportUrl: 'https://continuity-fixture.invalid/manifest.json',
                metaTransportUrl: 'https://continuity-fixture.invalid/manifest.json',
                type: 'series', id: 'qa-continuity', videoId: 'qa-continuity:1:' + episode };
        },
        async routeFromSelected(selected) {
            if (selected === null) return unloadedRoute;
            const stream = await coreFixture.transport.encodeStream(selected.stream);
            if (!streams.has(stream)) streams.set(stream, await coreFixture.transport.decodeStream(stream));
            const params = { stream, streamTransportUrl: selected.streamRequest?.base,
                metaTransportUrl: selected.metaRequest?.base, type: selected.streamRequest?.path?.type,
                id: selected.metaRequest?.path?.id, videoId: selected.streamRequest?.path?.id };
            const key = JSON.stringify(params);
            if (!routes.has(key)) routes.set(key, params);
            return routes.get(key);
        },
        render(params, state, commit = true, includeProgress = true) {
            const before = slots.slice();
            cursor = 0; layout = []; passive = []; stateCommits = [];
            const result = usePlayer(params);
            if (includeProgress) vm.runInNewContext(effectSource, { React: react, player: result[0], video: { state },
                seeking: false, shouldReportTime: stableReportTime, timeChanged: result[3] });
            if (commit) {
                stateCommits.forEach(fn => fn());
                layout.forEach(fn => fn());
                // Real hook registration order: useModelState Load is earlier
                // than Player's captured progress effect. No await between them.
                passive.forEach(fn => fn());
            } else slots = before;
            return { player: result[0], rawPlayer: renderedModel, timeChanged: result[3] };
        },
        async settle() {
            while (pending.length) await Promise.all(pending.splice(0));
            await Promise.resolve();
        },
        async publish() {
            modelEvents.emit('state', ['player']);
            await this.settle();
        },
        unmount() { for (const slot of slots) slot?.cleanup?.(); slots = []; },
    };
}
const stableReportTime = () => true;
const unloadedRoute = Object.freeze({ stream: '' });
const timeActions = actions => actions.filter(item => item.action.action === 'Player' && item.action.args?.action === 'TimeChanged');

async function runProgressBoundaryScenario() {
    const source = fs.readFileSync(usePlayerFile, 'utf8');
    const core = await createSettingsCore({ workerFile: path.join(__dirname, 'playerProgressCoreWorker.cjs') });
    const video = createVideo();
    const cases = [];
    const current = () => core.transport.getState('player');
    async function waitReady(id) {
        const end = Date.now() + 5000;
        while (Date.now() < end) {
            const state = await current();
            if (state.selected?.streamRequest?.path?.id === id && state.metaItem?.type === 'Ready') return state;
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        throw Error('Owned metadata did not become Ready');
    }
    let host;
    try {
        host = createProgressHookHost(core, await current());
        // Keep fixture bridge requests bounded under Node's test-worker transport.
        const a = await host.route(1), b = await host.route(2);
        const c = await host.route(2, 2), aborted = await host.route(3);
        const snapshot = () => ({ ...video.flush(), manifest: { name: 'HTMLVideo' } });
        const loadVideo = (owner, time) => {
            video.controller.load({ stream: owner.stream }, {}, owner);
            video.engine.emit('propChanged', 'duration', 30000);
            video.engine.emit('propChanged', 'time', time);
            return snapshot();
        };
        async function record(name, action, accepted, expectedVideo, expectedTime) {
            host.label(name);
            const start = host.actions.length, before = plain((await current()).libraryItem);
            const result = action();
            await host.settle();
            const state = await current(), emitted = timeActions(host.actions.slice(start));
            const after = plain(state.libraryItem);
            const loadsSource = host.actions.slice(start).some(item => item.action.action === 'Load');
            // Load itself may replace the model's library snapshot. Reject the
            // stale clock, while allowing that legitimate core Load transition.
            const pass = accepted ? emitted.length === 1 && after?.state.video_id === expectedVideo && after?.state.timeOffset === expectedTime
                : emitted.length === 0 && (loadsSource ? after?.state.timeOffset !== expectedTime
                    : JSON.stringify(before) === JSON.stringify(after));
            cases.push({ name, accepted, pass, timeDispatches: emitted.length,
                actionOrder: host.actions.slice(start).map(item => item.action.action === 'Player' ? item.action.args.action : item.action.action),
                before, after });
            return result;
        }
        host.render(a, snapshot());
        await host.settle(); await waitReady(a.videoId); await host.publish();
        let viewA = host.render(a, snapshot());
        const aState = loadVideo(viewA.player.selected, 10000);
        viewA = await record('current A progress', () => host.render(a, aState), true, a.videoId, 10000);
        video.engine.emit('propChanged', 'time', 15000);
        const lateA = snapshot();
        const capturedB = await record('same effect flush Load B precedes captured A progress',
            () => host.render(b, lateA), false, undefined, 15000);
        assert.equal(capturedB.rawPlayer.selected, viewA.rawPlayer.selected, 'B route still has raw model A before refresh');
        assert.equal(lateA.streamSelection, viewA.player.selected, 'the pending clock still belongs to the A media owner');
        await record('retained A callback after committed B route', () => viewA.timeChanged(16000, 30000, 'HTMLVideo'), false);
        await waitReady(b.videoId); await host.publish();
        let viewB = host.render(b, lateA);
        await host.settle();
        const bState = loadVideo(viewB.player.selected, 2000);
        viewB = await record('current B progress', () => host.render(b, bState), true, b.videoId, 2000);
        const speculative = host.render(aborted, { ...bState, time: 2300 }, false);
        await record('aborted route leaves retained B owner valid', () => viewB.timeChanged(2500, 30000, 'HTMLVideo'), true, b.videoId, 2500);
        await record('callback from an aborted render cannot report', () => speculative.timeChanged(2600, 30000, 'HTMLVideo'), false);
        const sameEpisode = await record('same episode source replacement invalidates captured prior source',
            () => host.render(c, { ...bState, time: 3000 }), false, undefined, 3000);
        assert.equal(sameEpisode.rawPlayer.selected, viewB.rawPlayer.selected);
        await record('retained B callback after same episode source replacement', () => viewB.timeChanged(3200, 30000, 'HTMLVideo'), false);
        await waitReady(c.videoId); await host.publish();
        let viewC = host.render(c, bState);
        await host.settle();
        viewC = await record('current replacement source can report zero',
            () => host.render(c, loadVideo(viewC.player.selected, 0)), true, c.videoId, 0);
        host.unmount(); await host.settle();
        const loadA = host.actions.find(item => item.action.action === 'Load').action;
        await core.transport.dispatch(loadA, 'player'); await waitReady(a.videoId);
        await record('unmounted callback cannot write to a later player instance',
            () => viewC.timeChanged(5000, 30000, 'HTMLVideo'), false);
        return { sourceHashes: {
            usePlayer: hash(source), Player: hash(fs.readFileSync(playerFile)),
            useModelState: hash(fs.readFileSync(path.join(root, 'frontend/src/common/useModelState.js'))),
            useVideo: hash(fs.readFileSync(path.join(root, 'frontend/src/routes/Player/useVideo.js'))),
        }, cases, passed: cases.filter(item => item.pass).length, total: cases.length,
        warnings: core.errors,
        evidenceClass: 'Actual usePlayer/useModelState/useVideo/Player effect and installed core; controlled React hook commits and fixture media engine. Same-turn passive-effect action order is exercised; no browser scheduler frequency claim.' };
    } finally {
        host?.unmount();
        if (host) await host.settle();
        video.unmount(); await core.close();
    }
}

module.exports = { createProgressHookHost, runProgressBoundaryScenario };
