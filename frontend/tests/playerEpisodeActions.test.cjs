const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./helpers/playerEpisodeActionsHarness.cjs');

// Actual shared player episode row, hooks and Button handlers. Focus return,
// popup placement and native keyboard traversal remain compiled-browser gates.
function setup(overrides = {}) {
    const marked = [], seasons = [], selected = [];
    const h = harness();
    const props = {
        id: 'show:0:0', title: 'Prologue', season: 0, episode: 0,
        watched: false, progress: 0, selected: false, seasonWatched: false,
        deepLinks: { metaDetailsStreams: '#/detail/anime/show/show%3A0%3A0' },
        onSelect: () => selected.push(true),
        onMarkVideoAsWatched: (...args) => marked.push(args),
        onMarkSeasonAsWatched: (...args) => seasons.push(args),
        ...overrides,
    };
    h.render(props);
    return { h, props, marked, seasons, selected };
}
const actionButton = h => h.nodes('button', node => node.props['aria-label'] === 'Episode actions for Prologue')[0];
const primary = h => h.find(node => node.type === 'div' && node.props.role === 'button' && node.props.title === 'Prologue');
const menu = h => h.find(node => node.props.role === 'dialog');
const option = (h, key) => h.nodes('div', node => node.props.role === 'button' && node.props.title === key).at(-1);
const openWithPointer = h => {
    primary(h).props.onMouseUp({ nativeEvent: { button: 2 }, preventDefault() {} });
    h.render();
    assert.equal(h.env.popups.at(-1).open, true, 'the native right-click callback must open the menu');
};

for (const activation of ['explicit button', 'ContextMenu', 'Shift+F10']) {
    test('player episode actions open with ' + activation + ' without starting playback', () => {
        const { h, selected } = setup();
        if (activation === 'explicit button') {
            assert.ok(actionButton(h), 'a separate named native action control must exist');
            h.click(actionButton(h));
        } else {
            const event = h.key(primary(h), activation === 'ContextMenu' ? 'ContextMenu' : 'F10', { shiftKey: activation === 'Shift+F10' });
            assert.equal(event.defaultPrevented, true);
        }
        h.render();
        assert.ok(menu(h));
        assert.equal(menu(h).props['aria-label'], 'Episode actions for Prologue');
        assert.equal(h.env.popups.at(-1).portal, true);
        assert.equal(h.env.popups.at(-1).autoFocus, true);
        assert.equal(actionButton(h).props['aria-expanded'], true);
        assert.equal(h.env.navigationCalls.length, 0);
        assert.equal(selected.length, 0);
    });
}

for (const season of [undefined, null, NaN, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    test('player row never offers a bulk season action for unsupported season ' + String(season), () => {
        const { h, seasons } = setup({ season });
        openWithPointer(h);
        assert.equal(option(h, 'CTX_MARK_REST'), undefined);
        assert.equal(option(h, 'CTX_UNMARK_REST'), undefined);
        assert.equal(seasons.length, 0);
    });
}
test('live EPG does not offer a bulk episode-season action', () => {
    const { h } = setup({ isEpg: true, season: 1 });
    openWithPointer(h);
    assert.equal(option(h, 'CTX_MARK_REST'), undefined);
});
test('legacy rows without watched callbacks omit unsupported actions', () => {
    const { h } = setup({ onMarkVideoAsWatched: undefined, onMarkSeasonAsWatched: undefined });
    openWithPointer(h);
    assert.equal(option(h, 'CTX_MARK_WATCHED'), undefined);
    assert.equal(option(h, 'CTX_MARK_REST'), undefined);
    assert.ok(option(h, 'CTX_WATCH'), 'playback remains available');
});
test('player watched controls preserve exact episode and special season zero', () => {
    const { h, marked, seasons } = setup();
    openWithPointer(h);
    h.key(option(h, 'CTX_MARK_WATCHED'), 'Enter');
    h.render();
    assert.equal(marked.length, 1);
    assert.equal(marked[0][0].id, 'show:0:0');
    assert.equal(marked[0][1], false, 'the drawer owns toggling, so its existing current-value contract stays intact');
    assert.equal(menu(h), undefined);
    openWithPointer(h);
    h.key(option(h, 'CTX_MARK_REST'), ' ');
    h.render();
    assert.deepEqual(seasons, [[0, false]]);
    assert.equal(menu(h), undefined);
    assert.equal(h.env.navigationCalls.length, 0);
});
test('watched actions use the latest callback and season metadata', () => {
    const { h, props, marked, seasons } = setup({ season: 1 });
    openWithPointer(h);
    const nextMarked = [], nextSeasons = [];
    h.render({ ...props, season: 2, onMarkVideoAsWatched: (...args) => nextMarked.push(args), onMarkSeasonAsWatched: (...args) => nextSeasons.push(args) });
    h.click(option(h, 'CTX_MARK_WATCHED'));
    h.render();
    assert.equal(marked.length, 0);
    assert.equal(nextMarked.length, 1);
    openWithPointer(h);
    h.click(option(h, 'CTX_MARK_REST'));
    h.render();
    assert.equal(seasons.length, 0);
    assert.deepEqual(nextSeasons, [[2, false]]);
});
test('Watch in the player action dialog chooses the exact episode once and closes', () => {
    const { h, selected } = setup();
    openWithPointer(h);
    h.key(option(h, 'CTX_WATCH'), 'Enter');
    h.render();
    assert.equal(selected.length, 1);
    assert.equal(h.env.navigationCalls.length, 1);
    assert.equal(h.env.navigationCalls[0][0], '/detail/anime/show/show%3A0%3A0');
    assert.equal(h.env.navigationCalls[0][1].state.streamioEpisodeAutoplay.id, 'show:0:0');
    assert.equal(menu(h), undefined);
});
test('Watch retains direct-player fallback when no episode chooser exists', () => {
    const { h } = setup({ deepLinks: { player: '#/player/owned-fixture' } });
    openWithPointer(h);
    h.key(option(h, 'CTX_WATCH'), 'Enter');
    assert.equal(h.env.navigationCalls.length, 1);
    assert.equal(h.env.navigationCalls[0][0], '/player/owned-fixture');
});
test('route deactivation closes player episode actions without marking or navigating', () => {
    const { h, marked, seasons } = setup();
    openWithPointer(h);
    h.env.routeFocused = false;
    h.render();
    assert.equal(menu(h), undefined);
    assert.equal(h.env.navigationCalls.length, 0);
    assert.equal(marked.length, 0);
    assert.equal(seasons.length, 0);
});
for (const key of ['Enter', ' ']) {
    test('primary player episode activation remains available from ' + JSON.stringify(key), () => {
        const { h, selected } = setup();
        const event = h.key(primary(h), key);
        assert.equal(event.defaultPrevented, true);
        assert.equal(selected.length, 1);
        assert.equal(h.env.navigationCalls.length, 1);
        assert.equal(menu(h), undefined);
    });
}
