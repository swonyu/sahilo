const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const policy = require('../src/routes/Player/skipSegments');
const identity = { type: 'anime', id: 'kitsu:zero', videoId: 'kitsu:zero:0:0' };
const ranges = { intro: { startMs: 1000, endMs: 5000 }, outro: { startMs: 20000, endMs: 25000 } };
const storage = () => { const data = new Map(); return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }; };
for (const type of ['movie', 'series', 'anime']) test('manual skip identity supports exact ' + type + ' including custom and zero episode IDs', () => {
    const value = { ...identity, type, selected: { metaRequest: { path: { resource: 'meta', type, id: identity.id } }, streamRequest: { path: { resource: 'stream', type, id: identity.videoId } } } };
    assert.deepEqual(policy.getSkipIdentity(value), { ...identity, type });
    for (const name of ['metaRequest', 'streamRequest']) for (const field of ['resource', 'type', 'id']) {
        const wrong = structuredClone(value); wrong.selected[name].path[field] = 'foreign'; assert.equal(policy.getSkipIdentity(wrong), null);
    }
    assert.equal(policy.getSkipIdentity({ ...value, type: 'tv' }), null);
});
test('timings are explicit, ordered, nonoverlapping and bounded to the actual runtime', () => {
    assert.deepEqual(policy.validateSkipRanges(ranges, 30000), ranges);
    for (const value of [{ intro: { startMs: 0, endMs: 30000 } }, { intro: { startMs: -1, endMs: 5000 } },
        { intro: { startMs: 1000, endMs: 1000 } }, { outro: { startMs: 20000, endMs: 30001 } },
        { intro: ranges.intro, outro: { startMs: 4000, endMs: 25000 } }, { outro: { startMs: NaN, endMs: 30000 } }]) {
        assert.equal(policy.validateSkipRanges(value, 30000), null);
    }
    assert.deepEqual(policy.validateSkipRanges({ outro: { startMs: 25000, endMs: 30000 } }, 30000), { intro: null, outro: { startMs: 25000, endMs: 30000 } });
    assert.equal(policy.validateSkipRanges(ranges, Infinity), null);
});
test('timestamp entry accepts seconds and clock formats without partial or negative parses', () => {
    for (const [value, expected] of [['0', 0], ['90', 90000], ['1:30', 90000], ['01:02:03.25', 3723250], [' 0:05.001 ', 5001]]) assert.equal(policy.parseSkipTime(value), expected);
    for (const bad of ['', '-1', '1:99', '1:02:99', '00::02', '1e3', '15 seconds', '1.5:02', 'NaN']) assert.equal(policy.parseSkipTime(bad), null);
    for (const time of [0, 1000, 1234, 30000, 3723250]) assert.equal(policy.parseSkipTime(policy.formatSkipTime(time)), time);
});
test('saved timings are isolated by account, exact movie/episode and runtime, without source secrets', () => {
    const s = storage(), a = policy.getSkipStorageKey('account/a'), b = policy.getSkipStorageKey('account/b');
    assert.notEqual(a, b);
    assert.equal(policy.writeSkipSegments(s, a, { ...identity, streamUrl: 'https://private.example/token' }, 30000, ranges), true);
    assert.deepEqual(policy.readSkipSegments(s.getItem(a), identity, 30000), ranges);
    assert.equal(policy.readSkipSegments(s.getItem(b), identity, 30000), null);
    assert.equal(policy.readSkipSegments(s.getItem(a), { ...identity, videoId: 'kitsu:zero:0:1' }, 30000), null);
    assert.equal(policy.readSkipSegments(s.getItem(a), identity, 30001), null);
    assert.equal(s.getItem(a).includes('private.example'), false);
    assert.equal(policy.writeSkipSegments(s, a, identity, 30000, { intro: null, outro: null }), true);
    assert.equal(policy.readSkipSegments(s.getItem(a), identity, 30000), null);
});
test('malformed, overlarge and unavailable storage fail safely; history remains bounded', () => {
    for (const raw of ['{', '{}', '{"version":2,"entries":[]}', 'x'.repeat(256001)]) assert.equal(policy.readSkipSegments(raw, identity, 30000), null);
    const s = storage(), key = policy.getSkipStorageKey('bounded');
    for (let i = 0; i < 105; i++) assert.equal(policy.writeSkipSegments(s, key, { ...identity, videoId: String(i) }, 30000, ranges), true);
    assert.equal(JSON.parse(s.getItem(key)).entries.length, 100);
    assert.equal(policy.readSkipSegments(s.getItem(key), { ...identity, videoId: '0' }, 30000), null);
    assert.deepEqual(policy.readSkipSegments(s.getItem(key), { ...identity, videoId: '104' }, 30000), ranges);
    assert.equal(policy.writeSkipSegments({ getItem() { throw Error('blocked'); } }, key, identity, 30000, ranges), false);
    assert.equal(policy.getSkipStorageKey(null), null);
    assert.equal(policy.getSkipStorageKey('\ud800'), null);
});
function hookHarness() {
    const slots = [], events = new Map(), s = storage(); let cursor = 0, activeAccount = 'a';
    const react = { useCallback: fn => fn, useMemo: fn => fn(), useRef: value => { const i = cursor++; return slots[i] ||= { current: value }; },
        useLayoutEffect: fn => fn(), useSyncExternalStore: (_subscribe, read) => read() };
    const code = ts.transpileModule(fs.readFileSync(require.resolve('../src/routes/Player/useSkipSegments.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const module = { exports: {} }; const window = { localStorage: s, addEventListener: (name, fn) => events.set(name, fn), removeEventListener: name => events.delete(name), dispatchEvent: event => events.get(event.type)?.() };
    vm.runInNewContext(code, { module, exports: module.exports, window, Event: class Event { constructor(type) { this.type = type; } }, require(name) {
        if (name === 'react') return react; if (name === 'stremio/core/accountStorage') return { getActiveAccountId: () => activeAccount }; if (name === './skipSegments') return policy; throw Error(name);
    } });
    return { s, setAccount(value) { activeAccount = value; }, render(account = 'a', selected = identity, duration = 30000) { cursor = 0; return module.exports.default(account, selected, duration); } };
}
test('actual storage hook rejects stale episode, runtime and account save callbacks', () => {
    const h = hookHarness(), old = h.render(); assert.equal(old.save(ranges), true); assert.deepEqual(h.render().saved, ranges);
    h.render('a', { ...identity, videoId: 'next' }); assert.equal(old.save(ranges), false);
    const otherDuration = h.render('a', identity, 40000); h.render(); assert.equal(otherDuration.save(ranges), false);
    const current = h.render(); h.setAccount('b'); assert.equal(current.save(ranges), false); assert.equal(h.render().saved, null);
    assert.equal(h.render('b').saved, null);
});
function menuHarness(initial = {}) {
    const slots = []; let cursor = 0, tree, props = { saved: null, providerIntro: null, duration: 30000, currentTime: 5000, title: 'This episode', onSave: () => true, onClose: () => {}, ...initial };
    const react = { ...React, useState(value) { const i = cursor++; if (!(i in slots)) slots[i] = typeof value === 'function' ? value() : value; return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; }, useId: () => 'id-' + cursor++ };
    const module = { exports: {} }, filename = require.resolve('../src/routes/Player/SkipSegmentsMenu/SkipSegmentsMenu');
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, allowJs: true } }).outputText;
    vm.runInNewContext(code, { module, exports: module.exports, require(name) { if (name === 'react') return react; if (name === 'prop-types') return require('prop-types'); if (name === 'react-focus-lock') return { default: 'FocusLock' }; if (name === '../skipSegments') return policy; if (name === 'stremio/common/workspaceUiCopy') return require('../src/common/workspaceUiCopy'); if (name === './styles') return new Proxy({}, { get: (_, key) => key }); throw Error(name); } });
    const walk = x => Array.isArray(x) ? x.flatMap(walk) : x?.props ? [x, ...walk(x.props.children)] : [];
    const render = () => { cursor = 0; tree = module.exports(props); return tree; };
    render(); return { render, all: () => walk(tree), find: fn => walk(tree).find(fn), set(field, value) { walk(tree).find(x => x.type === 'input' && x.props['aria-label'] === field).props.onChange({ target: { value } }); render(); }, submit() { walk(tree).find(x => x.type === 'form').props.onSubmit({ preventDefault() {} }); render(); } };
}
test('actual timing form starts unknown, validates overlap and saves only explicit values', () => {
    const saves = [], h = menuHarness({ onSave: value => { saves.push(value); return true; } });
    assert.equal(h.all().filter(x => x.type === 'input').every(x => x.props.value === ''), true);
    h.set('Intro start', '1'); h.set('Intro end', '5'); h.set('Outro start', '4'); h.set('Outro end', '25'); h.submit();
    assert.equal(saves.length, 0); assert.ok(h.find(x => x.props.role === 'alert'));
    h.set('Outro start', '20'); h.submit(); assert.equal(saves.length, 1); assert.deepEqual(saves[0], ranges);
    assert.equal(h.find(x => x.props.role === 'alert'), undefined);
});
test('actual timing form uses the current clock and explicit endpoint, preserves failed-save feedback and keyboard Close', () => {
    let closed = 0; const h = menuHarness({ onSave: () => false, onClose: () => closed++ });
    h.find(x => x.props['aria-label'] === 'Use current time for outro start').props.onClick(); h.render();
    h.find(x => x.type === 'button' && x.props.children === 'Use video end for outro end').props.onClick(); h.render();
    assert.equal(h.find(x => x.props['aria-label'] === 'Outro start').props.value, '0:05');
    assert.equal(h.find(x => x.props['aria-label'] === 'Outro end').props.value, '0:30');
    h.submit(); assert.ok(h.find(x => x.props.role === 'alert').props.children.includes('Could not save'));
    const event = { key: 'Escape', stopPropagation() {}, preventDefault() { this.prevented = true; } };
    h.find(x => x.props.role === 'dialog').props.onKeyDown(event); assert.equal(closed, 1); assert.equal(event.prevented, true);
    const lock = h.find(x => x.type === 'FocusLock'); assert.equal(lock.props.autoFocus, true); assert.equal(lock.props.returnFocus.preventScroll, true);
});


test('saving only an outro keeps a provided intro provider-owned instead of disabling its automatic preference', () => {
    const saved = [], h = menuHarness({ providerIntro: { startMs: 1000, endMs: 5000 }, onSave: value => { saved.push(value); return true; } });
    h.set('Outro start', '20'); h.set('Outro end', '25'); h.submit();
    assert.equal(saved.length, 1); assert.equal(saved[0].intro, null);
    assert.deepEqual(saved[0].outro, ranges.outro);
});
