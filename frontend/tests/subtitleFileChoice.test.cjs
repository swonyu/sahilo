const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

function harness() {
    const captured = [], slots = [];
    let cursor = 0;
    const react = {
        ...React,
        useMemo: fn => fn(),
        useCallback: fn => fn,
        useRef(value) { return slots[cursor++] ??= { current: value }; },
        createElement(type, props, ...children) {
            const element = React.createElement(type, props, ...children);
            captured.push(element);
            return element;
        },
    };
    const relative = 'src/routes/Player/SubtitlesMenu/SubtitlesMenu.js';
    const filename = path.resolve(__dirname, '..', relative);
    const source = fs.readFileSync(filename, 'utf8');
    const compiled = ts.transpileModule(source, { fileName: filename,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(compiled, { module, require(name) {
        if (name === 'react') return react;
        if (name === '../SubtitleLinePreview') return () => null; // Preview behavior is covered separately.
        if (name === 'stremio/common') return { languages: { find: () => undefined, label: code => code } };
        if (name === 'stremio/common/CONSTANTS') return require('../src/common/CONSTANTS');
        if (name === 'stremio/components') return { Button: ({ children, ...props }) => React.createElement('div', props, children) };
        if (name === './styles') return new Proxy({}, { get: (_target, key) => key });
        if (name === './Stepper' || name === './SubtitleVariant') return { default: () => null };
        if (name === '../subtitleDelay') return { snapSubtitleDelay: value => value, SUBTITLES_DELAY_STEP_MS: 100 };
        if (name === 'i18next') return { t: (key, options) => options?.defaultValue ?? key };
        if (name.startsWith('.')) return require(path.resolve(path.dirname(filename), name));
        return require(name);
    } }, { filename });
    return {
        captured,
        render(props = {}) {
            captured.length = 0; cursor = 0;
            return renderToStaticMarkup(React.createElement(module.exports, { subtitlesTracks: [], extraSubtitlesTracks: [],
                selectedSubtitlesTrackId: null, selectedExtraSubtitlesTrackId: null, extraSubtitlesDelay: null, ...props }));
        },
        input() { return captured.find(element => element.type === 'input' && element.props.type === 'file'); },
        button() { return captured.find(element => element.type === 'button' && element.props.children === 'Choose subtitle file'); },
    };
}

test('a supported empty subtitle source offers a keyboard-operable local file choice with honest limits', () => {
    const h = harness();
    const html = h.render({ onLocalSubtitleFileSelected() {} });
    assert.match(html, /<button type="button">Choose subtitle file<\/button>/);
    assert.match(html, /No subtitle tracks were supplied/);
    assert.match(html, /SRT or WebVTT/);
    assert.match(html, /2 MiB/);
    assert.equal(h.input().props.accept, '.srt,.vtt,application/x-subrip,text/vtt');
});

test('an unsupported engine is not offered a local file action', () => {
    const h = harness(); h.render();
    assert.equal(h.input(), undefined);
    assert.equal(h.button(), undefined);
});

test('the native chooser retains the opening source callback after later props replace it', () => {
    const h = harness(), calls = [];
    h.render({ onLocalSubtitleFileSelected: file => calls.push(['opening-source', file]) });
    let opened = 0;
    h.input().ref.current = { click: () => opened++ };
    h.button().props.onClick();
    assert.equal(opened, 1);
    h.render({ onLocalSubtitleFileSelected: file => calls.push(['replacement-source', file]) });
    const file = { name: 'captions.srt' };
    const input = { files: [file], value: 'captions.srt' };
    h.input().props.onChange({ currentTarget: input });
    assert.deepEqual(calls, [['opening-source', file]]);
    assert.equal(input.value, '');
});

test('cancelled and repeated same-file selections do not retain a prior chooser callback', () => {
    const h = harness(), calls = [];
    h.render({ onLocalSubtitleFileSelected: file => calls.push(file.name) });
    h.input().ref.current = { click() {} };
    h.button().props.onClick();
    h.input().props.onChange({ currentTarget: { files: [], value: '' } });
    assert.deepEqual(calls, []);
    const file = { name: 'same.vtt' };
    for (let i = 0; i < 2; i++) {
        h.button().props.onClick();
        const input = { files: [file], value: 'same.vtt' };
        h.input().props.onChange({ currentTarget: input });
        assert.equal(input.value, '');
    }
    assert.deepEqual(calls, ['same.vtt', 'same.vtt']);
});
