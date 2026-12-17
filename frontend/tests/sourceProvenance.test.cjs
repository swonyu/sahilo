const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { validateBaseline, inspectSource, licenseMatches, sha256 } = require('./helpers/sourceProvenance.cjs');
const baseline = require('./source-provenance-baseline.json');
const upstream = Object.entries(baseline.files).find(([, value]) => value.upstreamNotice);
const inherited = Object.keys(baseline.files).find((key) => baseline.files[key].upstreamNotice === null);
const notice = '// Streamio Test additions, 2026. GPL-2.0; see frontend/LICENSE.md.';

test('baseline explicitly inventories existing notices and inherited headerless source', () => {
    assert.equal(validateBaseline(baseline), baseline);
    const records = Object.values(baseline.files);
    assert.equal(records.length, 414);
    assert.equal(records.filter((record) => record.upstreamNotice).length, 321);
    assert.equal(records.filter((record) => record.upstreamNotice === null).length, 93);
    assert.equal(baseline.commit, '046463ad5f6981f95e1395e9f32f8e9f7c7ecc66');
});

test('existing upstream notice must remain even if a project notice is added', () => {
    const [filename, record] = upstream;
    assert.equal(inspectSource(filename, record.upstreamNotice + '\r\nconst x = 1;', baseline).kind, 'preserved-upstream');
    assert.equal(inspectSource(filename, notice + '\n' + record.upstreamNotice, baseline).kind, 'preserved-upstream');
    assert.equal(inspectSource(filename, notice, baseline).kind, 'missing-notice');
    assert.equal(inspectSource(filename, `const fake = ${JSON.stringify(record.upstreamNotice)};`, baseline).kind, 'missing-notice');
});

test('inherited source is not falsely assigned upstream authorship', () => {
    assert.equal(inspectSource(inherited, 'const original = true;', baseline).kind, 'inherited-snapshot');
    assert.equal(inspectSource(inherited, notice, baseline).kind, 'inherited-snapshot');
    assert.equal(inspectSource(inherited, upstream[1].upstreamNotice, baseline).kind, 'unsupported-claim');
});

test('new source needs accurate project provenance rather than a wildcard exemption', () => {
    const filename = 'src/routes/Books/NewReader.js';
    assert.equal(inspectSource(filename, notice + '\nconst x = 1;', baseline).kind, 'project-addition');
    assert.equal(inspectSource(filename, 'const x = 1;', baseline).kind, 'unclassified');
    assert.equal(inspectSource(filename, upstream[1].upstreamNotice, baseline).kind, 'unsupported-claim');
    assert.equal(inspectSource(filename, `const fake = ${JSON.stringify(notice)};`, baseline).kind, 'unclassified');
});

test('unsupported upstream claims cannot hide behind project notices or indentation', () => {
    const claim = upstream[1].upstreamNotice;
    assert.equal(inspectSource('src/NewReader.js', notice + '\n' + claim, baseline).kind, 'unsupported-claim');
    assert.equal(inspectSource(inherited, '    ' + claim + '\nconst x = 1;', baseline).kind, 'unsupported-claim');
    assert.equal(inspectSource('src/NewReader.js', notice + '\n/*\n * ' + claim.slice(3) + '\n */', baseline).kind, 'unsupported-claim');
});

test('template strings and executable source cannot impersonate leading notices', () => {
    const [filename, record] = upstream;
    const fake = 'const x = `\n' + record.upstreamNotice + '\n`;';
    assert.equal(inspectSource(filename, fake, baseline).kind, 'missing-notice');
    assert.equal(inspectSource(filename, 'const x = 1;\n' + record.upstreamNotice, baseline).kind, 'missing-notice');
    assert.equal(inspectSource('src/NewReader.js', 'const x = `\n' + notice + '\n`;', baseline).kind, 'unclassified');
});

test('leading line and block notices retain content across whitespace and line endings', () => {
    const [filename, record] = upstream;
    assert.equal(inspectSource(filename, '\uFEFF\n    ' + record.upstreamNotice + '\r\nconst x = 1;', baseline).kind, 'preserved-upstream');
    assert.equal(inspectSource(filename, '/*\n * ' + record.upstreamNotice.slice(3) + '\n */\nconst x = 1;', baseline).kind, 'preserved-upstream');
    assert.equal(inspectSource('src/NewReader.js', '/* ' + notice.slice(3) + ' */\nconst x = 1;', baseline).kind, 'project-addition');
    assert.equal(inspectSource(filename, '/* ' + record.upstreamNotice.slice(3), baseline).kind, 'invalid');
});

test('unknown paths and malformed manifest fields fail closed', () => {
    assert.equal(inspectSource('src/../other.js', notice, baseline).kind, 'invalid');
    assert.equal(inspectSource('outside.js', notice, baseline).kind, 'invalid');
    assert.equal(inspectSource('src/new.js', null, baseline).kind, 'invalid');
    const copy = structuredClone(baseline);
    copy.files[inherited].sourceSha256 = [copy.files[inherited].sourceSha256];
    assert.throws(() => validateBaseline(copy), /Invalid provenance entry/);
    copy.files[inherited].sourceSha256 = 'a'.repeat(64);
    copy.files[inherited].upstreamNotice = [];
    assert.throws(() => validateBaseline(copy), /Invalid provenance entry/);
    assert.throws(() => validateBaseline({ ...baseline, files: {} }), /file inventory/);
});

test('license retention ignores line endings but detects text changes', () => {
    const content = fs.readFileSync(path.resolve(__dirname, '../LICENSE.md'), 'utf8');
    assert.equal(licenseMatches(content, baseline), true);
    assert.equal(licenseMatches(content.replace(/\r?\n/g, '\r\n'), baseline), true);
    assert.equal(licenseMatches(content + '\nChanged license', baseline), false);
    assert.equal(sha256(content.replace(/\r\n/g, '\n')), baseline.licenseSha256NormalizedLF);
});
