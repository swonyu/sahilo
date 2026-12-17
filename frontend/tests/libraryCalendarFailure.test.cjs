const test = require('node:test');
const assert = require('node:assert/strict');
const { mountActualComponent, loadActualModule, nodes } = require('./helpers/actualModuleHarness.cjs');

const Component = Object.fromEntries(['Selector','Table','List','Details','Placeholder','BottomSheet','Button','Item','ItemPlaceholder'].map(name=>[name, Symbol(name)]));
const now = { year: 2026, month: 11, day: 17 };
const monthInfo = { today: 17, days: 30, firstWeekday: 0 };
const episode = { id: 'owned-episode', name: 'Owned series', title: 'Owned episode', deepLinks: { metaDetailsStreams: '#/detail/series/owned/owned-episode' } };
const emptyDays = () => [{ date: now, items: [] }, { date: { ...now, day: 18 }, items: [] }];
const text = tree => Array.isArray(tree) ? tree.map(text).join(' ') : tree && typeof tree === 'object' ? text(tree.children) : typeof tree === 'string' ? tree : '';
const raw = 'https://owned-fixture.invalid/meta?token=SYNTHETIC_CALENDAR_TOKEN_OWNED';

function fixture(metaItems, items = emptyDays()) {
    let model = { selected: now, selectable: { prev: {}, next: {} }, monthInfo, metaItems, items };
    let allowed = true;
    const profile = { auth: null, settings: { hideSpoilers: true } };
    const requests = []; let reloads = 0;
    const useCalendar = loadActualModule('routes/Calendar/useCalendar.ts', {
        react: { useMemo: f => f() },
        'stremio/common': { useModelState: args => { requests.push(args); return model; } },
    }).default;
    const render = mountActualComponent('routes/Calendar/LibraryCalendar.tsx', {
        'react-router': { useParams: () => ({ year: '2026', month: '11' }) },
        'stremio/common': { useMediaQuery: () => false, useProfile: () => profile, withCoreSuspender: x => x },
        'stremio/components': { BottomSheet: Component.BottomSheet },
        'stremio/common/useWorkspaceAccess': { __esModule: true, default: () => allowed ? { accountId: 'owned-fixture' } : false },
        './Selector': { __esModule: true, default: Component.Selector }, './Table': { __esModule: true, default: Component.Table },
        './List': { __esModule: true, default: Component.List }, './Details': { __esModule: true, default: Component.Details },
        './Placeholder': { __esModule: true, default: Component.Placeholder }, './useCalendar': { __esModule: true, default: useCalendar },
        './useCalendarDate': { __esModule: true, default: () => ({ toDayMonth: () => '17 November' }) },
    }, { window: { location: { reload: () => { reloads++; } }, localStorage: { clear: () => { throw Error('Recovery must preserve storage'); } } } });
    const list = mountActualComponent('routes/Calendar/List/List.tsx', {
        'stremio/components': { Button: Component.Button },
        './Item': { Item: Component.Item, ItemPlaceholder: Component.ItemPlaceholder },
    });
    return {
        render() {
            const tree = render();
            const row = nodes(tree).find(node => node.type === Component.List);
            return { tree, list: row ? list(row.attrs) : null };
        },
        update(next) { model = { ...model, ...next }; },
        deny() { allowed = false; },
        requests,
        reloads: () => reloads,
        close() { list.unmount(); render.unmount(); },
    };
}
function unavailable(result) {
    const tree = [result.tree, result.list];
    const status = nodes(tree).find(node => node.attrs?.role === 'status');
    assert.ok(status, 'metadata failure must have a visible status');
    assert.match(text(status), /episode details could not load/i);
    assert.doesNotMatch(text(tree), /No episodes this month|Add series to your library|SYNTHETIC_CALENDAR_TOKEN|owned-fixture\.invalid/);
}

