const crypto = require('node:crypto');

const SOURCE_PATH = /^src\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:js|less)$/;
const HASH = /^[a-f0-9]{64}$/;
const UPSTREAM = /^\/\/ Copyright \(C\) 2017-\d{4} Smart code 203358507(?:\s.*)?$/;
const PROJECT = /^\/\/ Streamio(?: [A-Za-z]+)* additions, \d{4}\. GPL-2\.0; see frontend\/LICENSE\.md\.$/;
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

// This is a leading-file notice contract, not a JavaScript/LESS license parser.
// Stop at the first non-comment token so strings and later code cannot impersonate notices.
function leadingComments(content) {
    const comments = [];
    let offset = 0;
    while (offset < content.length) {
        while (/\s|\uFEFF/u.test(content[offset] || '') && offset < content.length) offset += 1;
        if (content.startsWith('//', offset)) {
            const end = content.indexOf('\n', offset);
            comments.push(content.slice(offset + 2, end < 0 ? content.length : end).trim());
            offset = end < 0 ? content.length : end + 1;
        } else if (content.startsWith('/*', offset)) {
            const end = content.indexOf('*/', offset + 2);
            if (end < 0) return { comments, invalid: true };
            comments.push(...content.slice(offset + 2, end).split(/\r?\n/)
                .map((line) => line.replace(/^\s*\*?\s?/, '').trim()));
            offset = end + 2;
        } else break;
    }
    return { comments, invalid: false };
}

function validateBaseline(value, { repository = 'sahilo:prepublication-baseline' } = {}) {
    if (!value || value.version !== 1 || value.repository !== repository ||
        typeof value.commit !== 'string' || !/^[a-f0-9]{40}$/.test(value.commit) ||
        typeof value.licenseSha256NormalizedLF !== 'string' || !HASH.test(value.licenseSha256NormalizedLF) ||
        !value.files || typeof value.files !== 'object' || Array.isArray(value.files)) throw new Error('Invalid provenance baseline');
    const entries = Object.entries(value.files);
    if (!entries.length || entries.length > 10000) throw new Error('Invalid provenance file inventory');
    for (const [filename, record] of entries) {
        if (!SOURCE_PATH.test(filename) || filename.split('/').includes('..') || !record ||
            typeof record.sourceSha256 !== 'string' || !HASH.test(record.sourceSha256) ||
            !(record.upstreamNotice === null || typeof record.upstreamNotice === 'string' && UPSTREAM.test(record.upstreamNotice))) {
            throw new Error(`Invalid provenance entry: ${filename}`);
        }
    }
    return value;
}

function inspectSource(filename, content, baseline, imports = []) {
    if (!SOURCE_PATH.test(filename) || filename.split('/').includes('..') || typeof content !== 'string') {
        return { kind: 'invalid', error: 'Invalid source path or contents' };
    }
    const preamble = leadingComments(content);
    if (preamble.invalid) return { kind: 'invalid', error: 'Unterminated leading comment' };
    const notices = preamble.comments.map((comment) => `// ${comment}`);
    const records = [baseline, ...imports].filter(source => Object.hasOwn(source.files, filename)).map(source => source.files[filename]);
    const upstreamNotices = records.map(record => record.upstreamNotice).filter(Boolean);
    if (upstreamNotices.length) {
        return upstreamNotices.some(notice => notices.includes(notice))
            ? { kind: 'preserved-upstream' }
            : { kind: 'missing-notice', error: 'Restore the existing upstream notice; do not replace its ownership claim' };
    }
    if (notices.some((line) => UPSTREAM.test(line))) {
        return { kind: 'unsupported-claim', error: 'A new upstream ownership claim needs source evidence, not a test workaround' };
    }
    if (records.length) return { kind: 'inherited-snapshot' };
    return notices.some((line) => PROJECT.test(line))
        ? { kind: 'project-addition' }
        : { kind: 'unclassified', error: 'New source needs an accurate project license notice or a reviewed source-provenance entry' };
}

function licenseMatches(content, baseline) {
    return sha256(content.replace(/\r\n/g, '\n')) === baseline.licenseSha256NormalizedLF;
}

module.exports = { validateBaseline, inspectSource, licenseMatches, sha256, leadingComments };
