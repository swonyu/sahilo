const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Executes the actual drawer callback and installed React selection restoration.
// The small host models the audited commit phases and retained exit-transition
// node. Native keyboard/animation acceptance remains in the compiled browser gate.
const drawerPath = path.join(__dirname, '../src/routes/Player/SideDrawer/SideDrawer.tsx');
const drawerSource = fs.readFileSync(drawerPath, 'utf8');
const reactPath = path.join(path.dirname(require.resolve('react-dom/package.json')), 'cjs/react-dom.development.js');
const reactSource = fs.readFileSync(reactPath, 'utf8');
const reactTree = ts.createSourceFile(reactPath, reactSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const drawerTree = ts.createSourceFile(drawerPath, drawerSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function findNode(tree, predicate) {
    let found;
    function visit(node) {
        if (found) return;
        if (predicate(node)) found = node;
        else ts.forEachChild(node, visit);
    }
    visit(tree);
    assert.ok(found, 'audited source node exists');
    return found;
}
function reactFunction(name) {
    return findNode(reactTree, node => ts.isFunctionDeclaration(node) && node.name?.text === name).getText(reactTree);
}
const focusCall = findNode(drawerTree, node => ts.isCallExpression(node)
    && /^React\.use(?:Layout)?Effect$/.test(node.expression.getText(drawerTree))
    && node.arguments[0]?.getText(drawerTree).includes('closeButtonRef.current?.focus'));
const hook = focusCall.expression.getText(drawerTree);
const effectCode = ts.transpileModule('(' + focusCall.arguments[0].getText(drawerTree) + ')', {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const restoreSelectionCode = '(' + reactFunction('restoreSelection') + ')';

function fixture() {
    let phase = 'interaction', cleanup;
    const calls = [];
    class HTMLElement {
        constructor(name, nodeName = 'BUTTON') {
            this.name = name; this.nodeName = nodeName; this.nodeType = 1;
            this.isConnected = true; this.visible = true; this.disabled = false;
            this.parentNode = null; this.scrollLeft = 0; this.scrollTop = 0;
        }
        focus(options) {
            calls.push({ name: this.name, phase, options });
            if (!this.isConnected || !this.visible || this.disabled) return;
            document.activeElement = this;
        }
        getClientRects() { return this.isConnected && this.visible ? [{}] : []; }
        matches(selector) { return selector === ':disabled' && this.disabled; }
        contains(element) {
            for (let node = element; node; node = node.parentNode) if (node === this) return true;
            return false;
        }
    }
    const body = new HTMLElement('body', 'BODY');
    const document = { body, activeElement: body };
    const title = new HTMLElement('Title details');
    const episodes = new HTMLElement('Episodes');
    const outside = new HTMLElement('Volume');
    const panel = new HTMLElement('drawer', 'DIV');
    const close = new HTMLElement('Close');
    for (const element of [title, episodes, outside, panel]) element.parentNode = body;
    close.parentNode = panel;
    panel.isConnected = false; close.isConnected = false;
    const restoreSelection = vm.runInNewContext(restoreSelectionCode, {
        getActiveElementDeep: () => document.activeElement,
        isInDocument: element => Boolean(element?.isConnected),
        hasSelectionCapabilities: () => false,
        setSelection: () => { throw new Error('button fixture must not use text selection'); },
        ELEMENT_NODE: 1,
    });
    function effect(active) {
        return vm.runInNewContext(effectCode, {
            active, document, HTMLElement,
            drawerRef: { current: panel.isConnected ? panel : null },
            closeButtonRef: { current: close.isConnected ? close : null },
            returnFocusRef: { current: title },
        })();
    }
    function detachPanel() {
        const hadPanelFocus = panel.contains(document.activeElement);
        panel.isConnected = false; close.isConnected = false;
        if (hadPanelFocus) document.activeElement = body;
    }
    function render(active, { detachBeforeReset = false } = {}) {
        const selection = { focusedElem: document.activeElement, selectionRange: null };
        phase = 'mutation';
        title.visible = !active;
        if (active) {
            panel.isConnected = true; close.isConnected = true;
            if (document.activeElement === title) document.activeElement = body;
        } else if (detachBeforeReset) detachPanel();

        // React destroys layout effects in mutation, before resetAfterCommit.
        if (hook === 'React.useLayoutEffect') { cleanup?.(); cleanup = undefined; }
        phase = 'selection';
        restoreSelection(selection);
        phase = 'layout';
        if (hook === 'React.useLayoutEffect') cleanup = effect(active);
        phase = 'passive';
        if (hook === 'React.useEffect') { cleanup?.(); cleanup = effect(active); }
        phase = 'interaction';
    }
    return { body, title, episodes, outside, panel, close, document, calls, render, finishExit: detachPanel };
}

test('installed React restores selection after mutation and before layout, with passive cleanup later', () => {
    const rootCommit = reactFunction('commitRootImpl');
    const mutation = rootCommit.indexOf('commitMutationEffects(root, finishedWork, lanes)');
    const selection = rootCommit.indexOf('resetAfterCommit(root.containerInfo)');
    const layout = rootCommit.indexOf('commitLayoutEffects(finishedWork, root, lanes)');
    assert.ok(mutation >= 0 && mutation < selection && selection < layout, 'actual React commit ordering');
    assert.match(reactFunction('resetAfterCommit'), /restoreSelection\(selectionInformation\)/);
    assert.match(reactFunction('commitMutationEffectsOnFiber'), /commitHookEffectListUnmount\(Layout \| HasEffect/);
    assert.match(reactFunction('commitPassiveUnmountOnFiber'), /commitHookEffectListUnmount\(Passive(?:\$[0-9]+)? \| HasEffect/);
});

test('Title details regains native focus after Close and the retained exit node is removed', () => {
    const f = fixture();
    f.title.focus();
    f.render(true);
    assert.equal(f.document.activeElement, f.close, 'opening focuses native Close');
    f.render(false);
    assert.equal(f.close.isConnected, true, 'exit transition still retains Close during commit');
    f.finishExit();
    assert.equal(f.document.activeElement, f.title, 'return focus survives React selection restoration and transition removal');
});

test('body focus on opening uses the configured Title details fallback', () => {
    const f = fixture();
    f.render(true);
    assert.equal(f.document.activeElement, f.close);
    f.render(false); f.finishExit();
    assert.equal(f.document.activeElement, f.title);
});

test('the actual connected Episodes opener is retained instead of replacing it with the fallback', () => {
    const f = fixture();
    f.episodes.focus();
    f.render(true);
    f.render(false); f.finishExit();
    assert.equal(f.document.activeElement, f.episodes);
});

test('intentional focus outside the drawer is not stolen on close', () => {
    const f = fixture();
    f.title.focus(); f.render(true);
    f.outside.focus();
    f.render(false); f.finishExit();
    assert.equal(f.document.activeElement, f.outside);
});

for (const kind of ['hidden', 'disabled', 'disconnected']) {
    test('close does not restore a ' + kind + ' opener', () => {
        const f = fixture();
        f.episodes.focus(); f.render(true);
        if (kind === 'hidden') f.episodes.visible = false;
        if (kind === 'disabled') f.episodes.disabled = true;
        if (kind === 'disconnected') f.episodes.isConnected = false;
        f.render(false); f.finishExit();
        assert.equal(f.document.activeElement, f.body);
        assert.equal(f.calls.filter(call => call.name === 'Episodes').length, 1, 'no focus attempt on an unavailable opener');
    });
}

test('an inactive drawer does not move existing native focus', () => {
    const f = fixture();
    f.outside.focus(); f.render(false);
    assert.equal(f.document.activeElement, f.outside);
    assert.equal(f.calls.length, 1);
});

test('body focus after an immediate panel removal still restores the available opener', () => {
    const f = fixture();
    f.title.focus(); f.render(true);
    f.render(false, { detachBeforeReset: true });
    assert.equal(f.document.activeElement, f.title);
});

test('drawer entry and return retain preventScroll', () => {
    const f = fixture();
    f.render(true); f.render(false); f.finishExit();
    const productCalls = f.calls.filter(call => call.phase !== 'selection');
    assert.equal(productCalls.length, 2);
    assert.deepEqual(productCalls.map(call => call.name), ['Close', 'Title details']);
    for (const call of productCalls) assert.equal(call.options?.preventScroll, true);
});
