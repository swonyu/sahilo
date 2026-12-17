// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const { Buffer } = require('buffer');

const MAX_RANGE = 4 * 1024 * 1024;
const sha1 = async (bytes) => Buffer.from(await crypto.subtle.digest('SHA-1', bytes)).toString('hex');

function readingSignature(bytes, name) {
    const prefix = Buffer.from(bytes.subarray(0, 8)).toString('latin1');
    if (/\.pdf$/i.test(name)) return prefix.startsWith('%PDF-');
    if (/\.cbr$/i.test(name)) return prefix.startsWith('Rar!\x1a\x07');
    return prefix.startsWith('PK\x03\x04');
}

async function readExact(response, length, onBytes) {
    if (!response.body || Number(response.headers.get('content-length')) !== length) {
        await response.body?.cancel();
        throw new Error('Unexpected webseed range size.');
    }
    const reader = response.body.getReader(), result = new Uint8Array(length);
    let at = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (at + value.length > length) throw new Error('The webseed exceeded the requested range.');
            result.set(value, at); at += value.length;
            if (value.length) onBytes?.();
        }
    } finally { await reader.cancel().catch(() => { /* Already closed. */ }); }
    if (at !== length) throw new Error('Incomplete webseed range.');
    return result;
}

// The first/last piece can include bytes from neighboring files. Verify the entire
// piece before copying just the selected file's overlap into the shelf payload.
async function verifiedFile(context, index, sources, signal, onProgress) {
    const { layout, total, pieceLength, pieces } = context, file = layout[index];
    const output = new Uint8Array(file.size), fileEnd = file.start + file.size;
    const end = Math.min(total, Math.ceil(fileEnd / pieceLength) * pieceLength);
    const blockSize = Math.max(1, Math.floor((1024 * 1024) / pieceLength)) * pieceLength;
    let rowIndex = index;
    for (let start = Math.floor(file.start / pieceLength) * pieceLength; start < end; start += blockSize) {
        signal.throwIfAborted();
        const until = Math.min(start + blockSize, end), bytes = new Uint8Array(until - start);
        while (rowIndex && layout[rowIndex].start > start) rowIndex--;
        while (layout[rowIndex].start + layout[rowIndex].size <= start) rowIndex++;
        for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex++) {
            try {
                for (let i = rowIndex; i < layout.length && layout[i].start < until; i++) {
                    const row = layout[i], stop = Math.min(until, row.start + row.size);
                    // BEP 47 padding consists solely of zero bytes.
                    if (row.padding) continue;
                    for (let pos = Math.max(start, row.start); pos < stop; ) {
                        signal.throwIfAborted();
                        const length = Math.min(MAX_RANGE, stop - pos);
                        const chunk = await sources[sourceIndex](row, pos - row.start, length);
                        if (chunk.length !== length) throw new Error('Incomplete webseed range.');
                        bytes.set(chunk, pos - start); pos += length;
                    }
                }
                for (let pos = start; pos < until; pos += pieceLength) {
                    const hashOffset = pos / pieceLength * 20;
                    const hash = await sha1(bytes.subarray(pos - start, pos - start + pieceLength));
                    if (hash !== pieces.subarray(hashOffset, hashOffset + 20).toString('hex')) throw new Error('A torrent piece failed verification. Nothing was saved.');
                }
                if (sourceIndex) sources.unshift(sources.splice(sourceIndex, 1)[0]);
                break;
            } catch (error) {
                signal.throwIfAborted();
                if (error.name === 'SecurityError' || sourceIndex === sources.length - 1) throw error;
            }
        }
        const from = Math.max(start, file.start), to = Math.min(until, fileEnd);
        output.set(bytes.subarray(from - start, to - start), from - file.start);
        onProgress(to - file.start);
    }
    signal.throwIfAborted();
    return output;
}

function uploadWebseeds(meta) {
    const entries = meta['url-list'];
    const seeds = [];
    for (const entry of Array.isArray(entries) ? entries : [entries]) {
        if (!Buffer.isBuffer(entry) || entry.length > 4096) continue;
        try {
            const url = new URL(entry.toString());
            if (url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.port && !seeds.includes(url.href)) seeds.push(url.href);
        } catch { /* Ignore malformed or unsupported webseeds; peers remain available. */ }
        if (seeds.length === 8) break;
    }
    if (!seeds.length) return null;
    const info = meta.info, multi = Array.isArray(info.files), root = info.name.toString();
    let total = 0;
    const layout = (multi ? info.files : [info]).map((file) => {
        const parts = multi ? file.path.map((part) => part.toString()) : [];
        const row = { name: multi ? parts[parts.length - 1] : root, path: [root, ...parts].join('/'),
            size: file.length, start: total, padding: file.attr?.toString().includes('p') };
        total += row.size; return row;
    });
    return { seeds, layout, total, multi, pieceLength: info['piece length'], pieces: info.pieces };
}

function seedReader(seed, multi, identity, signal) {
    return async (row, start, length) => {
        const url = new URL(seed);
        if (multi || url.pathname.endsWith('/')) {
            if (!url.pathname.endsWith('/')) url.pathname += '/';
            url.pathname += row.path.split('/').map(encodeURIComponent).join('/');
        }
        const response = await fetch('/reading-webseed/range', { method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal,
            headers: { 'Content-Type': 'application/json', 'X-Streamio-Account': identity },
            body: JSON.stringify({ url: url.href, start, length, total: row.size }) });
        if (!response.ok) {
            await response.body?.cancel();
            if ([401, 403, 409].includes(response.status)) throw new DOMException('Your reading session changed. Close downloads and reopen the page.', 'SecurityError');
            throw new Error('The HTTPS webseed could not supply the requested range.');
        }
        return readExact(response, length);
    };
}

module.exports = { sha1, readingSignature, readExact, verifiedFile, uploadWebseeds, seedReader };
