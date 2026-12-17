const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const babel = require('@babel/core');
const { parseSnapshot } = require('../src/App/DeploymentWarning/policy');
const copy = require('../src/translations/streamioSources.en.json').deployment;
const source = babel.transformSync(fs.readFileSync(process.env.DEPLOYMENT_WARNING_SOURCE || path.join(__dirname, '../src/App/DeploymentWarning/index.js'), 'utf8'), {
    configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-react')],
}).code;
const serverTime = 1_800_000_000_000;
const scheduledMessage = 'Streamio will update in two minutes. Playback may be interrupted.';

// Renders the real component after a modeled poll response; effects/network/timers
// are not executed. Status validation and English copy use the unchanged real modules.
function render(status, options = {}) {
    const deployment = { id: 'copy-test', revision: 2, status, message: scheduledMessage,
        targetVersion: '1.5.12', scheduledAt: options.scheduledAt ?? serverTime + 120000, expiresAt: serverTime + 600000 };
    const snapshot = status === null ? null : { deployment: parseSnapshot({ serverTime, deployment }), serverTime, receivedAt: 0 };
    const state = [snapshot, options.elapsed || 0, options.unavailable || false, options.dismissed || ''];
    let cursor = 0;
    const module = { exports: {} };
    vm.runInNewContext(source, { module, require(name) {
        if (name === 'react') return { ...React, useState: () => [state[cursor++], () => {}], useEffect() {} };
        if (name === 'stremio/common/interfaceLanguage') return { INTERFACE_LANGUAGE: 'en-US' };
        if (name === 'react-i18next') return { useTranslation: () => ({ i18n: { language: 'en-US' }, t: key => {
            assert.ok(key.startsWith('deployment.'));
            const value = copy[key.slice('deployment.'.length)];
            assert.equal(typeof value, 'string', 'copy must reuse an existing English translation');
            return value;
        } }) };
        if (name === 'stremio/translations/sourceLanguage') return require('../src/translations/sourceLanguage');
        if (name === './policy') return require('../src/App/DeploymentWarning/policy');
        if (name === './styles.less') return { banner: 'banner' };
        throw Error('Unexpected dependency: ' + name);
    } });
    return renderToStaticMarkup(module.exports());
}

for (const status of ['completed', 'cancelled']) {
    test(`${status} shows its terminal title and dismissal without inherited scheduling prose`, () => {
        const html = render(status);
        assert.ok(html.includes(copy[status + 'Title']));
        assert.ok(html.includes(copy.dismiss));
        assert.ok(html.includes('role="status"'));
        assert.ok(html.includes('aria-live="polite"'));
        assert.ok(!html.includes(scheduledMessage));
        assert.ok(!html.includes(copy.startsIn));
    });
    test(`${status} preserves unavailable detail when the status is stale`, () => {
        for (const options of [{ unavailable: true }, { elapsed: 45001 }]) {
            const html = render(status, options);
            assert.ok(html.includes(copy.unavailableTitle));
            assert.ok(html.includes(copy.unavailableDetail));
            assert.ok(!html.includes(scheduledMessage));
        }
    });
    test(`${status} preserves expiry and exact-revision dismissal`, () => {
        assert.equal(render(status, { elapsed: 600000 }), '');
        assert.equal(render(status, { dismissed: 'copy-test:2' }), '');
        assert.notEqual(render(status, { dismissed: 'copy-test:1' }), '');
    });
}
test('scheduled copy and countdown stay unchanged before and after the scheduled time', () => {
    const upcoming = render('scheduled');
    assert.ok(upcoming.includes(copy.scheduledTitle));
    assert.ok(upcoming.includes(scheduledMessage));
    assert.ok(upcoming.includes('2:00'));
    assert.ok(upcoming.includes('1.5.12'));
    const waiting = render('scheduled', { scheduledAt: serverTime - 1 });
    assert.ok(waiting.includes(copy.waitingTitle));
    assert.ok(waiting.includes(scheduledMessage));
    assert.ok(!waiting.includes(copy.startsIn));
});
test('maintenance retains operator message and existing interruption detail', () => {
    const html = render('maintenance');
    assert.ok(html.includes(copy.maintenanceTitle));
    assert.ok(html.includes(scheduledMessage));
    assert.ok(html.includes(copy.maintenanceDetail));
});
test('no snapshot still renders no banner', () => assert.equal(render(null), ''));
