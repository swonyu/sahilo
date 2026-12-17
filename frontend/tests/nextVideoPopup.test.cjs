const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const filename = path.join(__dirname, '../src/routes/Player/NextVideoPopup/NextVideoPopup.js');
const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: 'NextVideoPopup.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
}).outputText;
const Button = Symbol('Button');
const Image = Symbol('Image');
const defaults = () => ({ metaItem: { id: 'show', type: 'series', title: 'Series', name: 'Series' },
    nextVideo: { id: 'show:1:2', title: 'Episode', season: 1, episode: 2 }, isEpg: false });

// Execute the actual production component. This deterministic hook/ref commit
// host is synthetic; no DOM, CSS animation or physical-browser acceptance claim.
function harness(initial = defaults(), { hideSpoilers = true } = {}) {
    const slots = [], nodes = new Map(), externalNodes = new Map(), focusCalls = [];
    let cursor = 0, effects = [], passiveEffects = [], parentLayout = null, props = initial, tree, dirty = false, active = null;
    const changed = (slot, deps) => !slot || deps.some((value, i) => !Object.is(value, slot.deps[i]));
    const React = {
        createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
        useRef(value) { const i = cursor++; slots[i] ||= { current: value }; return slots[i]; },
        useMemo(factory, deps) { const i = cursor++; if (changed(slots[i], deps)) slots[i] = { deps, value: factory() }; return slots[i].value; },
        useCallback(callback, deps) { return React.useMemo(() => callback, deps); },
        useState(value) { const i = cursor++; slots[i] ||= { value }; return [slots[i].value, next => {
            if (!Object.is(next, slots[i].value)) { slots[i].value = next; dirty = true; }
        }]; },
        useLayoutEffect(effect, deps) { const i = cursor++; if (changed(slots[i], deps)) { slots[i] = { deps }; effects.push(effect); } },
        useEffect(effect, deps) { const i = cursor++; if (changed(slots[i], deps)) { slots[i] = { deps }; passiveEffects.push(effect); } },
    };
    const dependencies = {
        react: React, 'prop-types': require('prop-types'), classnames: require('classnames'),
        '@stremio/stremio-icons/react': { default: Symbol('Icon') },
        'stremio/common': { CONSTANTS: { ICON_FOR_TYPE: new Map([['other', 'other']]) }, useProfile: () => ({ settings: { hideSpoilers } }) },
        'stremio/components': { Button, Image }, './styles': new Proxy({}, { get: (_, key) => key }),
        'react-i18next': { useTranslation: () => ({ t: key => key }) },
    };
    const module = { exports: {} };
    const body = {};
    const document = { body, get activeElement() { return nodes.get(active) ?? externalNodes.get(active) ?? body; } };
    vm.runInNewContext(code, { module, document, require(name) {
        if (!Object.hasOwn(dependencies, name)) throw Error('Unexpected dependency ' + name);
        return dependencies[name];
    } }, { filename });
    function walk(node, visit) {
        if (!node || typeof node !== 'object') return;
        visit(node);
        for (const child of node.props.children.flat(Infinity)) walk(child, visit);
    }
    function render(next = props) {
        props = next;
        do {
            dirty = false; cursor = 0; effects = []; passiveEffects = [];
            tree = module.exports(props);
            for (const slot of slots) if (slot && Object.hasOwn(slot, 'current')) slot.current = null;
            walk(tree, node => {
                if (node.type !== Button) return;
                const key = node.props.className.includes('play-button') ? 'watch' : 'dismiss';
                if (!nodes.has(key)) nodes.set(key, { key, focus(options) { active = key; focusCalls.push({ key, options }); } });
                node.props.ref.current = nodes.get(key);
            });
            for (const effect of effects) effect();
            parentLayout?.();
            for (const effect of passiveEffects) effect();
        } while (dirty);
        return tree;
    }
    return {
        render, focusCalls, get active() { return active; },
        onParentLayout(callback) { parentLayout = callback; },
        userFocus(key, selector = null) {
            if (!nodes.has(key)) externalNodes.set(key, { closest(query) { return selector && query.includes(selector) ? this : null; } });
            active = key;
        },
        animationEnd() { tree.props.onAnimationEnd?.(); if (dirty) render(); },
        buttons() { const found = []; walk(tree, node => { if (node.type === Button) found.push(node); }); return found; },
        image() { let found; walk(tree, node => { if (node.type === Image) found = node; }); return found; },
        text() { const strings = []; walk(tree, node => { for (const child of node.props.children.flat(Infinity)) if (typeof child === 'string') strings.push(child); }); return strings.join(' '); },
    };
}

