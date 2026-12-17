// Actual useVideo state, Player effect, usePlayer,
// transport, and installed WASM core. No network, account storage, or server.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const assert = require('node:assert/strict'), crypto = require('node:crypto');
const { createRequire } = require('node:module');
const test = require('node:test');
const root = path.resolve(__dirname, '../..');
const frontendRequire = createRequire(path.join(root, 'frontend/package.json'));
const ts = frontendRequire('typescript');
const sourcePlayer = path.join(root, 'frontend/src/routes/Player/Player.js');
const readModule = (filename, additions = {}, transform = x => x) => {
    const module = { exports: {} };
    vm.runInNewContext(transform(fs.readFileSync(filename, 'utf8')), {
        module, exports: module.exports, require: createRequire(filename), __dirname: path.dirname(filename),
        console, URL, setTimeout, clearTimeout, AbortController, structuredClone, ...additions
    }, { filename });
    return module.exports;
};
const helperFile = path.join(root, 'frontend/tests/helpers/settingsCoreHarness.cjs');
const coreHelper = require(helperFile);
const { createProgressHookHost } = require('./helpers/playerProgressBoundaryHarness.cjs');
const videoTestFile = path.join(root, 'frontend/tests/videoSelectionOwnership.test.cjs');
const videoTestRequire = createRequire(videoTestFile);
const skipTestsRequire = name => name === 'node:test' ? () => {} : videoTestRequire(name);
skipTestsRequire.resolve = videoTestRequire.resolve;
const { harness: createVideo } = readModule(videoTestFile, { require: skipTestsRequire }, text => text + '\nmodule.exports = { harness };\n');
const plain = value => JSON.parse(JSON.stringify(value));
function extractEffect(filename) {
    const text = fs.readFileSync(filename, 'utf8');
    const ast = ts.createSourceFile(filename, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JSX);
    const found = [];
    (function visit(node) {
        if (ts.isCallExpression(node) && node.expression.getText(ast) === 'React.useEffect'
            && node.arguments[0]?.getText(ast).includes('timeChanged(video.state.time, video.state.duration, video.state.manifest?.name)')) found.push(node.getText(ast));
        ts.forEachChild(node, visit);
    })(ast);
    assert.equal(found.length, 1);
    return found[0];
}
function args(episode, source = 1) {
    const videoId = 'qa-continuity:1:' + episode;
    return { stream: { url: 'https://continuity-fixture.invalid/episode-' + episode + '-source-' + source + '.mp4', title: 'Owned episode ' + episode },
        streamRequest: { base: 'https://continuity-fixture.invalid/manifest.json', path: { resource: 'stream', type: 'series', id: videoId, extra: [] } },
        metaRequest: { base: 'https://continuity-fixture.invalid/manifest.json', path: { resource: 'meta', type: 'series', id: 'qa-continuity', extra: [] } },
        subtitlesPath: { resource: 'subtitles', type: 'series', id: videoId, extra: [] } };
}
async function scenario(label, filename) {
    const core = await coreHelper.createSettingsCore({ workerFile: path.join(__dirname, 'helpers/continuityCoreWorker.cjs') }), video = createVideo();
    const effect = extractEffect(filename), events = [];
    const current = () => core.transport.getState('player');
    const progressHost = createProgressHookHost(core, await current());
    async function currentTimeReporter() {
        // Establish the real committed usePlayer callback for the current core
        // source. The seven assertions below still vary the captured media owner.
        const route = await progressHost.routeFromSelected((await current()).selected);
        progressHost.render(route, {}, true, false);
        await progressHost.settle();
        await progressHost.publish();
        const { timeChanged } = progressHost.render(route, {}, true, false);
        await progressHost.settle();
        return timeChanged;
    }
    async function load(episode, source = 1) {
        await core.transport.dispatch({ action: 'Load', args: { model: 'Player', args: args(episode, source) } }, 'player');
        const until = Date.now() + 5000;
        while (Date.now() < until) {
            const p = await current();
            if (p.selected?.streamRequest?.path?.id === 'qa-continuity:1:' + episode && p.metaItem?.type === 'Ready') return p;
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        throw Error('Owned metadata did not become Ready');
    }
    function loadVideo(player, time) {
        video.controller.load({ stream: player.selected.stream }, {}, player.selected);
        video.engine.emit('propChanged', 'duration', 30000);
        video.engine.emit('propChanged', 'time', time);
        return { ...video.flush(), manifest: { name: 'HTMLVideo' } };
    }
    async function report(name, player, state, accepted, beforeEffect = () => {}) {
        const timeChanged = await currentTimeReporter();
        const before = plain((await current()).libraryItem), oldCount = progressHost.actions.length, callbacks = [];
        vm.runInNewContext(effect, { React: { useEffect: fn => callbacks.push(fn) }, player, video: { state },
            seeking: false, shouldReportTime: () => true, timeChanged });
        assert.equal(callbacks.length, 1);
        // The load/unload effect precedes the periodic report effect in Player;
        // its queued state updates cannot alter this already captured render.
        beforeEffect();
        callbacks[0]();
        await progressHost.settle();
        const after = plain((await current()).libraryItem), dispatched = progressHost.actions.length - oldCount;
        const pass = accepted ? dispatched === 1 && after?.state.video_id === player.selected.streamRequest.path.id && after?.state.timeOffset === state.time
            : dispatched === 0 && JSON.stringify(after) === JSON.stringify(before);
        events.push({ name, accepted, mediaOwnerId: state.streamSelection?.streamRequest?.path?.id ?? null,
            selectedId: player.selected?.streamRequest?.path?.id ?? null, ownershipMatches: state.streamSelection === player.selected,
            reportedTime: state.time, dispatched, before, after, pass });
    }
    try {
        const a = await load(1), aState = loadVideo(a, 10000);
        await report('current episode A progress persists', a, aState, true);
        video.engine.emit('propChanged', 'time', 15000); // pending React updater from A
        const b = await load(2), queuedA = { ...video.flush(), manifest: { name: 'HTMLVideo' } };
        await report('queued A clock is rejected after core selects B', b, queuedA, false, () => video.controller.unload());
        const bState = loadVideo(b, 2000);
        await report('current episode B progress persists', b, bState, true);
        video.controller.unload();
        video.engine.emit('propChanged', 'time', 16000);
        const unowned = { ...video.flush(), manifest: { name: 'HTMLVideo' } };
        await report('unowned engine clock is rejected', b, unowned, false);
        const second = await load(2, 2);
        await report('same episode different source rejects old source clock', second, bState, false);
        const secondState = loadVideo(second, 0);
        await report('current source can legitimately report zero', second, secondState, true);
        await core.transport.dispatch({ action: 'Unload' }, 'player');
        const unloadedPlayer = await current();
        video.controller.unload();
        const unloadedVideo = { ...video.flush(), manifest: { name: 'HTMLVideo' } };
        await report('two null ownership values are rejected', unloadedPlayer, unloadedVideo, false);
        return { label, file: filename, sha256: crypto.createHash('sha256').update(fs.readFileSync(filename)).digest('hex'),
            passed: events.filter(x => x.pass).length, total: events.length, events,
            interceptedRequests: core.blocked, warnings: core.errors };
    } finally {
        video.unmount(); progressHost.unmount();
        await progressHost.settle(); await core.close();
    }
}
test('player periodic progress belongs to the exact selected episode and source', async () => {
    const result = await scenario('current source', sourcePlayer);
    assert.equal(result.total, 7);
    for (const event of result.events) assert.equal(event.pass, true, JSON.stringify(event));
    assert.deepEqual(result.warnings, []);
});
