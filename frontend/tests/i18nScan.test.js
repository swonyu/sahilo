const path = require('node:path');
const { scanDirectory, classifyEntries } = require('./helpers/translationScan.cjs');
const exceptions = require('./i18n-literal-exceptions.json');

const scanned = scanDirectory(path.join(__dirname, '../src'), path.join(__dirname, '..'));
const classified = classifyEntries(scanned.entries, exceptions);

describe('JSX translation boundary', () => {
    it('parses every scanned source file instead of silently skipping failures', () => {
        expect(scanned.errors).toEqual([]);
    });
    it('keeps literal exceptions exact and removes stale exceptions', () => {
        expect(classified.unused).toEqual([]);
    });
    if (classified.missing.length) {
        it.each(classified.missing)('translates "$string" in $file:$line', (entry) => {
            expect(entry.string).toBeFalsy();
        });
    } else {
        it('contains no unapproved hardcoded JSX text', () => {
            expect(classified.missing).toEqual([]);
        });
    }
});
