// Execute the real notification component with the real Player wheel callback.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const ts = require('typescript');
const harness = require('./helpers/playerEpisodeActionsHarness.cjs');
const playerFile = path.join(__dirname, '../src/routes/Player/Player.js');
const source = fs.readFileSync(playerFile, 'utf8');
const ast = ts.createSourceFile(playerFile, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX);
const callbacks = [];
function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'onWheel') callbacks.push(node.initializer.getText(ast));
    ts.forEachChild(node, visit);
}
visit(ast);
assert.equal(callbacks.length, 1, 'Use the unique real player volume handler');

for (const type of ['error', 'info']) test(`${type} notification scrolling does not change player volume or disable native scrolling`, () => {
    const h = harness({}, 'common/Toast/ToastItem/ToastItem.js');
    h.render({ type, title: 'Subtitle import', message: 'A long notification body', onClose() {} });
    const card = h.find(node => node.props.role === (type === 'error' ? 'alert' : 'status'));
    const content = h.find(node => node.type === 'button' && node.props.className === 'content-button');
    assert.ok(card && content);
    const requested = [];
    const moduleObject = { exports: {} };
    vm.runInNewContext('module.exports = ' + callbacks[0], { module: moduleObject, menusOpen: false,
        video: { state: { volume: 80 } }, onVolumeChangeRequested: value => requested.push(value), Math });
    const event = { deltaY: 35, target: { closest: () => card }, stopped: false, prevented: false,
        stopPropagation() { this.stopped = true; }, preventDefault() { this.prevented = true; } };
    content.props.onWheel?.(event);
    if (!event.stopped) card.props.onWheel?.(event);
    if (!event.stopped) moduleObject.exports(event);
    assert.deepEqual(requested, [], 'Notification wheel input must not reach the real player volume action');
    assert.equal(event.stopped, true);
    assert.equal(event.prevented, false, 'The notification remains natively scrollable');
    const pointer = { stopped: false, stopPropagation() { this.stopped = true; } };
    card.props.onMouseDown?.(pointer);
    assert.equal(pointer.stopped, true, 'Card padding also isolates player pointer holds');
});
