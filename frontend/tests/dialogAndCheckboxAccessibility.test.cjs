const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');

const nodes = (tree) => Array.isArray(tree) ? tree.flatMap(nodes)
    : React.isValidElement(tree) ? [tree, ...nodes(tree.props.children)] : [];

function fixture() {
    let id = 0;
    const listeners = new Map();
    const cleanups = [];
    const container = { childNodes: [], childElementCount: 0 };
    const hooks = { ...React, useId: () => `test-${++id}`, useCallback: fn => fn,
        useRef: current => ({ current }), useEffect: fn => cleanups.push(fn()) };
    const imports = {
        react: hooks,
        'react-i18next': { useTranslation: () => ({ t: key => key }) },
        'stremio/router/ModalsContainerContext': { useModalsContainer: () => container },
        'stremio/router/Modal': 'Modal',
        'stremio/common/useRouteFocused': { default: () => true },
        'stremio/components/Button': { default: 'Button' },
        'stremio/components/Checkbox': { default: 'Checkbox' },
        '../Button': 'Button',
        '@stremio/stremio-icons/react': { __esModule: true, default: 'Icon' },
    };
    const load = (relative) => {
        const filename = path.join(__dirname, '../src/components', relative);
        const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
            fileName: 'fixture.tsx',
            compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true },
        }).outputText;
        const module = { exports: {} };
        vm.runInNewContext(code, { module, exports: module.exports,
            window: { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name) },
            require(name) {
                if (name.endsWith('.less') || name === './styles') return new Proxy({}, { get: (_, key) => key });
                return imports[name] ?? require(name);
            },
        }, { filename });
        return module.exports.default ?? module.exports;
    };
    return { load, listeners, cleanups, container };
}

test('checkbox has one native, gamepad-discoverable focus stop and a reachable policy link', () => {
    const Checkbox = fixture().load('Checkbox/Checkbox.tsx');
    const ref = { current: null };
    const tree = Checkbox.render({ checked: false, label: 'Agree', href: '/policy', link: 'Policy' }, ref);
    const all = nodes(tree);
    const input = all.find(node => node.type === 'input');
    const label = all.find(node => node.type === 'label');
    const link = all.find(node => node.type === 'Button');
    assert.equal(input.props.type, 'checkbox');
    assert.equal(input.props.tabIndex, 0, 'gamepad navigation searches explicit tabindex attributes');
    assert.equal(input.ref, ref);
    assert.ok(input.props.id);
    assert.equal(label.props.htmlFor, input.props.id);
    assert.equal(all.filter(node => node.props.role === 'checkbox').length, 0, 'native input owns checkbox semantics');
    assert.equal(all.filter(node => node.type !== 'input' && node.props.tabIndex === 0).length, 0);
    assert.equal(all.some(node => node.props.onKeyDown), false, 'Space must have only native activation');
    assert.notEqual(link.props.tabIndex, -1);
    assert.equal(link.props.href, '/policy');
});

test('native checkbox change keeps the existing event contract and disabled guard', () => {
    const Checkbox = fixture().load('Checkbox/Checkbox.tsx');
    const calls = [];
    const render = disabled => nodes(Checkbox.render({ name: 'consent', checked: false, disabled, onChange: event => calls.push(event) }, null)).find(node => node.type === 'input');
    const event = { target: { checked: true }, nativeEvent: {} };
    render(false).props.onChange(event);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].checked, true);
    assert.equal(calls[0].type, 'select');
    assert.equal(calls[0].reactEvent, event);
    assert.equal(calls[0].nativeEvent, event.nativeEvent);
    const disabled = render(true);
    assert.equal(disabled.props.disabled, true);
    assert.notEqual(disabled.props.tabIndex, 0);
    disabled.props.onChange(event);
    assert.equal(calls.length, 1);
});

test('checkbox hit area has nonzero geometry and shows focus on the visible control', () => {
    const styles = fs.readFileSync(path.join(__dirname, '../src/components/Checkbox/Checkbox.less'), 'utf8');
    const input = styles.match(/input\[type='checkbox'\]\s*\{([^}]+)\}/)[1];
    assert.match(input, /width:\s*100%/);
    assert.match(input, /height:\s*100%/);
    assert.match(styles, /&:focus-within/);
});

test('modal is named by its visible title with unique IDs, retaining explicit names and titleless content', () => {
    const Dialog = fixture().load('ModalDialog/ModalDialog.js');
    const first = Dialog({ title: 'Choose color' });
    const second = Dialog({ title: 'Choose color' });
    assert.equal(first.props.role, 'dialog');
    assert.equal(first.props['aria-modal'], true);
    assert.equal(first.props.autoFocus, true);
    assert.equal(first.props.returnFocus, true);
    const manualFocus = Dialog({ title: 'Managed focus', autoFocus: false, returnFocus: false });
    assert.equal(manualFocus.props.autoFocus, false);
    assert.equal(manualFocus.props.returnFocus, false);
    const title = nodes(first).find(node => node.props.id === first.props['aria-labelledby']);
    assert.ok(title);
    assert.equal(title.props.children, 'Choose color');
    assert.notEqual(first.props['aria-labelledby'], second.props['aria-labelledby']);
    const named = Dialog({ title: 'Visible title', 'aria-label': 'Custom name' });
    assert.equal(named.props['aria-label'], 'Custom name');
    assert.equal(named.props['aria-labelledby'], undefined, 'generated label must not override aria-label');
    assert.equal(Dialog({ title: 'Title', 'aria-labelledby': 'custom-title' }).props['aria-labelledby'], 'custom-title');
    const titleless = Dialog({ children: 'Custom content' });
    assert.equal(titleless.props['aria-labelledby'], undefined);
    assert.ok(nodes(titleless).some(node => node.props.children === 'Custom content'));
});

test('modal preserves caller keyboard hooks, topmost Escape and backdrop behavior', () => {
    const { load, listeners, cleanups, container } = fixture();
    const Dialog = load('ModalDialog/ModalDialog.js');
    const closed = [];
    const onKeyDown = () => {};
    const tree = Dialog({ title: 'Options', onKeyDown, onCloseRequest: event => closed.push(event) });
    assert.equal(tree.props.onKeyDown, onKeyDown);
    const element = {};
    tree.ref.current = element;
    container.childNodes = [{}, element, {}];
    container.childElementCount = 3;
    listeners.get('keydown')({ code: 'Escape' });
    assert.equal(closed.length, 1);
    container.childNodes[1] = {};
    listeners.get('keydown')({ code: 'Escape' });
    assert.equal(closed.length, 1, 'covered dialog must not close');
    const event = { nativeEvent: {} };
    tree.props.children.props.onMouseDown(event);
    tree.props.onMouseDown(event);
    assert.equal(closed.length, 1, 'inside click must not close');
    tree.props.onMouseDown({ nativeEvent: {} });
    assert.equal(closed.length, 2);
    cleanups.forEach(fn => fn?.());
    assert.equal(listeners.size, 0);
});
