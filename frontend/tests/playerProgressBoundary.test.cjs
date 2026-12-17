const test = require('node:test');
const assert = require('node:assert/strict');
const { runProgressBoundaryScenario } = require('./helpers/playerProgressBoundaryHarness.cjs');

test('committed Player callbacks report only for the current route and source', async (t) => {
    const result = await runProgressBoundaryScenario();
    assert.equal(result.total, 10);
    assert.deepEqual(result.warnings, []);
    for (const observation of result.cases) {
        await t.test(observation.name, () => {
            assert.equal(observation.pass, true, JSON.stringify(observation));
        });
    }
});
