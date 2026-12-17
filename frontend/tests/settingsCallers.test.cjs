const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { getSettingsOwner } = require('../src/core/settingsUpdates');
const { loadSource } = require('./helpers/settingsCoreHarness.cjs');

function renderUpdater(queueSettingsUpdate, profile) {
    const notices = [], transport = {};
    const updater = loadSource('common/useSettingsUpdater.ts', {
        react: React, 'stremio/core/useCore': () => ({ transport }),
        'stremio/core/settingsUpdates': { getSettingsOwner, queueSettingsUpdate },
    }, { window: { dispatchEvent: event => notices.push(event) }, CustomEvent: class {
        constructor(type, { detail }) { this.type = type; this.detail = detail; }
    } }).default;
    let update;
    function Probe() { update = updater(profile); return null; }
    renderToStaticMarkup(React.createElement(Probe));
    return { update, notices, transport };
}

test('UI updater reports a lower-helper failure and resolves false without leaking an event-handler rejection', async () => {
    const h = renderUpdater(async () => { throw Error('fixture dispatch rejected'); }, { auth: null });
    assert.equal(await h.update({ hideSpoilers: true }), false);
    assert.equal(h.notices.length, 1);
    assert.equal(h.notices[0].type, 'streamio:notice');
    assert.match(h.notices[0].detail, /could not be saved.*retry/i);
});

test('UI updater keeps its rendered owner and does not show a failure notice for cancellation', async () => {
    const calls = [], profile = { auth: { user: { _id: 'rendered-owner' } } };
    const h = renderUpdater(async (...args) => { calls.push(args); return false; }, profile);
    profile.auth = { user: { _id: 'later-owner' } };
    assert.equal(await h.update({ hideSpoilers: true }), false);
    assert.equal(calls[0][0], h.transport);
    assert.equal(calls[0][1], 'rendered-owner');
    assert.equal(h.notices.length, 0);
});

function searchParamsFixture(result, requestedUrl = 'https://saved-server.example.invalid/') {
    const effects = [], notices = [], patches = [], actions = [];
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const profile = { auth: null, settings: { streamingServerUrl: 'https://previous-server.example.invalid/', hideSpoilers: true } };
    const react = { useState: value => [value, () => {}], useRef: value => ({ current: value }), useCallback: fn => fn,
        useEffect: fn => effects.push(fn), createElement: () => null };
    const Handler = loadSource('App/SearchParamsHandler.js', {
        react,
        'react-router': { createPath: loc => loc.pathname + loc.search, useLocation: () => ({ pathname: '/settings', search: '?streamingServerUrl=' + encodeURIComponent(requestedUrl) }) },
        'stremio/core': { useCore: () => ({ transport: { dispatch: action => { actions.push(action); return Promise.resolve(); } } }) },
        'stremio/common': { CONSTANTS: { DEFAULT_STREAMING_SERVER_URL: 'http://127.0.0.1:11470/' }, withCoreSuspender: component => component,
            useProfile: () => profile, useModelState: () => ({ streamingServerUrls: [{ url: requestedUrl }] }), useToast: () => ({ show: notice => notices.push(notice) }) },
        'stremio/common/useSettingsUpdater': { default: () => patch => { patches.push(patch); return pending; } },
        './StreamingServerUrlModal': { default: () => null },
    }, { window: { location: { origin: 'https://settings-fixture.invalid', search: '' } } });
    Handler(); effects.forEach(effect => effect());
    return { patches, actions, notices, async complete() { finish(result); await new Promise(setImmediate); } };
}

test('saved-server URL toast waits for a successful settings mutation and only sends its intended field', async () => {
    const h = searchParamsFixture(true);
    assert.equal(h.patches.length, 1); assert.equal(h.notices.length, 0); assert.equal(h.actions.length, 0);
    assert.deepEqual({ ...h.patches[0] }, { streamingServerUrl: 'https://saved-server.example.invalid/' });
    await h.complete(); assert.equal(h.notices.length, 1); assert.equal(h.notices[0].type, 'success');
});

test('cancelled URL selection produces no success toast and invalid URL protocols stay ignored', async () => {
    const cancelled = searchParamsFixture(false); await cancelled.complete(); assert.equal(cancelled.notices.length, 0);
    const invalid = searchParamsFixture(true, 'javascript:alert(1)');
    await invalid.complete(); assert.equal(invalid.patches.length, 0); assert.equal(invalid.actions.length, 0); assert.equal(invalid.notices.length, 0);
});
