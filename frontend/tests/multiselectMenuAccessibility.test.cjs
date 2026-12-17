// Streamio multiselect accessibility regressions, 2026. GPL-2.0; see frontend/LICENSE.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const less = require('less');

const sourceRoot = path.resolve(__dirname, '../src');
const styles = new Proxy({}, { get: (_, key) => key === '__esModule' ? false : key });
function fixture() {
    const states = [], effects = [];
    let cursor = 0;
    const react = {
        createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
        forwardRef: render => props => render(props, props.ref ?? null),
        useCallback: callback => callback,
        useMemo: callback => callback(),
        useRef: value => ({ current: value }),
        useEffect: effect => effects.push(effect),
        useState(initial) {
            const index = cursor++;
            if (!(index in states)) states[index] = initial;
            return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value; }];
        },
    };
    function load(relative, dependencies) {
        const filename = path.join(sourceRoot, relative);
        const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename, compilerOptions: {
            module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
        } }).outputText;
        const module = { exports: {} };
        vm.runInNewContext(code, { module, exports: module.exports, require(name) {
            if (name === 'react') return react;
            if (name === 'classnames') return require('classnames');
            if (name.endsWith('.less')) return styles;
            if (Object.prototype.hasOwnProperty.call(dependencies, name)) return dependencies[name];
            throw Error('Unexpected dependency: ' + name);
        } }, { filename });
        return module.exports.default ?? module.exports;
    }
    // Run the real shared Button: role forwarding must not alter its one-click
    // Enter/Space, repeat suppression or nativeEvent cancellation contract.
    const Button = load('components/Button/Button.tsx', {
        'react-router-dom': { Link: 'link' }, '../../router/toPath': { safeNavigationHref: href => href },
        'use-long-press': { LongPressEventType: { Pointer: 'pointer' }, useLongPress: () => () => ({}) },
    });
    const Option = load('components/MultiselectMenu/Dropdown/Option/Option.tsx', {
        'stremio/components': { Button }, '@stremio/stremio-icons/react': 'icon',
    });
    const Dropdown = load('components/MultiselectMenu/Dropdown/Dropdown.tsx', {
        'stremio/components': { Button }, './Option': Option, '@stremio/stremio-icons/react': 'icon',
        'stremio/common/interfaceScale': { getInterfaceRect: element => element.bounds },
        'react-i18next': { useTranslation: () => ({ t: (key, options) => options?.defaultValue ?? (key === 'BACK' ? 'Back' : key) }) },
    });
    const Label = load('components/MultiselectMenu/Label/Label.tsx', {
        'stremio/components/Button': Button, '@stremio/stremio-icons/react': 'icon',
    });
    const useBinaryState = load('common/useBinaryState.js', {});
    const MultiselectMenu = load('components/MultiselectMenu/MultiselectMenu.tsx', {
        'stremio/common/useBinaryState': useBinaryState,
        'stremio/common/useOutsideClick': () => ({ current: null }),
        'stremio/components/Popup': 'Popup', './Dropdown': Dropdown, './Label': Label,
    });
    const expand = tree => Array.isArray(tree) ? tree.map(expand) : tree && typeof tree === 'object'
        ? typeof tree.type === 'function' ? expand(tree.type(tree.props))
            : { ...tree, props: { ...tree.props, children: expand(tree.props.children) } } : tree;
    return { Dropdown, Option, MultiselectMenu, expand, effects,
        render(props) { cursor = 0; return MultiselectMenu(props); },
    };
}
const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === 'object'
    ? [tree, ...nodes(tree.props?.children)] : [];
const textOf = tree => Array.isArray(tree) ? tree.map(textOf).join('') : tree && typeof tree === 'object'
    ? textOf(tree.props?.children) : typeof tree === 'string' ? tree : '';
const defaults = {
    label: 'Catalog', menuOpen: true, level: 0, setLevel() {}, onSelect() {}, value: 'popular',
    options: [{ label: 'Popular', value: 'popular' }, { label: 'New', value: 'new' }, { label: 'Hidden', value: 'hidden', hidden: true }],
};
function key(node, value, extra = {}) {
    let clicks = 0;
    const event = { key: value, repeat: false, nativeEvent: {}, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        currentTarget: { click() { clicks++; node.props.onClick?.(); } }, ...extra };
    node.props.onKeyDown(event);
    return { clicks, prevented: event.defaultPrevented };
}

test('named listbox exposes visible choices as options with the exact selected state', () => {
    const h = fixture();
    const outer = h.expand(h.Dropdown(defaults));
    const listbox = nodes(outer).find(node => node.props.role === 'listbox');
    assert.equal(listbox.props['aria-label'], 'Catalog');
    const options = nodes(listbox).filter(node => node.props.role === 'option');
    assert.deepEqual(options.map(node => [textOf(node), node.props['aria-selected']]), [['Popular', true], ['New', false]]);
    assert.equal(options[0].props['data-autofocus'], true);
    assert.ok(options.every(node => node.props.tabIndex === 0));
    assert.equal(nodes(listbox).filter(node => node.props.role === 'button').length, 0);
});

test('null default remains a selectable option and unnamed callers receive the translated fallback name', () => {
    const h = fixture();
    const outer = h.expand(h.Dropdown({ ...defaults, label: undefined, value: null,
        options: [{ label: 'None', value: null }, { label: 'Action', value: 'Action' }] }));
    const listbox = nodes(outer).find(node => node.props.role === 'listbox');
    assert.equal(listbox.props['aria-label'], 'Options');
    assert.deepEqual(nodes(listbox).filter(node => node.props.role === 'option').map(node => node.props['aria-selected']), [true, false]);
});

