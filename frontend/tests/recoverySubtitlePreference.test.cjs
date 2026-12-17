// Execute the actual Player recovery closures and subtitle lifecycle hook.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { webcrypto } = require('node:crypto');
const test = require('node:test');
const root = path.resolve(__dirname, '../..');
const req = createRequire(path.join(root, 'frontend/package.json'));
const ts = req('typescript');
const harnessFile = path.join(root, 'frontend/tests/subtitleSessionLifecycle.test.cjs');
const harnessSource = fs.readFileSync(harnessFile, 'utf8');
const prefixEnd = harnessSource.indexOf("\nfor (const action of ['embedded'");
assert.ok(prefixEnd > 0);
const fixtureModule = { exports: {} };
const fixtureWrapper = vm.runInThisContext('(function (exports, require, module, __filename, __dirname) {\n'
    + harnessSource.slice(0, prefixEnd) + '\nmodule.exports = { harness, track, subtitleSourceHandoff };\n})', { filename: harnessFile });
fixtureWrapper(fixtureModule.exports, createRequire(harnessFile), fixtureModule, harnessFile, path.dirname(harnessFile));
const { harness, track, subtitleSourceHandoff } = fixtureModule.exports;
const { recoverToSources, getShowSourcesPath } = req(path.join(root, 'frontend/src/routes/Player/playbackRecovery'));
const playerFile = path.join(root, 'frontend/src/routes/Player/Player.js');
const playerSource = fs.readFileSync(playerFile, 'utf8');
const ast = ts.createSourceFile(playerFile, playerSource, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JSX);
const initializers = {};
const recoveryCallbacks = [];
function walk(node) {
    if (ts.isVariableDeclaration(node) && ['recoverPlayback', 'showSources'].includes(node.name.getText(ast))) {
        initializers[node.name.getText(ast)] = node.initializer.getText(ast);
    }
    if (ts.isArrowFunction(node) && ts.isCallExpression(node.body) && node.body.expression.getText(ast) === 'recoverPlayback') {
        const location = ast.getLineAndCharacterOfPosition(node.getStart(ast));
        recoveryCallbacks.push({ line: location.line + 1, source: node.getText(ast) });
    }
    ts.forEachChild(node, walk);
}
walk(ast);
assert.ok(initializers.recoverPlayback && initializers.showSources);
const evidence = [];
function run(choice, action, options = {}) {
    const type = options.type || 'series';
    const scope = { accountId: 'fixture-account', type, titleId: 'title', videoId: type === 'movie' ? 'title' : 'title:1:1' };
    const sourcePath = '/detail/' + type + '/title/' + encodeURIComponent(scope.videoId);
    const old = harness();
    old.args.settings.subtitlesLanguage = 'eng';
    old.updateVideo({ selectedSubtitlesTrackId: 'arabic', subtitlesTracks: [track('arabic', 'ara'), track('english', 'eng')],
        extraSubtitlesTracks: [], time: 9000, duration: 30000, manifest: { name: 'HTMLVideo' } });
    const current = old.render({ full: true });
    old.clear();
    if (choice === 'off') current.subtitlesMenuProps.onSubtitlesTrackSelected(null);
    else current.subtitlesMenuProps.onSubtitlesTrackSelected(track('arabic', 'ara'));
    assert.deepEqual(JSON.parse(JSON.stringify(old.commands)), choice === 'off'
        ? [['setSubtitlesTrack', null], ['setExtraSubtitlesTrack', null]]
        : [['setSubtitlesTrack', 'arabic']], 'The manual choice must reach the actual subtitle setter.');
    const preference = current.getSubtitleSwitchPreference();
    assert.deepEqual(JSON.parse(JSON.stringify(preference)), choice === 'off' ? { mode: 'off' } : { mode: 'language', language: 'ara' });
    let suppliedToken;
    if (options.provided === 'valid') suppliedToken = subtitleSourceHandoff.start(scope, preference);
    else if (options.provided === 'foreign') suppliedToken = subtitleSourceHandoff.start({ ...scope, videoId: 'foreign:1:1' }, { mode: 'off' });
    if (options.boundary === 'unload') { old.updateVideo({ stream: null }); old.render(); }
    if (options.boundary === 'new-selection') { old.args.player.selected = { stream: { name: 'replacement owner' } }; old.render(); }
    const navigations = [], progress = [], calls = [];
    const env = {
        React: { useCallback: fn => fn }, sourceRecoveryPath: sourcePath, showSourcesPath: sourcePath,
        recoverToSources, getShowSourcesPath, type, id: scope.titleId, videoId: scope.videoId, navigate: (destination, options) => navigations.push({ destination, options }),
        goBack: () => calls.push('goBack'), managedSourcePreferences: false, preferenceKey: null,
        pauseForRecovery: value => calls.push(['pause', value]), setStreamGuideOpen: value => calls.push(['guide', value]),
        localStorage: { getItem: () => null, setItem() {} }, sessionStorage: { getItem: () => null, setItem() {} },
        CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options?.detail; } },
        window: { dispatchEvent() {} }, recovery: { lowerQuality: 720 },
        video: old.args.video, player: old.args.player, seeking: false, shouldReportTime: () => true,
        timeChanged: (...args) => progress.push(args), cancelIntroAutoSkip() {}, cancelKeyboardSeek() {},
        onPlayRequestedDebounced: { cancel() {} }, onPauseRequestedDebounced: { cancel() {} },
        getSubtitleSwitchPreference: current.getSubtitleSwitchPreference, subtitleSwitch: scope, subtitleSourceHandoff, crypto: webcrypto,
    };
    vm.createContext(env);
    env.recoverPlayback = vm.runInContext('(' + initializers.recoverPlayback + ')', env);
    if (action.kind === 'show') vm.runInContext('(' + initializers.showSources + ')', env)();
    else if (action.kind === 'quality') env.recoverPlayback(720, options.provided ? { streamioSubtitleSwitch: suppliedToken, retainedState: 'original route state' } : undefined);
    else vm.runInContext('(' + action.source + ')', env)();
    assert.equal(navigations.length, 1);
    const navigation = navigations[0];
    const actualToken = navigation.options.state?.streamioSubtitleSwitch;
    if (options.provided === 'valid') assert.equal(actualToken, suppliedToken, 'Do not replace a pending valid one-use token');
    if (options.provided === 'foreign') assert.notEqual(actualToken, suppliedToken, 'An unrelated video token must not be reused');
    if (options.provided) assert.equal(navigation.options.state.retainedState, 'original route state');
    if (options.boundary) assert.equal(actualToken, undefined, 'Do not capture a subtitle preference from an unloaded/mismatched owner');
    const next = harness();
    next.args.settings.subtitlesLanguage = 'eng';
    next.args.subtitleSwitch = { ...scope, token: navigation.options.state?.streamioSubtitleSwitch };
    next.updateVideo({ selectedSubtitlesTrackId: 'english', subtitlesTracks: [track('english', 'eng'), track('new-arabic', 'ara')],
        extraSubtitlesTracks: [] });
    const nextView = next.render({ full: true });
    const resultingPreference = nextView.getSubtitleSwitchPreference();
    if (actualToken) {
        assert.equal(subtitleSourceHandoff.matches(actualToken, scope), false, 'Destination consumed exactly once');
        assert.equal(subtitleSourceHandoff.consume(actualToken, scope), null);
    }
    evidence.push({ choice, action, options, navigation: { destination: navigation.destination, replace: navigation.options.replace,
        hasSubtitleHandoff: Boolean(navigation.options.state?.streamioSubtitleSwitch) },
        destinationCommands: JSON.parse(JSON.stringify(next.commands)), destinationPreference: JSON.parse(JSON.stringify(resultingPreference)),
        explicitTimeReports: progress, calls });
    old.unmount(); next.unmount();
}
const check = (choice, action, options = {}) => {
    run(choice, action, options);
    const result = evidence.at(-1);
    if (options.boundary) assert.equal(result.navigation.hasSubtitleHandoff, false);
    else {
        assert.equal(result.navigation.hasSubtitleHandoff, true);
        assert.deepEqual(result.destinationPreference, choice === 'off' ? { mode: 'off' } : { mode: 'language', language: 'ara' });
    }
};
for (const choice of ['off', 'arabic']) {
    test(`Show sources retains ${choice}`, () => check(choice, { kind: 'show' }));
    for (const callback of recoveryCallbacks) test(`direct recovery callback ${callback.line} retains ${choice}`, () => check(choice, { kind: 'callback', ...callback }));
    test(`quality recovery retains ${choice}`, () => check(choice, { kind: 'quality' }));
}
for (const type of ['movie', 'anime']) for (const choice of ['off', 'arabic']) test(`${type} recovery retains ${choice}`, () => check(choice, { kind: 'quality' }, { type }));
for (const provided of ['valid', 'foreign']) for (const choice of ['off', 'arabic']) test(`${provided} supplied token preserves ${choice} and other navigation state`, () => check(choice, { kind: 'quality' }, { provided }));
for (const boundary of ['unload', 'new-selection']) test(`${boundary} recovery cannot capture stale subtitle preference`, () => check('off', { kind: 'quality' }, { boundary }));
