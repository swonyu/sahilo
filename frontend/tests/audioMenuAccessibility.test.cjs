const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

function harness() {
    const captured = [];
    const react = {
        ...React,
        useCallback: callback => callback,
        createElement(type, props, ...children) {
            const element = React.createElement(type, props, ...children);
            captured.push(element);
            return element;
        },
    };
    const translate = (key, options) => (options?.defaultValue ?? key).replace('{{number}}', options?.number);
    const styles = new Proxy({}, { get: (_target, key) => key === '__esModule' ? false : key });
    function load(relative, dependencies) {
        const filename = path.join(__dirname, '../src', relative);
        const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename,
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
                jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
        const module = { exports: {} };
        vm.runInNewContext(source, { module, exports: module.exports, Intl, require: dependencies }, { filename });
        return module.exports;
    }
    const languages = load('common/languages.ts', require);
    const Button = load('components/Button/Button.tsx', name => ({
        react,
        'react-router-dom': { Link: 'a' },
        '../../router/toPath': { safeNavigationHref: href => href },
        classnames: require('classnames'),
        'use-long-press': { LongPressEventType: { Pointer: 'pointer' }, useLongPress: () => () => ({}) },
        './Button.less': styles,
    })[name]).default;
    const AudioMenu = load('routes/Player/AudioMenu/AudioMenu.tsx', name => ({
        react, classnames: require('classnames'), 'react-i18next': { useTranslation: () => ({ t: translate }) },
        'stremio/common': { languages }, 'stremio/components': { Button }, './AudioMenu.less': styles,
    })[name]).default;
    return {
        captured,
        render(audioTracks, selectedAudioTrackId = null, onAudioTrackSelected = () => {}) {
            captured.length = 0;
            return renderToStaticMarkup(React.createElement(AudioMenu, { className: 'menu',
                audioTracks, selectedAudioTrackId, onAudioTrackSelected }));
        },
    };
}

test('audio track choices expose the current selection to assistive technology', () => {
    const h = harness();
    h.render([{ id: 'main', lang: 'eng', label: 'Main' }, { id: 'commentary', lang: 'eng', label: 'Commentary' }], 'commentary');
    const choices = h.captured.filter(element => typeof element.type === 'string' && element.props['data-id']);
    assert.equal(choices.length, 2);
    assert.equal(choices.find(element => element.props['data-id'] === 'main').props['aria-pressed'], false);
    assert.equal(choices.find(element => element.props['data-id'] === 'commentary').props['aria-pressed'], true);
});

test('tracks without supplied language or labels retain distinct readable fallback names', () => {
    const h = harness();
    const html = h.render([{ id: 'first', lang: '', label: '' }, { id: 'second' }]);
    assert.match(html, /Audio track 1/);
    assert.match(html, /Audio track 2/);
    assert.doesNotMatch(html, />undefined<|>null</);
});

test('blank and undeclared language metadata does not masquerade as a known language', () => {
    const h = harness();
    for (const lang of [undefined, null, '', '  ', 'und', 'qxy-ZZ']) {
        const html = h.render([{ id: 'first', lang, label: ' ' }]);
        assert.match(html, /Audio track 1/, String(lang));
        assert.doesNotMatch(html, />qxy-ZZ<|>und<|>  </, String(lang));
    }
});

test('regional audio language tags are readable while provider labels remain intact', () => {
    const h = harness();
    for (const lang of ['en-US', 'EN_gb']) {
        const html = h.render([{ id: 'main', lang, label: 'Director commentary · 5.1' }]);
        assert.match(html, /English/);
        assert.match(html, /Director commentary · 5.1/);
    }
    const arabic = h.render([{ id: 'ar', lang: 'ar-SA', label: 'التعليق العربي' }]);
    assert.match(arabic, /العربية/);
    assert.match(arabic, /التعليق العربي/);
    assert.match(arabic, /dir="auto"/);
});

test('track labels cannot inject markup and selecting a choice preserves its exact ID', () => {
    const h = harness();
    const selected = [];
    const html = h.render([{ id: 'provider:audio/2', lang: 'eng', label: '<img onerror=bad>' }], null, id => selected.push(id));
    assert.match(html, /&lt;img onerror=bad&gt;/);
    const choice = h.captured.find(element => element.props['data-id'] === 'provider:audio/2');
    choice.props.onClick({ currentTarget: { getAttribute: name => name === 'data-id' ? 'provider:audio/2' : null } });
    assert.deepEqual(selected, ['provider:audio/2']);
});
