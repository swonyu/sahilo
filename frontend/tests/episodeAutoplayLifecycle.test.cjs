// Executes the real hook/controller with retained hooks and deterministic timers.
// This explicitly models a cached route, not an unmounted React component.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const policy = require('../src/common/episodeAutoplay');
const { normalizeSourceFilters } = require('../src/routes/MetaDetails/StreamsList/streamListState');
function harness() {
    let active = true, cursor = 0, now = 0, timerId = 0, pending = [];
    const slots = [], timers = new Map(), selected = [];
    const same = (a,b) => a && a.length === b.length && a.every((value,i) => Object.is(value,b[i]));
    const react = {
        useState(initial) { const i=cursor++; slots[i] ??= { value:initial }; return [slots[i].value, value => { slots[i].value=value; }]; },
        useRef(initial) { const i=cursor++; return slots[i] ??= { current:initial }; },
        useMemo(fn,deps) { const i=cursor++; if (!same(slots[i]?.deps,deps)) slots[i]={ deps, value:fn() }; return slots[i].value; },
        useCallback(fn,deps) { return this.useMemo(() => fn,deps); },
        useEffect(fn,deps) { const i=cursor++; if (!same(slots[i]?.deps,deps)) pending.push(() => { slots[i]?.cleanup?.(); slots[i]={deps,cleanup:fn()}; }); },
    };
    const module = { exports:{} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/routes/MetaDetails/StreamsList/useEpisodeAutoplay.js'),'utf8'), {
        module, require(name) {
            if (name==='react') return react;
            if (name==='stremio/common/useRouteFocused') return { useRouteActive:() => active };
            if (name==='stremio/common/episodeAutoplay') return { ...policy,
                getBrowserPlaybackCapabilities:() => ({ h264:true,aac:true }),
                createEpisodeAutoplay:options => policy.createEpisodeAutoplay({ ...options, now:() => now,
                    schedule:(fn,ms) => { const id=++timerId; timers.set(id,{fn,time:now+ms}); return id; }, clear:id => timers.delete(id) }) };
            throw Error(name);
        },
    });
    let props={ enabled:true, requestKey:'click-1', accountKey:'account-a', loading:true, initialized:true,
        filters:normalizeSourceFilters({}), streams:[{ name:'[TB+] 1080p H264 AAC 🇸🇦',url:'https://fixture.invalid/clip',deepLinks:{player:'#/player/first'} }],
        onSelect:stream => selected.push(stream) };
    const flush=() => { const effects=pending; pending=[]; effects.forEach(fn=>fn()); };
    return { selected, setActive:value => { active=value; }, flush,
        pendingTimers:() => timers.size,
        unmount() { pending=[]; slots.forEach(slot => slot?.cleanup?.()); },
        render(changes={}, effects=true) { props={...props,...changes}; cursor=0; const output=module.exports(props); if(effects)flush(); return output; },
        advance(ms) { now+=ms; for(const [id,timer] of timers)if(timer.time<=now){timers.delete(id);timer.fn();} },
    };
}
test('leaving a cached source route for Settings cancels pending playback and Back never replays it', () => {
    const h=harness();h.render();h.advance(1000);h.setActive(false);h.render();h.advance(10000);
    assert.equal(h.selected.length,0);h.setActive(true);h.render({loading:false});h.advance(1000);assert.equal(h.selected.length,0);
    h.render({requestKey:'fresh-click'});h.advance(350);assert.equal(h.selected.length,1);
});
test('manual click cancellation remains terminal even when a later provider or rerender arrives', () => {
    const h=harness();const view=h.render();view.cancel();h.render({loading:false});h.advance(9000);assert.equal(h.selected.length,0);
});
test('account changes cannot consume old episode intent, even before passive effect cleanup', () => {
    const h=harness();h.render({loading:false});h.render({accountKey:'account-b'},false);h.advance(350);assert.equal(h.selected.length,0);
    h.flush();h.advance(9000);assert.equal(h.selected.length,0);h.render({accountKey:'account-a'});h.advance(9000);assert.equal(h.selected.length,0);
});
test('newer episode intent wins even if an old deadline runs before effect cleanup', () => {
    const h=harness();h.render({loading:false});h.render({requestKey:'click-2',onSelect:()=>h.selected.push('second')},false);
    h.advance(350);assert.equal(h.selected.length,0);h.flush();h.advance(350);assert.deepEqual(h.selected,['second']);
});
test('route activity changes guard callbacks before effect cleanup too', () => {
    const h=harness();h.render({loading:false});h.setActive(false);h.render({},false);h.advance(350);assert.equal(h.selected.length,0);h.flush();
});


// Render the actual status panel and capture handlers alongside the real hook.
// This checks stable sizing participation, not browser pixel geometry; the same
// native pointer diagnostic must verify the source's bounds in the built app.
const React = require('react');
const ts = require('typescript');
const streamsFile = path.join(__dirname, '../src/routes/MetaDetails/StreamsList/StreamsList.js');
const streamsSource = fs.readFileSync(streamsFile, 'utf8');
const statusStart = streamsSource.indexOf('<div dir={copy.direction}');
const statusEnd = streamsSource.indexOf("<div className={styles['select-choices-wrapper']}", statusStart);
assert.ok(statusStart > 0 && statusEnd > statusStart);
const statusModule = { exports: {} };
const statusCode = ts.transpileModule(
    'module.exports = (autoplay, sourceText) => (' + streamsSource.slice(statusStart, statusEnd) + '</div>);',
    { fileName: 'StreamsStatus.jsx', compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS } }
).outputText;
vm.runInNewContext(statusCode, { module: statusModule, React, className: '', copy: { direction: 'ltr' },
    classnames: require('classnames'), styles: new Proxy({}, { get: (_target, key) => key }) });
