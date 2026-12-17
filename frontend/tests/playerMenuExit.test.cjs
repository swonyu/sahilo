const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const playerFile = path.join(__dirname, '../src/routes/Player/Player.js');
const text = fs.readFileSync(playerFile, 'utf8');
const source = ts.createSourceFile(playerFile, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JSX);
const registrations = [];
(function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'useShortcut'
        && node.arguments[0]?.text === 'exit') registrations.push(node);
    ts.forEachChild(node, visit);
})(source);
assert.equal(registrations.length, 1);
const callback = registrations[0].arguments[1].getText(source);
function exitState(overrides = {}) {
    const calls = [];
    const environment = { React: { useCallback: fn => fn }, menusOpen: false, nextVideoPopupOpen: false,
        qualityWarning: false, settings: { escExitFullscreen: true }, fullscreen: false,
        closeMenus: () => calls.push('close'), onDismissNextVideoPopup: () => calls.push('dismiss-next'),
        goBack: () => calls.push('back'), ...overrides };
    vm.runInNewContext(callback, environment)();
    return calls;
}
for (const fullscreen of [false, true]) {
    test('Escape closes an open player menu without leaving playback; fullscreen=' + fullscreen, () => {
        assert.deepEqual(exitState({ menusOpen: true, fullscreen }), ['close']);
    });
}
test('Escape dismisses the next-episode popup instead of abandoning the current video', () => {
    assert.deepEqual(exitState({ menusOpen: true, nextVideoPopupOpen: true }), ['close', 'dismiss-next']);
});
test('Escape still leaves windowed playback when no overlay is open', () => {
    assert.deepEqual(exitState(), ['close', 'back']);
});
test('fullscreen first-Escape preference and explicit fullscreen exit behavior remain intact', () => {
    assert.deepEqual(exitState({ fullscreen: true }), ['close']);
    assert.deepEqual(exitState({ fullscreen: true, settings: { escExitFullscreen: false } }), ['close', 'back']);
});
test('Escape can still cancel a blocked-quality choice rather than hiding its guard', () => {
    assert.deepEqual(exitState({ menusOpen: true, qualityWarning: true }), ['close', 'back']);
});

test('episode drawer exposes a native named Close button and its real click handler', () => {
    const filename = path.join(__dirname, '../src/routes/Player/SideDrawer/SideDrawer.tsx');
    const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
    const captured = [];
    const react = { ...React, useMemo: fn => fn(), useCallback: fn => fn, useState: value => [value, () => {}], useRef: () => ({ current: null }),
        createElement(type, props, ...children) { const element = React.createElement(type, props, ...children); captured.push(element); return element; } };
    const nil = () => null;
    const pick = (_enabled, _program, meta, key) => meta?.[key] ?? null;
    const episodeSearch = { exports: {} };
    const searchFile = path.join(__dirname, '../src/common/episodeSearch.ts');
    const searchCode = ts.transpileModule(fs.readFileSync(searchFile, 'utf8'), { fileName: searchFile,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    vm.runInNewContext(searchCode, { module: episodeSearch, exports: episodeSearch.exports, require: name => {
        assert.equal(name, 'react'); return react;
    } }, { filename: searchFile });
    const deps = {
        react, 'react-i18next': { useTranslation: () => ({ t: (key, options) => key === 'BUTTON_CLOSE' ? 'Close' : options?.defaultValue ?? key }) },
        classnames: require('classnames'), '@stremio/stremio-icons/react': nil,
        'stremio/core': { useCore: () => ({ transport: { dispatch() {} } }) },
        'stremio/common': { CONSTANTS: { SHARE_LINK_CATEGORY: 'Share' } },
        'stremio/common/EPG': { useEpgNow: () => new Date(), getEpgValue: pick,
            getEpgTitle: (_a, _b, meta) => meta.name, getEpgDescription: (_a, _b, meta) => meta.description,
            getNonEmptyString: value => typeof value === 'string' && value.length ? value : null },
        'stremio/common/useSeasons': () => ({ selectedSeason: null, videos: [], options: [] }),
        'stremio/common/episodeSearch': episodeSearch.exports,
        'stremio/routes/Details/Videos/Search': nil,
        'stremio/components': { MetaPreview: nil, Video: nil },
        'stremio/components/SegmentedControl': nil, './SideDrawer.less': new Proxy({}, { get: (_target, key) => key }),
    };
    const module = { exports: {} };
    vm.runInNewContext(compiled, { module, exports: module.exports, require: name => {
        assert.ok(Object.hasOwn(deps, name), 'Unexpected drawer dependency: ' + name); return deps[name];
    } }, { filename });
    let closed = 0;
    const html = renderToStaticMarkup(React.createElement(module.exports.default, { seriesInfo: null, isEpg: false,
        selected: '', metaItem: { name: 'A series', description: 'Description', links: [], videos: [] }, closeSideDrawer: () => closed++ }));
    assert.match(html, /<button[^>]*type="button"[^>]*aria-label="Close"/);
    const close = captured.find(element => element.type === 'button' && element.props['aria-label'] === 'Close');
    assert.ok(close, 'The visible close affordance must be a keyboard-operable native button');
    close.props.onClick(); assert.equal(closed, 1);
});
