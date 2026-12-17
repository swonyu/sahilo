const test = require('node:test');
const assert = require('node:assert/strict');
const { createTimeoutAbort } = require('../src/routes/Books/booksAsync');
test('catalog timeout sets failure before abort; cleanup cancels a pending timeout', () => {
    let callback, cleared, failed = false, aborted = false;
    const timers = { setTimeout(fn, delay) { assert.equal(delay, 10000); callback = fn; return 41; }, clearTimeout(id) { cleared = id; } };
    const controller = { abort() { aborted = true; } };
    const pending = createTimeoutAbort(controller, () => { failed = true; }, 10000, timers);
    callback(); assert.equal(pending.expired, true); assert.equal(failed, true); assert.equal(aborted, true);
    pending.dispose(); assert.equal(cleared, 41);
});
