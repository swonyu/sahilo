const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const react = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    forwardRef: render => props => render(props, null),
    useCallback: callback => callback,
};
const styles = new Proxy({}, { get: (_, key) => key === '__esModule' ? false : key });
function load(relative, mocks) {
    const filename = path.resolve(__dirname, '../src/components', relative);
    const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename, compilerOptions: {
        module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true, target: ts.ScriptTarget.ES2022,
    } }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(source, { module, exports: module.exports, require(name) {
        if (name === 'react') return react;
        if (name.endsWith('.less')) return styles;
        if (Object.hasOwn(mocks, name)) return mocks[name];
        return require(name);
    } }, { filename });
    return module.exports.default;
}
// Execute the real shared Button as well: mocking it would miss duplicate Enter
// activation and its nativeEvent.buttonClickPrevented cancellation contract.
const Button = load('Button/Button.tsx', {
    'react-router-dom': { Link: 'link' },
    '../../router/toPath': { safeNavigationHref: href => href },
    'use-long-press': { LongPressEventType: { Pointer: 'pointer' }, useLongPress: () => () => ({}) },
});
const ToggleButton = load('ToggleButton/ToggleButton.tsx', {
    'stremio/components/Button': Button,
    '@stremio/stremio-icons/react': 'icon',
    'stremio/common/Tooltips': { Tooltip: 'tooltip' },
});
const Toggle = load('Toggle/Toggle.tsx', { 'stremio/components': { Button } });
const TextInput = load('TextInput/TextInput.tsx', {});
const render = props => {
    const toggle = ToggleButton(props);
    return toggle.type(toggle.props);
};
const key = (button, value, extra = {}) => {
    let prevented = false, clicks = 0;
    const event = { key: value, repeat: false, nativeEvent: {}, defaultPrevented: false,
        preventDefault() { prevented = true; this.defaultPrevented = true; },
        currentTarget: { click() { clicks++; button.props.onClick?.(); } }, ...extra };
    button.props.onKeyDown(event);
    return { prevented, clicks };
};

test('library and watched actions expose their accessible name, button role and pressed state through shared Button', () => {
    for (const variant of ['library', 'watched']) for (const on of [false, true]) {
        const label = variant === 'library' ? (on ? 'Remove from Library' : 'Add to Library') : (on ? 'Mark unwatched' : 'Mark watched');
        const button = render({ variant, on, label, onClick() {} });
        assert.equal(button.type, 'div');
        assert.equal(button.props.role, 'button');
        assert.equal(button.props['aria-label'], label);
        assert.equal(button.props['aria-pressed'], on);
        assert.equal(button.props['aria-disabled'], false);
        assert.equal(button.props.tabIndex, 0);
        assert.match(button.props.className, /toggle-button/);
        assert.match(button.props.className, /button-container/);
    }
});

test('Enter and Space each activate once, Space does not scroll or auto-repeat, unrelated keys do nothing', () => {
    let activations = 0;
    const button = render({ variant: 'library', on: false, label: 'Add to Library', onClick() { activations++; } });
    assert.deepEqual(key(button, 'Enter'), { prevented: true, clicks: 1 });
    assert.deepEqual(key(button, ' '), { prevented: true, clicks: 1 });
    assert.equal(activations, 2);
    assert.deepEqual(key(button, ' ', { repeat: true }), { prevented: true, clicks: 0 });
    assert.deepEqual(key(button, 'ArrowDown'), { prevented: false, clicks: 0 });
    assert.equal(activations, 2);
});

test('disabled toggles cannot activate by pointer, programmatic click, Enter or Space', () => {
    for (const variant of ['library', 'watched']) {
        const button = render({ variant, on: false, disabled: true, label: 'Unavailable action', onClick() { assert.fail('disabled action activated'); } });
        assert.equal(button.props['aria-disabled'], true);
        assert.equal(button.props.tabIndex, -1);
        assert.match(button.props.className, /disabled/);
        let prevented = false;
        button.props.onClick?.({ preventDefault() { prevented = true; }, stopPropagation() {} });
        assert.equal(prevented, true);
        assert.deepEqual(key(button, 'Enter'), { prevented: true, clicks: 0 });
        assert.deepEqual(key(button, ' '), { prevented: true, clicks: 0 });
    }
});

test('existing keyboard cancellation is respected for both activation keys', () => {
    const button = render({ variant: 'watched', on: true, label: 'Mark unwatched', onClick() { assert.fail('cancelled action activated'); } });
    for (const value of ['Enter', ' '])
        assert.deepEqual(key(button, value, { nativeEvent: { buttonClickPrevented: true } }), { prevented: true, clicks: 0 });
});

test('shared actions and Settings switches support one Enter/Space activation and expose semantics', () => {
    let activations = 0;
    for (const button of [Button({ children: 'Action', onClick: () => activations++ }),
        (() => { const toggle = Toggle({ checked: true, onClick: () => activations++ }); return toggle.type(toggle.props); })()]) {
        assert.ok(['button', 'switch'].includes(button.props.role));
        assert.deepEqual(key(button, 'Enter'), { prevented: true, clicks: 1 });
        assert.deepEqual(key(button, ' '), { prevented: true, clicks: 1 });
        assert.deepEqual(key(button, 'Enter', { repeat: true }), { prevented: true, clicks: 0 });
        assert.deepEqual(key(button, ' ', { repeat: true }), { prevented: true, clicks: 0 });
    }
    assert.equal(activations, 4);
});

test('disabled shared actions block keyboard, click and double-click without invoking consumer handlers', () => {
    for (const href of [undefined, '#/library', 'https://example.invalid/']) {
        const button = Button({ href, disabled: true, tabIndex: 0, children: 'Disabled',
            onClick: () => assert.fail('disabled click'), onDoubleClick: () => assert.fail('disabled double click'),
            onKeyDown: () => assert.fail('disabled key handler') });
        assert.equal(button.props.tabIndex, -1);
        assert.equal(button.props['aria-disabled'], true);
        assert.equal(button.props.onDoubleClick, undefined);
        let prevented = false;
        button.props.onClick({ preventDefault() { prevented = true; }, stopPropagation() {} });
        assert.equal(prevented, true);
        for (const value of ['Enter', ' ']) assert.deepEqual(key(button, value), { prevented: true, clicks: 0 });
    }
});

test('shared buttons respect caller cancellation and native link keyboard behavior', () => {
    const cancelled = Button({ children: 'Action', onKeyDown: event => event.preventDefault() });
    for (const value of ['Enter', ' ']) assert.deepEqual(key(cancelled, value), { prevented: true, clicks: 0 });
    for (const href of ['#/library', 'https://example.invalid/']) {
        const link = Button({ href, children: 'Link' });
        assert.equal(link.props.role, undefined);
        for (const value of ['Enter', ' ']) assert.deepEqual(key(link, value), { prevented: false, clicks: 0 });
    }
});

test('shared text inputs do not submit composing, cancelled or repeating Enter events', () => {
    let submissions = 0, keys = 0;
    const input = TextInput({ onSubmit: () => submissions++, onKeyDown: event => {
        keys++; if (event.cancel) event.preventDefault();
    } });
    const enter = extra => input.props.onKeyDown({ key: 'Enter', nativeEvent: {}, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; }, ...extra });
    enter({ nativeEvent: { isComposing: true } });
    enter({ nativeEvent: { keyCode: 229 } });
    enter({ cancel: true });
    enter({ repeat: true });
    assert.equal(submissions, 0);
    enter({});
    assert.equal(submissions, 1);
    assert.equal(keys, 5);
});
