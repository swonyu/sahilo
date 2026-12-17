const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');
const source = fs.readFileSync(path.join(__dirname, '../src/core/Error/Error.tsx'), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true,
} }).outputText;

const render = (props) => {
    let button;
    const mocks = {
        'react': React,
        'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
        'stremio/components/Image': () => null,
        'stremio/components/Button': (value) => { button = value; return React.createElement('div', { role: value.role }, value.children); },
        './styles.less': {},
        '/assets/images/empty.png': 'empty.png',
    };
    const context = { exports: {}, require: (name) => mocks[name] };
    vm.runInNewContext(code, context);
    const html = renderToStaticMarkup(React.createElement(context.exports.default, { message: 'Configuration unavailable', ...props }));
    return { html, button };
};

test('setup retry is keyboard accessible and calls only the retry callback', () => {
    let retries = 0;
    const { html, button } = render({ onRetry: () => retries++ });
    assert.match(html, /Viewing setup unavailable/);
    assert.match(html, /role="button"/);
    assert.doesNotMatch(html, /CLEAR_DATA/);
    assert.equal(button['aria-disabled'], false);
    button.onClick();
    let prevented = false;
    button.onKeyDown({ key: ' ', preventDefault: () => { prevented = true; } });
    assert.equal(retries, 2);
    assert.equal(prevented, true);
});

test('pending setup announces busy state and rejects pointer and keyboard retries', () => {
    let retries = 0;
    const { html, button } = render({ onRetry: () => retries++, retrying: true });
    assert.match(html, /Loading your viewing setup/);
    assert.equal(button['aria-busy'], true);
    assert.equal(button['aria-disabled'], true);
    assert.equal(button.disabled, true);
    assert.equal(button.tabIndex, -1);
    assert.equal(button.onClick, undefined);
    button.onKeyDown({ key: ' ', preventDefault() {} });
    assert.equal(retries, 0);
});

test('existing native initialization error retains its original recovery control', () => {
    const { html, button } = render({});
    assert.match(html, /GENERIC_ERROR_MESSAGE/);
    assert.match(html, /CLEAR_DATA/);
    assert.equal(button['aria-busy'], undefined);
});
