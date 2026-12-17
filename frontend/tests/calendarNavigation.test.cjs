const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

// Run the actual hook with only React's effect boundary and browser/gamepad IO stubbed.
const source = ts.transpileModule(fs.readFileSync(require.resolve('../src/services/GamepadNavigation/useVerticalNavGamepadNavigation.tsx'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const appSource = fs.readFileSync(require.resolve('../src/App/App.js'), 'utf8');
const routeDeclaration = appSource.match(/const NAVIGATE_TABS_ROUTES = \[[^;]+;/);
assert.ok(routeDeclaration, 'App must expose its numeric navigation destinations');
const appRoutes = vm.runInNewContext(`${routeDeclaration[0]} NAVIGATE_TABS_ROUTES;`);
const shortcut = require('../src/common/Shortcuts/shortcuts.json').flatMap(group => group.shortcuts || []).find(item => item.name === 'navigateTabs');

function harness(initialRoute) {
    const handlers = new Map(), events = [], removed = [];
    let cleanup;
    const gamepad = {
        on(button, route, handler) { handlers.set(`${button}:${route}`, handler); },
        off(button, route) { handlers.delete(`${button}:${route}`); removed.push(`${button}:${route}`); },
    };
    const module = { exports: {} };
    vm.runInNewContext(source, {
        module, exports: module.exports,
        require(name) {
            if (name === 'react') return { useEffect(effect) { cleanup = effect(); } };
            if (name === '../GamepadContext') return { useGamepad: () => gamepad };
            throw new Error(`Unexpected hook dependency: ${name}`);
        },
        KeyboardEvent: class { constructor(type, options) { this.type = type; Object.assign(this, options); } },
        document: { dispatchEvent(event) { events.push(event); } },
    });
    const render = route => { cleanup?.(); module.exports.default({ current: null }, route); };
    render(initialRoute);
    return {
        events, handlers, removed, render,
        press(button, route) { const handler = handlers.get(`${button}:${route}`); assert.ok(handler, `Missing ${button} handler for ${route}`); handler(); },
        close() { cleanup?.(); },
    };
}

function expectNavigation(h, button, route, key, destination) {
    const count = h.events.length;
    h.press(button, route);
    assert.equal(h.events.length, count + 1);
    const event = h.events.at(-1);
    assert.equal(event.type, 'keydown');
    assert.equal(event.key, key);
    assert.equal(event.code, `Digit${key}`);
    assert.equal(event.bubbles, true);
    assert.ok(shortcut.combos.flat().includes(event.key), 'emitted key must be registered');
    assert.equal(appRoutes[Number(event.key) - 1], destination, 'emitted key must resolve to the intended App route');
}

test('gamepad restores Calendar while preserving existing Addons and Settings shortcuts', () => {
    const h = harness('library');
    expectNavigation(h, 'buttonRT', 'library', '6', '/calendar');
    h.render('calendar');
    expectNavigation(h, 'buttonRT', 'calendar', '4', '/addons');
    h.render('addons');
    assert.equal(h.handlers.has('buttonRT:library'), false);
    expectNavigation(h, 'buttonRT', 'addons', '5', '/settings');
    h.render('settings');
    const count = h.events.length;
    h.press('buttonRT', 'settings');
    assert.equal(h.events.length, count, 'Settings remains the last destination');
    h.close();
    assert.equal(h.handlers.size, 0);
});

test('gamepad moves Settings → Addons → Calendar → Library', () => {
    const h = harness('settings');
    expectNavigation(h, 'buttonLT', 'settings', '4', '/addons');
    h.render('addons');
    expectNavigation(h, 'buttonLT', 'addons', '6', '/calendar');
    h.render('calendar');
    expectNavigation(h, 'buttonLT', 'calendar', '3', '/library');
    h.close();
});

test('unchanged Board and Discover transitions retain their numeric destinations', () => {
    const h = harness('board');
    expectNavigation(h, 'buttonRT', 'board', '2', '/discover');
    h.render('discover');
    expectNavigation(h, 'buttonLT', 'discover', '1', '/');
    expectNavigation(h, 'buttonRT', 'discover', '3', '/library');
    h.close();
});

test('unknown routes do not emit numbered menu navigation', () => {
    for (const route of ['unknown']) {
        const h = harness(route);
        h.press('buttonLT', route);
        h.press('buttonRT', route);
        assert.equal(h.events.length, 0);
        h.close();
    }
});
