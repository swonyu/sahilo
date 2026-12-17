const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const filename = path.resolve(__dirname, '../src/routes/Player/SubtitlesMenu/SubtitlesMenu.js');
const languageButtons = new Map();
const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2020 } }).outputText;
const moduleResult = { exports: {} };
vm.runInNewContext(source, { module: moduleResult, require(name) {
    if (name === 'stremio/common') return { languages: { find: () => undefined, label: (code) => ({ ara: 'Arabic', eng: 'English' }[code] || code) } };
    if (name === 'stremio/common/CONSTANTS') return require('../src/common/CONSTANTS');
    if (name === 'stremio/components') return { Button: ({ children, ...props }) => {
        languageButtons.set(props['data-lang'], props.onClick);
        return React.createElement('div', props, children);
    } };
    if (name === '../SubtitleLinePreview') return () => null; // Preview behavior has its own component test.
    if (name === './styles') return new Proxy({}, { get: (_, key) => key });
    if (name === './Stepper') return { default: () => null };
    if (name === './SubtitleVariant') return { default: ({ track, selected }) => React.createElement('button', { 'aria-pressed': selected }, track.label) };
    if (name === 'i18next') return { t: value => value };
    if (name === '../subtitleDelay') {
        const loaded = { exports: {} }; const output = ts.transpileModule(fs.readFileSync(path.resolve(path.dirname(filename), name + '.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
        vm.runInNewContext(output, { module: loaded, exports: loaded.exports, require }); return loaded.exports;
    }
    if (name.startsWith('.')) return require(path.resolve(path.dirname(filename), name));
    return require(name);
} });
function markup(language, state, props = {}) {
    languageButtons.clear();
    return renderToStaticMarkup(React.createElement(moduleResult.exports, { interfaceLanguage: language, extraSubtitlesTracks: [], subtitlesTracks: [], selectedSubtitlesTrackId: null, selectedExtraSubtitlesTrackId: null, extraSubtitlesLoadState: state, onRetryExtraSubtitles() {}, ...props }));
}
test('English safe loading state is announced without Retry or provider URLs', () => {
    const html = markup('en', { id: 'https://private.invalid/?secret=signed', status: 'loading', reason: null, previousActive: true });
    assert.match(html, /role="status" aria-live="polite"/); assert.match(html, /Loading subtitles/); assert.match(html, /Previous subtitles remain active/); assert.doesNotMatch(html, /Retry|private.invalid|signed/);
});
test('failed state uses a native keyboard-accessible retry button and truthful preservation text', () => {
    const html = markup('en', { id: 'A', status: 'failed', reason: 'timeout', previousActive: false });
    assert.match(html, /<button type="button"[^>]*aria-label="Retry loading subtitles"/); assert.match(html, /Subtitle loading timed out/); assert.doesNotMatch(html, /Previous subtitles remain active/);
});
test('legacy Arabic UI preference retains English safe reason and accessible retry label', () => {
    const html = markup('ar-SA', { id: 'A', status: 'failed', reason: 'too-large', previousActive: true });
    assert.match(html, /dir="ltr"/); assert.match(html, /2 MiB/); assert.match(html, /Previous subtitles remain active/); assert.match(html, /aria-label="Retry loading subtitles"/);
});
test('cleared session state has no stale status or retry', () => { const html = markup('en', null); assert.doesNotMatch(html, /role="status"|Retry loading/); });

for (const status of ['loading', 'failed']) for (const previousActive of [false, true]) test(`Arabic variants stay reachable while a first Arabic choice is ${status} with previous captions ${previousActive ? 'on' : 'off'}`, () => {
    const html = markup('en', { id: 'A', status, reason: 'invalid', previousActive }, {
        subtitlesTracks: previousActive ? [{ id: 'E', lang: 'eng', label: 'Active English', origin: 'EMBEDDED', embedded: true }] : [],
        selectedSubtitlesTrackId: previousActive ? 'E' : null,
        extraSubtitlesTracks: [
            { id: 'A', lang: 'ar-SA', label: 'First Arabic', origin: 'FIXTURE' },
            { id: 'B', lang: 'ar_EG', label: 'Alternate Arabic', origin: 'FIXTURE' },
        ],
    });
    assert.match(html, /data-lang="ara" aria-pressed="false"/);
    assert.match(html, /aria-pressed="false">Alternate Arabic/);
    if (previousActive) assert.doesNotMatch(html, /<button[^>]+>Active English/);
});

test('clicking the active Arabic language keeps its manually chosen variant; Off dispatches once', () => {
    const selections = [];
    markup('en', null, {
        selectedExtraSubtitlesTrackId: 'B',
        extraSubtitlesTracks: [
            { id: 'A', lang: 'ar-SA', label: 'First Arabic', origin: 'FIXTURE' },
            { id: 'B', lang: 'ar_EG', label: 'Active Arabic', origin: 'FIXTURE' },
        ],
        onSubtitlesTrackSelected: (track) => selections.push(track?.id || null),
        onExtraSubtitlesTrackSelected: (track) => selections.push(track?.id || null),
    });
    languageButtons.get('ara')({ currentTarget: { dataset: { lang: 'ara' } } });
    assert.deepEqual(selections, []);
    languageButtons.get(undefined)({ currentTarget: { dataset: {} } });
    assert.deepEqual(selections, [null]);
});