test('actual Calendar hook and library/list render report all-provider failure instead of a successful empty month', () => {
    const h = fixture([{ type: 'Err', content: { type: 'Env', content: { code: 1, message: raw } } }]);
    unavailable(h.render());
    assert.equal(h.requests[0].model, 'calendar');
    assert.equal(h.requests[0].action.action, 'Load');
    assert.equal(h.requests[0].action.args.model, 'Calendar');
    assert.deepEqual(JSON.parse(JSON.stringify(h.requests[0].action.args.args)), { year: 2026, month: 11, day: null });
    h.close();
});
test('a failed library provider with a successful empty provider remains unavailable, never definitely empty', () => {
    const h = fixture([{ type: 'Ready', content: null }, { type: 'Err', content: raw }]);
    unavailable(h.render()); h.close();
});
test('partial metadata failure preserves loaded episode rows and describes the missing details safely', () => {
    const h = fixture([{ type: 'Ready', content: null }, { type: 'Err', content: raw }], [{ date: now, items: [episode] }]);
    const result = h.render(); const tree = result.list; unavailable(result);
    const kept = nodes(tree).find(node => node.type === Component.Item);
    assert.equal(kept.attrs.items[0].id, episode.id);
    h.close();
});
test('successful empty metadata retains the existing empty-month and discover guidance', () => {
    const h = fixture([{ type: 'Ready', content: null }]); const tree = h.render().list;
    assert.match(text(tree), /No episodes this month/); assert.match(text(tree), /Add series to your library/);
    assert.equal(nodes(tree).some(node => node.attrs?.role === 'status'), false);
    assert.equal(nodes(tree).filter(node => node.type === Component.Button).length, 1); h.close();
});
test('loading metadata keeps the existing placeholders without asserting an empty month', () => {
    const h = fixture([{ type: 'Loading' }]); const tree = h.render().list;
    assert.equal(nodes(tree).filter(node => node.type === Component.ItemPlaceholder).length, 3);
    assert.doesNotMatch(text(tree), /No episodes this month|could not load/); h.close();
});
test('a later successful model response removes unavailable feedback and restores normal rows', () => {
    const h = fixture([{ type: 'Err', content: raw }]); unavailable(h.render());
    h.update({ metaItems: [{ type: 'Ready', content: null }], items: [{ date: now, items: [episode] }] });
    const tree = h.render().list;
    assert.doesNotMatch(text(tree), /could not load|No episodes this month/);
    assert.equal(nodes(tree).find(node => node.type === Component.Item).attrs.items[0].id, episode.id);
    h.close();
});
test('workspace access remains required and unavailable feedback does not expose hidden library content', () => {
    const h = fixture([{ type: 'Err', content: raw }], [{ date: now, items: [episode] }]);
    h.deny(); const result = h.render();
    assert.equal(result.list, null);
    assert.equal(nodes(result.tree).filter(node => node.type === Component.Placeholder).length, 1);
    assert.doesNotMatch(text(result.tree), /Owned series|SYNTHETIC_CALENDAR_TOKEN|could not load/); h.close();
});
test('failed metadata with no day rows does not leave loading placeholders beneath the error', () => {
    const h = fixture([{ type: 'Err', content: raw }], []); const result = h.render(); const tree = result.list;
    unavailable(result);
    assert.equal(nodes(tree).filter(node => node.type === Component.ItemPlaceholder).length, 0); h.close();
});
test('metadata recovery uses the existing native page-reload contract without clearing stored data or dispatching an invented core action', () => {
    const h = fixture([{ type: 'Err', content: raw }]); const result = h.render();
    const recovery = nodes(result.tree).find(node => node.type === 'button' && text(node) === 'Reload calendar');
    assert.ok(recovery, 'the common calendar surface, not the phone-hidden side list, must own recovery');
    assert.equal(recovery.attrs.type, 'button');
    recovery.attrs.onClick(); assert.equal(h.reloads(), 1); assert.equal(h.requests.length, 1);
    h.update({ metaItems: [{ type: 'Ready', content: null }] });
    assert.equal(nodes(h.render().tree).some(node => node.type === 'button' && text(node) === 'Reload calendar'), false);
    h.deny(); assert.equal(nodes(h.render().tree).some(node => node.type === 'button' && text(node) === 'Reload calendar'), false);
    h.close();
});
test('partial loaded episodes remain available while another provider is still loading after a failure', () => {
    const h = fixture([{ type: 'Ready', content: null }, { type: 'Err', content: raw }, { type: 'Loading' }], [{ date: now, items: [episode] }]);
    const result = h.render(); unavailable(result);
    assert.equal(nodes(result.list).find(node => node.type === Component.Item)?.attrs.items[0].id, episode.id);
    assert.equal(nodes(result.list).filter(node => node.type === Component.ItemPlaceholder).length, 0);
    h.close();
});
