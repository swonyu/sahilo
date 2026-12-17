const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./helpers/detailsFlowHarness.cjs');
function setup() {
    const marked = [], seasons = [], selected = [], h = harness('routes/Details/Videos/Video.tsx');
    const props = { video: { id: 'show:0:0', title: 'The Return', season: 0, episode: 0, watched: false, progress: 0,
        deepLinks: { metaDetailsStreams: '#/detail/series/show/show%3A0%3A0' } }, selected: false, seasonWatched: false, minutesLeft: null,
        onSelect: () => selected.push(true), onMarkVideoWatched: (...x) => marked.push(x), onMarkSeasonWatched: (...x) => seasons.push(x) };
    h.render(props); assert.doesNotMatch(JSON.stringify(h.nodes('div')), /The Return/, 'unseen spoiler titles never reach attributes'); return { h, marked, seasons, selected, props };
}
const primary = h => h.find(x => x.type === 'div' && x.props.role === 'button' && x.props.title === 'S0 E0');
const actions = h => h.nodes('button', x => x.props['aria-label'] === 'Episode actions for S0 E0')[0];
const dialog = h => h.find(x => x.props.role === 'dialog' && x.props['aria-label'] === 'Episode actions for S0 E0');
for (const variant of ['explicit button', 'ContextMenu', 'Shift+F10']) test('episode actions open by ' + variant + ' without selecting playback', () => {
    const { h, selected } = setup();
    if (variant === 'explicit button') { assert.ok(actions(h), 'a visible named native action button exists'); h.click(actions(h)); }
    else { const e = h.key(primary(h), variant === 'ContextMenu' ? 'ContextMenu' : 'F10', { shiftKey: variant !== 'ContextMenu' }); assert.equal(e.defaultPrevented, true); }
    h.render(); assert.ok(dialog(h)); assert.equal(h.env.navigationCalls.length, 0); assert.equal(selected.length, 0);
    assert.equal(h.env.popups.at(-1).portal, true); assert.equal(h.env.popups.at(-1).autoFocus, true, 'existing Popup focus-lock/return-focus contract is requested');
});
test('keyboard action controls dispatch only the intended zero episode/season and close the dialog', () => {
    const { h, marked, seasons } = setup(); assert.ok(actions(h)); h.click(actions(h)); h.render();
    const mark = h.find(x => x.type === 'div' && x.props.title === 'CTX_MARK_WATCHED'); h.key(mark, 'Enter'); h.render();
    assert.equal(marked.length, 1); assert.equal(marked[0][0].id, 'show:0:0'); assert.equal(marked[0][0].released, undefined); assert.equal(marked[0][1], true); assert.equal(dialog(h), undefined);
    h.click(actions(h)); h.render(); const season = h.find(x => x.type === 'div' && x.props.title === 'CTX_MARK_REST'); h.key(season, ' '); h.render();
    assert.deepEqual(seasons, [[0, true]]); assert.equal(h.env.navigationCalls.length, 0);
});
test('ordinary primary activation and right-click menu access remain separate', () => {
    const { h, selected } = setup(); h.click(primary(h)); assert.equal(h.env.navigationCalls.length, 1); assert.equal(selected.length, 1);
    primary(h).props.onMouseUp({ nativeEvent: { button: 2 }, preventDefault() {} }); h.render(); assert.ok(dialog(h)); assert.equal(h.env.navigationCalls.length, 1);
    h.env.popups.at(-1).onCloseRequest(); h.render(); assert.equal(dialog(h), undefined);
});
test('route deactivation closes the episode action dialog without dispatching or playing', () => {
    const { h } = setup(); assert.ok(actions(h)); h.click(actions(h)); h.render(); h.env.routeFocused = false; h.render();
    assert.equal(dialog(h), undefined); assert.equal(h.env.navigationCalls.length, 0); assert.equal(h.env.dispatches.length, 0);
});

for (const key of ['Enter', ' ']) test('primary episode activation remains available from ' + JSON.stringify(key), () => {
    const { h, selected } = setup(); const event = h.key(primary(h), key);
    assert.equal(event.defaultPrevented, true); assert.equal(selected.length, 1); assert.equal(h.env.navigationCalls.length, 1);
    assert.equal(dialog(h), undefined);
});
