const test = require('node:test');
const assert = require('node:assert/strict');
const { canAccessAddons, getVisibleNavigationTabs, getAddonsRouteDecision } = require('../src/common/addonsAccess');

const tabs = [
    { id: 'board' },
    { id: 'calendar' },
    { id: 'books' },
    { id: 'addons' },
    { id: 'settings' },
];

test('server-reported owner capability shows Addons navigation and permits its route', () => {
    const access = { websiteAccount: true, workspaceAccess: { atlas: true } };
    assert.equal(canAccessAddons(access), true);
    assert.equal(getAddonsRouteDecision(access), 'render');
    assert.deepEqual(getVisibleNavigationTabs(tabs, access).map(({ id }) => id),
        ['board', 'calendar', 'books', 'addons', 'settings']);
});

test('website viewers cannot see or directly open shared Addons', () => {
    const access = { websiteAccount: true, workspaceAccess: { atlas: false } };
    assert.equal(canAccessAddons(access), false);
    assert.equal(getAddonsRouteDecision(access), 'redirect');
    assert.deepEqual(getVisibleNavigationTabs(tabs, access).map(({ id }) => id),
        ['board', 'calendar', 'books', 'settings']);
});

test('missing or failed workspace access fails closed for website accounts', () => {
    for (const workspaceAccess of [null, undefined, {}, { atlas: 'true' }]) {
        const access = { websiteAccount: true, workspaceAccess };
        assert.equal(canAccessAddons(access), false);
        assert.equal(getAddonsRouteDecision(access), 'redirect');
        assert.deepEqual(getVisibleNavigationTabs(tabs, access).map(({ id }) => id),
            ['board', 'calendar', 'books', 'settings']);
    }
});

test('non-website Stremio accounts retain their personal Addons route and navigation', () => {
    const access = { websiteAccount: false, workspaceAccess: null };
    assert.equal(canAccessAddons(access), true);
    assert.equal(getAddonsRouteDecision(access), 'render');
    assert.deepEqual(getVisibleNavigationTabs(tabs, access).map(({ id }) => id),
        ['board', 'calendar', 'books', 'addons', 'settings']);
});

test('navigation filtering leaves the supplied tab list and order unchanged', () => {
    const before = tabs.map(({ id }) => id);
    getVisibleNavigationTabs(tabs, { websiteAccount: true, workspaceAccess: { atlas: false } });
    assert.deepEqual(tabs.map(({ id }) => id), before);
});
