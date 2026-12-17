const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { loadActualModule } = require('./helpers/actualModuleHarness.cjs');

// Exercise the complete current hook and Guide with their real EPG conversions.
// Only model transport, viewport IO and unrelated child components are controlled.
// Synthetic provider details below are never real credentials.
const DAY = '2026-11-17';
const NOW = Date.parse(DAY + 'T12:00:00Z');
const PRIVATE_DETAIL = 'https://owned-fixture.invalid/guide?token=SYNTHETIC_EPG_TOKEN_OWNED upstream detail';
const GENERIC = 'The programme guide could not load. Try again.';
const constants = loadActualModule('common/EPG/constants.ts');
const epg = { ...constants, ...loadActualModule('common/EPG/utils.ts', { './constants': constants }) };
const noop = () => {};
const channel = {
    channel: { id: 'owned-channel', type: 'tv', name: 'Owned fixture channel', logo: null, poster: null },
    deepLinks: { metaDetailsStreams: '#/detail/tv/owned-channel' },
    shows: [{ id: 'owned-show', title: 'Owned fixture programme', startTime: DAY + 'T11:00:00Z', endTime: DAY + 'T13:00:00Z' }],
};

function hookView(catalog, channels = []) {
    const actions = [], effects = [];
    const request = { base: 'https://owned-fixture.invalid/manifest.json',
        path: { resource: 'catalog', type: 'tv', id: 'owned', extra: [['genre', 'News']] } };
    const model = { catalog, channels, selected: { request, date: DAY, day: { start: DAY + 'T00:00:00Z', end: '2026-11-18T00:00:00Z' } },
        selectable: { nextPage: null, today: DAY } };
    const hook = loadActualModule('routes/Discover/useLiveTvGuide.ts', {
        react: { useCallback: fn => fn, useMemo: fn => fn(), useEffect: fn => effects.push(fn) },
        'stremio/core': { useCore: () => ({ transport: { dispatch: (...args) => actions.push(args) } }) },
        'stremio/common': { useModelState: () => model },
        'stremio/common/useRouteFocused': { useRouteActive: () => true },
        'stremio/common/EPG': { ...epg, useLiveRefresh: () => NOW },
    }).default;
    const view = hook({ selected: { request } }, DAY, true);
    effects.forEach(fn => fn());
    return { view, actions, request };
}

function renderGuide(view, translated = {}) {
    const buttons = [], translationCalls = [];
    const Guide = loadActualModule('routes/Discover/Guide/Guide.tsx', {
        react: React,
        'react-i18next': { useTranslation: () => ({ t: (key, options) => {
            translationCalls.push({ key, options });
            return translated[key] ?? options?.defaultValue ?? ({ TRY_AGAIN: 'Try again', NO_STREAM: 'No channels', STREAM_LOADING: 'Loading' }[key] || key);
        } }) },
        'stremio/components': { Button: ({ children, onClick, ...props }) => {
            buttons.push({ onClick, children });
            return React.createElement('button', { type: 'button', ...props }, children);
        } },
        'stremio/common/EPG': epg,
        './useGuideViewport': () => ({
            viewportRef: { current: null }, headerRef: { current: null }, channelColumnRef: { current: null },
            viewport: { left: 0, top: 0, width: 900, height: 500, minTickWidth: 100 },
            pixelsPerHour: 240, zoom: noop, scrollToTime: noop,
        }),
        './Header': () => null, './ChannelColumn': () => null,
        './Row': ({ channel }) => React.createElement('span', null, channel.name),
        './Skeleton': () => React.createElement('span', null, 'Loading fixture'),
    }).default;
    const html = renderToStaticMarkup(React.createElement(Guide, {
        ...view, selectedProgram: null, onProgramClick: noop, onProgramFocus: noop,
    }));
    return { html, buttons, translationCalls };
}