test('Back remains a sibling action outside the listbox and retains its existing level callback', () => {
    const h = fixture(), levels = [];
    const outer = h.expand(h.Dropdown({ ...defaults, level: 2, setLevel: value => levels.push(value) }));
    const listbox = nodes(outer).find(node => node.props.role === 'listbox');
    const back = nodes(outer).find(node => node.props.role === 'button' && textOf(node) === 'Back');
    assert.ok(back);
    assert.ok(!nodes(listbox).includes(back), 'listbox may only own selectable options, not the navigation action');
    assert.deepEqual(key(back, 'Enter'), { clicks: 1, prevented: true });
    assert.deepEqual(levels, [1]);
});

test('real option activation preserves pointer, Enter, Space, repeat and cancellation behavior', () => {
    const h = fixture(), selected = [];
    const option = h.expand(h.Option({ option: { value: 'popular', label: 'Popular' }, selectedValue: 'new', onSelect: value => selected.push(value) }));
    option.props.onClick();
    assert.deepEqual(key(option, 'Enter'), { clicks: 1, prevented: true });
    assert.deepEqual(key(option, ' '), { clicks: 1, prevented: true });
    assert.deepEqual(selected, ['popular', 'popular', 'popular']);
    assert.deepEqual(key(option, 'Enter', { repeat: true }), { clicks: 0, prevented: true });
    assert.deepEqual(key(option, ' ', { nativeEvent: { buttonClickPrevented: true } }), { clicks: 0, prevented: true });
    assert.deepEqual(key(option, 'ArrowDown'), { clicks: 0, prevented: false });
    assert.deepEqual(key(option, 'Tab'), { clicks: 0, prevented: false });
});

test('selected-option scrolling still uses the original outer scroll ref', () => {
    const h = fixture(), scrolls = [];
    const outer = h.expand(h.Dropdown(defaults));
    outer.props.ref.current = { bounds: { top: 20, bottom: 100 }, scrollBy: value => scrolls.push({ ...value }) };
    const selected = nodes(outer).find(node => node.props['aria-selected'] === true);
    selected.props.ref({ bounds: { top: 160, bottom: 200 } });
    h.effects.forEach(effect => effect());
    assert.deepEqual(scrolls, [{ top: 140, behavior: 'smooth' }]);
});

test('portal and inline menus retain label activation and close after selection while passing a semantic name', () => {
    for (const portal of [false, true]) {
        const h = fixture(), selected = [];
        const props = { label: 'Catalog', title: () => 'Popular', options: defaults.options, value: 'popular', portal,
            onSelect: value => selected.push(value) };
        let tree = h.render(props);
        const labelTree = portal ? tree.props.renderLabel({ ref: null }) : tree;
        const trigger = nodes(h.expand(labelTree)).find(node => node.props['aria-haspopup'] === 'listbox');
        assert.equal(trigger.props['aria-expanded'], false);
        trigger.props.onClick({ detail: 0 });
        tree = h.render(props);
        if (portal) { assert.equal(tree.props.open, true); assert.equal(tree.props.autoFocus, true); }
        const menu = h.expand(portal ? tree.props.renderMenu() : tree);
        const listbox = nodes(menu).find(node => node.props.role === 'listbox');
        assert.equal(listbox.props['aria-label'], 'Catalog');
        nodes(listbox).find(node => node.props.role === 'option' && textOf(node) === 'New').props.onClick();
        assert.deepEqual(selected, ['new']);
        tree = h.render(props);
        if (portal) assert.equal(tree.props.open, false);
        else assert.equal(nodes(h.expand(tree)).some(node => node.props.role === 'listbox'), false);
    }
});

test('compiled popup CSS still applies to the rendered outer scroll box after role ownership moves inward', async () => {
    const h = fixture();
    const outer = h.expand(h.Dropdown(defaults));
    const filename = path.join(sourceRoot, 'components/MultiselectMenu/MultiselectMenu.less');
    const css = (await less.render(fs.readFileSync(filename, 'utf8'), { filename, plugins: [{
        install(less, manager) {
            class Alias extends less.FileManager {
                supports(name) { return name.startsWith('~stremio/'); }
                loadFile(name, directory, options, environment) {
                    return super.loadFile(path.join(sourceRoot, name.slice('~stremio/'.length)), directory, options, environment);
                }
            }
            manager.addFileManager(new Alias());
        },
    }] })).css;
    const parent = h.render({ ...defaults, portal: true });
    const parentClasses = parent.props.menuClassName.split(/\s+/);
    const matchesOuter = selector => {
        const match = selector.match(/^\.([\w-]+)\s*>\s*\[([\w-]+)(?:=['"]([^'"]*)['"])?\]$/);
        return match && parentClasses.includes(match[1]) && Object.prototype.hasOwnProperty.call(outer.props, match[2])
            && (match[3] === undefined || outer.props[match[2]] === match[3]);
    };
    const declarations = {};
    const sheet = await less.parse(css);
    for (const rule of sheet.rules) {
        if (!rule.selectors?.some(selector => matchesOuter(selector.toCSS().trim()))) continue;
        for (const declaration of rule.rules) if (declaration.type === 'Declaration') {
            const name = typeof declaration.name === 'string' ? declaration.name : declaration.name.map(item => item.value).join('');
            declarations[name] = declaration.value.toCSS();
        }
    }
    assert.equal(declarations.position, 'static', 'outer popup must not fall back to dropdown absolute/top:100%');
    assert.equal(declarations['min-height'], '0');
    assert.equal(declarations.overflow, 'auto');
    assert.equal(declarations['box-shadow'], 'none');
    assert.match(declarations['max-height'], /3rem \* 7/);
});
