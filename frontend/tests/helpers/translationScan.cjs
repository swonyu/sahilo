// Streamio project test support, licensed under GPL-2.0; see frontend/LICENSE.md.
const fs = require('node:fs');
const path = require('node:path');
const babel = require('@babel/core');

// Deliberately limited to visible JSX text and direct string children. Dynamic
// values, attributes and resource correctness need separate rendered-state tests.
function collectJSXStrings(code, file) {
    const ast = babel.parseSync(code, {
        babelrc: false,
        configFile: false,
        parserOpts: {
            sourceType: 'module',
            plugins: ['jsx', 'typescript', 'classProperties', 'objectRestSpread', 'optionalChaining', 'nullishCoalescingOperator'],
            errorRecovery: false,
        },
    });
    const entries = [];
    const meaningful = (value) => /[\p{L}\p{N}]/u.test(value);
    const record = (node, value) => {
        const string = value.trim();
        if (meaningful(string)) entries.push({ file, line: node.loc?.start.line || 0, string });
    };
    function visit(node, parent) {
        if (!node || typeof node !== 'object') return;
        if (node.type === 'JSXText') record(node, node.value);
        if (node.type === 'JSXExpressionContainer' && node.expression.type === 'StringLiteral' &&
            (parent?.type === 'JSXElement' || parent?.type === 'JSXFragment')) record(node, node.expression.value);
        for (const [key, value] of Object.entries(node)) {
            if (['loc', 'tokens', 'comments', 'leadingComments', 'trailingComments', 'innerComments'].includes(key)) continue;
            if (Array.isArray(value)) value.forEach((child) => visit(child, node));
            else if (value && typeof value === 'object') visit(value, node);
        }
    }
    visit(ast, null);
    return entries;
}

function scanDirectory(directory, root = path.dirname(directory)) {
    const entries = [];
    const errors = [];
    function walk(current) {
        for (const item of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            const absolute = path.join(current, item.name);
            if (item.isDirectory()) walk(absolute);
            else if (item.isFile() && /\.(js|jsx|ts|tsx)$/.test(item.name)) {
                const file = path.relative(root, absolute).split(path.sep).join('/');
                try { entries.push(...collectJSXStrings(fs.readFileSync(absolute, 'utf8'), file)); }
                catch (error) { errors.push({ file, error: error.message }); }
            }
        }
    }
    walk(directory);
    return { entries, errors };
}

function classifyEntries(entries, exceptions) {
    if (!Array.isArray(exceptions)) throw new Error('Translation exceptions must be an array');
    const byKey = new Map();
    for (const exception of exceptions) {
        if (!exception || Object.keys(exception).sort().join(',') !== 'file,maxOccurrences,reason,string' ||
            typeof exception.file !== 'string' || !/^src\/[\w/.-]+\.(js|jsx|ts|tsx)$/.test(exception.file) ||
            exception.file.split('/').includes('..') || typeof exception.string !== 'string' || !exception.string.trim() ||
            typeof exception.reason !== 'string' || !exception.reason.trim() ||
            !Number.isSafeInteger(exception.maxOccurrences) || exception.maxOccurrences < 1) {
            throw new Error('Invalid exact translation exception');
        }
        const key = JSON.stringify([exception.file, exception.string]);
        if (byKey.has(key)) throw new Error('Duplicate translation exception');
        byKey.set(key, { ...exception, observed: 0 });
    }
    const allowed = [];
    const missing = [];
    for (const entry of entries) {
        const exception = byKey.get(JSON.stringify([entry.file, entry.string]));
        if (exception) exception.observed += 1;
        if (exception && exception.observed <= exception.maxOccurrences) allowed.push(entry);
        else missing.push(entry);
    }
    const unused = [...byKey.values()].filter((entry) => entry.observed === 0);
    return { allowed, missing, unused };
}
module.exports = { collectJSXStrings, scanDirectory, classifyEntries };