for (const [name, content] of [
    ['tagged transport error', { type: 'Env', content: { code: 503, message: PRIVATE_DETAIL } }],
    ['legacy string error', PRIVATE_DETAIL],
]) {
    test(name + ' never reaches the guide UI as a URL, token or transport detail', () => {
        const h = hookView([{ type: 'Err', content }]);
        const rendered = renderGuide(h.view);
        assert.deepEqual({
            safeHook: !String(h.view.error).includes(PRIVATE_DETAIL),
            safeMarkup: !rendered.html.includes(PRIVATE_DETAIL),
        }, { safeHook: true, safeMarkup: true });
        assert.doesNotMatch(rendered.html, /owned-fixture\.invalid|SYNTHETIC_EPG_TOKEN|upstream detail/);
        assert.ok(rendered.html.includes(GENERIC));
        assert.ok(rendered.buttons.some(button => button.children === 'Try again'));
    });
}

test('a later page failure preserves loaded channels and the exact retry dispatch', () => {
    const h = hookView([{ type: 'Ready', content: null }, { type: 'Err', content: PRIVATE_DETAIL }], [channel]);
    const rendered = renderGuide(h.view);
    assert.match(rendered.html, /Owned fixture channel/);
    assert.ok(rendered.html.includes(GENERIC));
    assert.doesNotMatch(rendered.html, /SYNTHETIC_EPG_TOKEN/);
    rendered.buttons.find(button => button.children === 'Try again').onClick();
    assert.equal(JSON.stringify(h.actions.at(-1)), JSON.stringify([
        { action: 'LiveTvGuide', args: { action: 'Retry' } }, 'live_tv_guide',
    ]));
    assert.equal(JSON.stringify(h.actions[0][0].args.args.request), JSON.stringify(h.request),
        'the failure message must not alter selected catalogue/filter ownership');
});

test('safe-looking provider messages and internal error codes are still treated as provider data', () => {
    for (const content of [{ type: 'Env', content: { code: 503, message: 'PROVIDER_SUPPLIED_WORDING' } }, 'EmptyContent', 'PROVIDER_TIMEOUT']) {
        const h = hookView([{ type: 'Err', content }]);
        const rendered = renderGuide(h.view);
        assert.ok(rendered.html.includes(GENERIC));
        assert.doesNotMatch(rendered.html, /PROVIDER_SUPPLIED_WORDING|EmptyContent|PROVIDER_TIMEOUT/);
    }
});

test('the Guide renders localizable application copy even if a caller passes raw error text', () => {
    const view = hookView([{ type: 'Ready', content: null }]).view;
    const rendered = renderGuide({ ...view, error: PRIVATE_DETAIL }, { LIVE_TV_GUIDE_UNAVAILABLE: 'Localized guide unavailable.' });
    assert.match(rendered.html, /Localized guide unavailable/);
    assert.doesNotMatch(rendered.html, /SYNTHETIC_EPG_TOKEN|owned-fixture\.invalid/);
    assert.ok(rendered.translationCalls.some(call => call.key === 'LIVE_TV_GUIDE_UNAVAILABLE' && call.options?.defaultValue === GENERIC));
});

test('ready-empty and loading states retain their existing meaning without an error or retry', () => {
    const empty = hookView([{ type: 'Ready', content: null }]).view;
    assert.equal(empty.error, null); assert.equal(empty.loading, false);
    const emptyUi = renderGuide(empty);
    assert.match(emptyUi.html, /No channels/); assert.ok(!emptyUi.html.includes(GENERIC));
    assert.equal(emptyUi.buttons.length, 0);
    const loading = hookView([{ type: 'Loading' }]).view;
    assert.equal(loading.error, null); assert.equal(loading.loading, true);
    const loadingUi = renderGuide(loading);
    assert.match(loadingUi.html, /Loading fixture/); assert.ok(!loadingUi.html.includes(GENERIC));
    assert.equal(loadingUi.buttons.length, 0);
});

test('successful guide data keeps programmes and removes failure UI', () => {
    const h = hookView([{ type: 'Ready', content: null }], [channel]);
    assert.equal(h.view.error, null);
    assert.equal(h.view.programs['owned-channel'][0].title, 'Owned fixture programme');
    const rendered = renderGuide(h.view);
    assert.match(rendered.html, /Owned fixture channel/);
    assert.ok(!rendered.html.includes(GENERIC));
    assert.equal(rendered.buttons.length, 0);
});