for (const mode of ['default animation', 'reduced motion', 'animation disabled', 'animation interrupted']) {
    test(`next-video focus is established without animation events: ${mode}`, () => {
        const h = harness(); h.render();
        assert.equal(h.active, 'watch');
        assert.equal(h.focusCalls.length, 1);
        assert.equal(h.focusCalls[0].options?.preventScroll, true);
        assert.match(h.text(), /Episode \(S1E2\)/);
        assert.equal(h.image().props.className.includes('blurred'), true);
    });
}

test('a late animation event does not steal deliberate dismissal focus', () => {
    const h = harness(); h.render(); h.userFocus('dismiss'); h.animationEnd();
    assert.equal(h.active, 'dismiss');
});

test('metadata refresh preserves focus while a genuinely new candidate focuses once', () => {
    const h = harness(); const props = defaults(); h.render(props); h.animationEnd(); h.userFocus('dismiss');
    const baseline = h.focusCalls.length;
    h.render({ ...props, metaItem: { ...props.metaItem, poster: 'new.jpg' }, nextVideo: { ...props.nextVideo, watched: true } });
    assert.equal(h.active, 'dismiss'); assert.equal(h.focusCalls.length, baseline);
    const nextProps = { ...props, nextVideo: { ...props.nextVideo, id: 'show:1:3', episode: 3 } };
    h.render(nextProps);
    assert.equal(h.active, 'watch'); assert.equal(h.focusCalls.length, baseline + 1);
    h.userFocus('dismiss');
    h.render({ ...nextProps, metaItem: { ...props.metaItem, id: 'different-show' } });
    assert.equal(h.active, 'watch');
});

test('EPG selects dismissal, candidate/mode changes refocus, and callbacks stay explicit', () => {
    let dismissals = 0, nextRequests = 0;
    const props = { ...defaults(), isEpg: true, onDismiss: () => dismissals++, onNextVideoRequested: () => nextRequests++ };
    const h = harness(props); h.render(); assert.equal(h.active, 'dismiss'); assert.equal(h.buttons().length, 1);
    assert.equal(dismissals + nextRequests, 0);
    h.buttons()[0].props.onClick(); assert.equal(dismissals, 1); assert.equal(nextRequests, 0);
    h.userFocus('outside'); h.render({ ...props, nextVideo: { id: 'next-program', title: 'Next program' } });
    assert.equal(h.active, 'dismiss');
    h.render({ ...props, isEpg: false }); assert.equal(h.active, 'watch');
    h.buttons().find(node => node.props.className.includes('play-button')).props.onClick();
    assert.equal(nextRequests, 1); assert.equal(dismissals, 1);
});

test('optional nullish metadata and fallback renderer do not throw', () => {
    for (const metaItem of [undefined, null]) for (const nextVideo of [undefined, null]) {
        const h = harness({ metaItem, nextVideo });
        assert.doesNotThrow(() => h.render());
        assert.equal(h.active, 'watch');
        assert.equal(h.image().props.renderFallback(), null);
        for (const button of h.buttons()) assert.doesNotThrow(() => button.props.onClick());
    }
});

for (const type of ['series', 'anime', 'movie']) {
    test('next-video spoiler policy respects content type and watched state: ' + type, () => {
        const props = defaults(); props.metaItem.type = type;
        const h = harness(props); h.render();
        assert.equal(h.image().props.className.includes('blurred'), type !== 'movie');
        h.render({ ...props, nextVideo: { ...props.nextVideo, watched: true } });
        assert.equal(h.image().props.className.includes('blurred'), false);
    });
}

test('anime next-video artwork respects the disabled spoiler setting', () => {
    const props = defaults(); props.metaItem.type = 'anime';
    const h = harness(props, { hideSpoilers: false }); h.render();
    assert.equal(h.image().props.className.includes('blurred'), false);
});

for (const [name, selector] of [['Skip outro button', 'button'], ['timing input', 'input'], ['timing dialog', '[role="dialog"]']]) {
    test('automatic Up Next preserves deliberate focus on ' + name, () => {
        const props = defaults();
        const h = harness(props);
        h.userFocus('existing-control', selector);
        h.render();
        assert.equal(h.active, 'existing-control');
        assert.equal(h.focusCalls.length, 0);
        h.render({ ...props, nextVideo: { ...props.nextVideo, id: 'show:1:3', episode: 3 } });
        assert.equal(h.active, 'existing-control');
        assert.equal(h.focusCalls.length, 0);
    });
}

test('a moved skip action regains focus before automatic Up Next selects a control', () => {
    const h = harness();
    // A moved DOM control temporarily leaves body focused. The parent restores
    // only that otherwise-unowned focus after its new native ref is committed.
    h.onParentLayout(() => { if (h.active === null) h.userFocus('moved-skip', 'button'); });
    h.render();
    assert.equal(h.active, 'moved-skip');
    assert.equal(h.focusCalls.length, 0);
});
