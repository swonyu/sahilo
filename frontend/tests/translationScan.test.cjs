const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { collectJSXStrings, scanDirectory, classifyEntries } = require('./helpers/translationScan.cjs');
const file = 'src/App/Example.tsx';
const exception = { file, string: 'Atlas', maxOccurrences: 1, reason: 'Existing product name.' };
const entry = (string, filename = file) => ({ file: filename, line: 1, string });

test('finds JSX text, direct expressions, fragments, nested elements and non-Latin copy', () => {
    const entries = collectJSXStrings('const a = <><p>Hello</p>{"World"}<span>مرحبا</span><div>{"4K"}</div></>;', file);
    assert.deepEqual(entries.map((item) => item.string), ['Hello', 'World', 'مرحبا', '4K']);
    assert.ok(entries.every((item) => item.file === file && item.line === 1));
});
test('does not mistake translation calls, punctuation or attributes for direct visible text', () => {
    const entries = collectJSXStrings('const a = <p title="dynamic coverage elsewhere">{t("title")} × {" → "}</p>;', file);
    assert.deepEqual(entries, []);
});
test('limits an exception to its exact path, text and occurrence count', () => {
    const result = classifyEntries([entry('Atlas'), entry('Atlas'), entry('Atlas', 'src/Other.js'), entry('Atlas dashboard')], [exception]);
    assert.equal(result.allowed.length, 1);
    assert.deepEqual(result.missing.map((item) => [item.file, item.string]), [[file, 'Atlas'], ['src/Other.js', 'Atlas'], [file, 'Atlas dashboard']]);
    assert.deepEqual(result.unused, []);
});
test('reports stale exceptions for explicit review', () => {
    assert.equal(classifyEntries([], [exception]).unused.length, 1);
});
test('rejects ambiguous, unreasoned, wildcard and duplicate exceptions', () => {
    for (const invalid of [null, {}, { ...exception, file: 'src/../Other.js' }, { ...exception, file: 'src/*' },
        { ...exception, reason: '' }, { ...exception, maxOccurrences: 0 }, { ...exception, maxOccurrences: 1.5 },
        { ...exception, allowEverywhere: true }]) assert.throws(() => classifyEntries([], [invalid]));
    assert.throws(() => classifyEntries([], [exception, exception]), /Duplicate/);
});
test('fails closed on syntax errors and retains other file findings', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'streamio-translation-scan-'));
    try {
        fs.mkdirSync(path.join(root, 'src'));
        fs.writeFileSync(path.join(root, 'src/Good.tsx'), 'const a = <p>Translate this</p>;');
        fs.writeFileSync(path.join(root, 'src/Bad.tsx'), 'const a = <p>broken;');
        const result = scanDirectory(path.join(root, 'src'), root);
        assert.equal(result.errors.length, 1);
        assert.equal(result.errors[0].file, 'src/Bad.tsx');
        assert.equal(result.entries[0].string, 'Translate this');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test('records line locations and ignores source comments rather than widening exceptions', () => {
    const result = collectJSXStrings('// Atlas\nconst a = <p>Translate me</p>;', file);
    assert.deepEqual(result, [{ file, line: 2, string: 'Translate me' }]);
});