const drawStatus = (view, language = 'en') => {
    const copy = require('../src/translations/streamioSources.' + language + '.json');
    return statusModule.exports(view, key => copy[key]);
};
function elements(tree, predicate) {
    if (!React.isValidElement(tree)) return [];
    const result = predicate(tree) ? [tree] : [];
    React.Children.forEach(tree.props.children, child => result.push(...elements(child, predicate)));
    return result;
}
const panel = tree => elements(tree, node => node.props.className === 'autoplay-status')[0];
const button = tree => elements(tree, node => node.type === 'button')[0];
const reserves = tree => elements(tree, node => node.type === 'span' && node.props['aria-hidden'] === true)
    .map(node => node.props.children);

test('pointerdown stops autoplay immediately and retains panel sizing through a delayed native click', () => {
    for (const language of ['en', 'ar']) {
        const h = harness(); h.render({ loading: false });
        const before = drawStatus(h.render(), language);
        assert.equal(h.pendingTimers(), 1);
        before.props.onPointerDownCapture({ pointerId: 1, pointerType: 'touch' });
        assert.equal(h.pendingTimers(), 0, 'Cancellation must precede pointerup or click');
        const after = drawStatus(h.render(), language);
        assert.ok(panel(before) && panel(after), 'Manual publication must retain the same status panel');
        assert.deepEqual(reserves(after), reserves(before));
        assert.equal(reserves(after).length, 3, 'Every status keeps its sizing contribution');
        assert.equal(button(before).props.children, button(after).props.children);
        assert.equal(button(after).props.disabled, true);
        assert.equal(button(after).props['aria-hidden'], true);
        assert.equal(button(after).props.className, 'autoplay-status-reserve');
        assert.equal(elements(after, node => node.props.role === 'status').length, 1);
        h.advance(10000);
        assert.equal(h.selected.length, 0);
        after.props.onClickCapture({ pointerType: 'touch' });
        assert.equal(h.render().status, 'manual');
        assert.equal(h.pendingTimers(), 0);
    }
});

test('starting and manual statuses reserve the same text and button layout slots', () => {
    const h = harness(); h.render();
    const view = h.render();
    const baseline = drawStatus({ ...view, status: 'searching' });
    for (const status of ['starting', 'manual']) {
        const tree = drawStatus({ ...view, status });
        assert.equal(panel(tree).type, panel(baseline).type);
        assert.deepEqual(reserves(tree), reserves(baseline));
        assert.equal(button(tree).props.children, button(baseline).props.children);
    }
    const less = fs.readFileSync(path.join(__dirname, '../src/routes/MetaDetails/StreamsList/styles.less'), 'utf8');
    assert.match(less, /\.autoplay-status-reserve\s*\{\s*visibility:\s*hidden;\s*\}/);
    assert.match(less, />\s*span\s*\{\s*grid-area:\s*1\s*\/\s*1;\s*\}/);
});

test('pointerup outside or pointer cancellation needs no release callback or deferred status work', () => {
    for (const termination of ['pointerup outside', 'pointercancel']) {
        const h = harness(); h.render({ loading: false });
        drawStatus(h.render()).props.onPointerDownCapture({ pointerId: 1 });
        // Neither termination dispatches a source click. Cancellation is already terminal.
        h.render({ loading: false }); h.advance(10000);
        assert.equal(h.render().status, 'manual', termination);
        assert.equal(h.pendingTimers(), 0, termination);
        assert.equal(h.selected.length, 0, termination);
    }
});

test('keyboard interaction and explicit Choose source preserve immediate cancellation', () => {
    for (const activate of [
        tree => tree.props.onKeyDownCapture({ key: 'Enter' }),
        tree => button(tree).props.onClick({ type: 'click' }),
    ]) {
        const h = harness(); h.render({ loading: false });
        activate(drawStatus(h.render()));
        assert.equal(h.pendingTimers(), 0);
        assert.equal(h.render().status, 'manual');
        h.advance(10000);
        assert.equal(h.selected.length, 0);
    }
});

test('cancelled gestures cannot survive unmount or account reset into later episode selection', () => {
    const h = harness(); h.render({ loading: false });
    drawStatus(h.render()).props.onPointerDownCapture({ pointerId: 1 });
    h.render({ accountKey: 'account-b' }, false); h.advance(10000); h.flush();
    assert.equal(h.selected.length, 0);
    assert.equal(h.render().status, 'idle');
    h.render({ requestKey: 'new-account-episode' }); h.advance(350);
    assert.equal(h.selected.length, 1, 'A fresh user episode intent still selects normally');
    h.render({ requestKey: 'unmount-during-gesture' });
    drawStatus(h.render()).props.onPointerDownCapture({ pointerId: 2 });
    h.unmount(); h.advance(10000);
    assert.equal(h.pendingTimers(), 0);
    assert.equal(h.selected.length, 1);
});
