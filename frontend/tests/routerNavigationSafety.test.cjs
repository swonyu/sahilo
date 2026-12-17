// Streamio navigation boundary regressions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Advisory cases: GHSA-9jcx-v3wj-wh4m and GHSA-wrjc-x8rr-h8h6.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load(relative, imports = {}) {
    const filename = path.join(__dirname, '../src', relative);
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true },
    }).outputText;
    const module = { exports: {} };
    vm.runInNewContext(code, { module, exports: module.exports, require(name) {
        if (Object.hasOwn(imports, name)) return imports[name];
        throw Error(`Unexpected dependency/network capability: ${name}`);
    } }, { filename, timeout: 1000 });
    return module.exports;
}
const policy = load('router/toPath.ts');
const attacks = ['//example.invalid/x', '/\\example.invalid/x', '\\/example.invalid/x', '\\\\example.invalid/x', '\\example.invalid/x', ' https://example.invalid/x', '\n//example.invalid/x', 'https://example.invalid/x', 'javascript:alert(1)'];

test('provider route targets reject external and mixed-slash destinations, including leading #', () => {
    for (const input of attacks) {
        assert.equal(policy.default(input), '/', input);
        assert.equal(policy.default(`#${input}`), '/', `#${input}`);
    }
    for (const input of ['/detail/movie/tt123?video=1', '/player/a%2Fb', 'detail/movie/tt123', '?search=arabic', '../library']) {
        assert.equal(policy.default(input), input);
        assert.equal(policy.default(`#${input}`), input);
    }
    assert.equal(policy.default('##/detail/movie/tt123'), '/');
});

test('origin-aware navigation guards string and object pathname targets', () => {
    const calls = [];
    const location = { pathname: '/board', search: '', state: null };
    const hook = load('router/useNavigateWithOrigin.ts', {
        'react-router-dom': { useLocation: () => location, useNavigate: () => (...args) => calls.push(args) },
        './toPath': policy,
    }).default();
    for (const input of attacks) {
        hook.navigateWithOrigin(input);
        assert.equal(calls.at(-1)[0], '/');
        hook.navigateWithOrigin({ pathname: input, search: '?safe=1' });
        assert.equal(calls.at(-1)[0].pathname, '/');
        assert.equal(calls.at(-1)[0].search, '?safe=1');
    }
    hook.navigateWithOrigin('#/detail/movie/tt123');
    assert.equal(calls.at(-1)[0], '/detail/movie/tt123');
    assert.equal(calls.at(-1)[1].state.from, location);
});

// These are source-level component/URL checks; actual browser gestures need browser acceptance.
test('actual Button sanitizes the rendered href used by default modified-click navigation', () => {
    const Link = function Link() {};
    const Button = load('components/Button/Button.tsx', {
        react: { forwardRef: fn => fn, useCallback: fn => fn, createElement: (component, props) => ({ component, props }) },
        'react-router-dom': { Link }, '../../router/toPath': policy,
        classnames: () => '', 'use-long-press': { LongPressEventType: { Pointer: 'pointer' }, useLongPress: () => () => ({}) },
        './Button.less': {},
    }).default;
    for (const input of ['//example.invalid/x', '/\\example.invalid/x', '\\/example.invalid/x', '\\\\example.invalid/x']) {
        for (const href of [input, `#${input}`]) {
                const rendered = Button({ href, children: 'open' }, null);
                assert.equal(rendered.component, Link, href);
                assert.equal(rendered.props.to, '/');
                assert.equal(rendered.props.href, '#/');
                assert.equal(new URL(rendered.props.href, 'https://streamio.example/').origin, 'https://streamio.example');
        }
    }
    const normal = Button({ href: '#/detail/movie/tt123', children: 'open' }, null);
    assert.equal(normal.props.to, '/detail/movie/tt123');
    const external = Button({ href: 'https://publisher.example/book', children: 'source' }, null);
    assert.equal(external.component, 'a');
    assert.equal(external.props.href, 'https://publisher.example/book');
});
