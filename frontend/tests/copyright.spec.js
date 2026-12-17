// Copyright (C) 2017-2023 Smart code 203358507

const fs = require('fs');
const path = require('path');
const { default: readdirp } = require('readdirp');
const { validateBaseline, inspectSource, licenseMatches } = require('./helpers/sourceProvenance.cjs');
const baseline = validateBaseline(require('./source-provenance-baseline.json'));
const imported = validateBaseline(require('./upstream-5.1.0-provenance.json'), { repository: 'https://github.com/Stremio/stremio-web' });

describe('source provenance', () => {
    test('retains the project license text', async () => {
        expect(licenseMatches(await fs.promises.readFile('LICENSE.md', 'utf8'), baseline)).toBe(true);
    });

    test.each(['js', 'less'])('%s notices and explicitly inventoried source', async (extension) => {
        let inspected = 0;
        const failures = [];
        for await (const { fullPath } of readdirp('src', { fileFilter: (entry) => entry.basename.endsWith(`.${extension}`) })) {
            inspected += 1;
            const filename = path.relative(process.cwd(), fullPath).split(path.sep).join('/');
            const result = inspectSource(filename, await fs.promises.readFile(fullPath, 'utf8'), baseline, [imported]);
            if (result.error) failures.push(`${filename}: ${result.error}`);
        }
        expect(inspected).toBeGreaterThan(0);
        expect(failures).toEqual([]);
    });
});
