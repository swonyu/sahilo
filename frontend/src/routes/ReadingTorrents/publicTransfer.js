// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const { Buffer } = require('buffer');
const { checkedMetadata, torrentRequest } = require('./transfer');
const { sha1, readingSignature, readExact, verifiedFile } = require('./webseed');

const MAX_PUBLIC_FILE = 64 * 1024 * 1024;
const MAX_PIECE = 4 * 1024 * 1024;
const fail = (message) => { throw new Error(message); };

async function api(action, body, identity, signal, expectedBytes, onBytes) {
    const response = await fetch('/reading-public/' + action, { method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal,
        headers: { 'Content-Type': 'application/json', 'X-Streamio-Account': identity }, body: JSON.stringify(body) });
    if (!response.ok) {
        let message;
        try { message = (await response.json()).message; } catch { /* A disconnected gateway may have no JSON body. */ }
        fail(typeof message === 'string' && message.length < 400 ? message : 'The public archive is unavailable. Please retry.');
    }
    if (expectedBytes === undefined) return response.json();
    return readExact(response, expectedBytes, onBytes);
}

function range(manifest, file, start, length, identity, signal, onBytes) {
    return api('range', { token: manifest.token, name: file.name, start, length }, identity, signal, length, onBytes);
}

async function searchPublic(query, kind, identity, signal) {
    return (await api('search', { query, kind }, identity, signal)).items;
}

async function preparePublic(id, identity, signal) {
    const manifest = await api('inspect', { id }, identity, signal);
    if (!manifest?.torrent || manifest.torrent.size > 2 * 1024 * 1024 || !Array.isArray(manifest.files) || manifest.files.length > 1000) fail('Invalid archive file list.');
    const raw = await range(manifest, manifest.torrent, 0, manifest.torrent.size, identity, signal);
    if (await sha1(raw) !== manifest.torrent.sha1) fail('The torrent metadata hash did not match the archive record. Inspect the edition again.');
    const torrentBlob = new Blob([raw], { type: 'application/x-bittorrent' });
    const request = await torrentRequest(torrentBlob);
    const { meta } = checkedMetadata(Buffer.from(raw)), info = meta.info;
    const seeds = Array.isArray(meta['url-list']) ? meta['url-list'] : [meta['url-list']];
    if (info.private || info.name.toString() !== id || !seeds.some((seed) => Buffer.isBuffer(seed) && seed.toString() === 'https://archive.org/download/') ||
        !Array.isArray(info.files) || info.files.length > 1000 || info['piece length'] > MAX_PIECE || info['piece length'] < 16384) {
        fail('This torrent does not provide a supported public HTTPS webseed. Use a torrent app for this edition.');
    }
    const known = new Map(manifest.files.map((file) => [file.name, file]));
    let total = 0;
    const layout = info.files.map((file) => {
        // An IA item is a flat file collection. Alternate encodings must name the same file.
        if (file.path.length !== 1 || (file['path.utf-8'] && (file['path.utf-8'].length !== 1 || !file['path.utf-8'][0].equals(file.path[0])))) fail('Unsupported archive torrent paths.');
        const name = file.path[0].toString(), source = known.get(name);
        const row = { name, size: file.length, start: total, available: !!source && source.size === file.length };
        total += file.length; return row;
    });
    if (new Set(layout.map((file) => file.name)).size !== layout.length || total > 8 * 1024 * 1024 * 1024) fail('This torrent is too large or has ambiguous file paths.');
    const pieceLength = info['piece length'];
    const files = layout.flatMap((file, index) => {
        if (!/\.(pdf|epub|cbz|cbr)$/i.test(file.name) || !file.size) return [];
        let reason = file.size > MAX_PUBLIC_FILE ? 'Over the 64 MiB browser limit' : '';
        const first = Math.floor(file.start / pieceLength), last = Math.floor((file.start + file.size - 1) / pieceLength);
        const from = first * pieceLength, until = Math.min(total, (last + 1) * pieceLength);
        if (!reason && last - first + 1 > 512) reason = 'Too many pieces for a bounded browser transfer';
        if (!reason && layout.some((row) => row.size && row.start < until && row.start + row.size > from && !row.available)) reason = 'A file needed to verify this edition is unavailable';
        return [{ id: request.hash + ':' + index, hash: request.hash, index, name: file.name, path: file.name, size: file.size,
            sourceUrl: manifest.sourceUrl, sourceTitle: manifest.title, creator: manifest.creator, license: manifest.license,
            transport: 'verified-https-webseed', reason }];
    });
    if (!files.length) fail('This torrent contains no supported reading files.');
    signal.throwIfAborted();
    // Keep the exact archive-hash-verified descriptor, including its original webseeds and trackers.
    return { manifest, torrentBlob, layout, pieceLength, pieces: info.pieces, total, files };
}

async function receivePublic(context, file, identity, signal, onProgress = () => { /* Optional progress observer. */ }, dialogHeartbeat) {
    if (!context.files.includes(file) || file.reason || file.size > MAX_PUBLIC_FILE) fail('Inspect an available file before downloading it.');
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    // The dialog owns its shorter idle timeout. Standalone callers get the same
    // byte-activity contract with a five-minute limit.
    let timer;
    const armIdleTimeout = () => {
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort(new Error('No archive data arrived for five minutes. Please retry.')), 5 * 60000);
    };
    const onBytes = dialogHeartbeat || armIdleTimeout;
    if (!dialogHeartbeat) armIdleTimeout();
    const transferSignal = controller.signal;
    try {
        await api('refresh', { token: context.manifest.token }, identity, transferSignal);
        const read = (row, start, length) => range(context.manifest, row, start, length, identity, transferSignal, onBytes);
        const output = await verifiedFile(context, file.index, [read], transferSignal, onProgress);
        const declared = context.manifest.files.find((row) => row.name === file.name);
        if (await sha1(output) !== declared.sha1) fail('The completed file did not match the archive hash. Nothing was saved.');
        if (!readingSignature(output, file.name)) fail('This file does not match its declared reading format.');
        transferSignal.throwIfAborted();
        return new Blob([output]);
    } catch (error) {
        transferSignal.throwIfAborted();
        throw error;
    } finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
}

module.exports = { searchPublic, preparePublic, receivePublic, MAX_PUBLIC_FILE };
