// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const bencode = require('bencode');
const { Buffer } = require('buffer');
const magnet = require('magnet-uri');
const { uploadWebseeds, seedReader, verifiedFile, readingSignature } = require('./webseed');

// Keep seed URLs and metainfo transient; the shelf persists only the selected file.
const uploaded = new WeakMap();

const MAX_FILE = 256 * 1024 * 1024;
const MAX_META = 2 * 1024 * 1024;
const extensions = /\.(pdf|epub|cbz|cbr)$/i;
const trackers = new Set(['udp://tracker.opentrackr.org:1337/announce', 'udp://open.stealth.si:80/announce',
    'udp://tracker.openbittorrent.com:80/announce', 'http://bt1.archive.org:6969/announce', 'http://bt2.archive.org:6969/announce']);
const error = (message) => { throw new Error(message); };

function safePart(bytes) {
    if (!Buffer.isBuffer(bytes)) return false;
    const name = bytes.toString();
    // eslint-disable-next-line no-control-regex -- Torrent file path components cannot contain control bytes.
    return name.length > 0 && name.length <= 255 && !/[/\\:\x00-\x1f\x7f]/.test(name) && name !== '.' && name !== '..';
}

// Check bounds before handing metainfo to the same bencode format used by the player.
function checkedMetadata(raw) {
    let at = 0, entries = 0, infoStart = 0, infoEnd = 0;
    const invalid = () => error('Invalid .torrent file.');
    function string() {
        const start = at;
        while (at < raw.length && raw[at] >= 48 && raw[at] <= 57) at++;
        if (start === at || at - start > 8 || raw[at] !== 58) invalid();
        const size = Number(raw.toString('ascii', start, at)); at++;
        if (at + size > raw.length) invalid();
        const segment = raw.subarray(at, at + size); at += size; return segment;
    }
    function value(depth) {
        if (++entries > 120000 || depth > 48 || at >= raw.length) invalid();
        const type = raw[at];
        if (type === 105) {
            const start = ++at;
            while (at < raw.length && raw[at] !== 101 && at - start < 20) at++;
            if (raw[at] !== 101 || !/^(0|-?[1-9]\d*)$/.test(raw.toString('ascii', start, at))) invalid();
            at++; return;
        }
        if (type !== 100 && type !== 108) { string(); return; }
        at++;
        const seen = new Set();
        while (at < raw.length && raw[at] !== 101) {
            const key = type === 100 ? string().toString() : null;
            if (key !== null) {
                if (key.length > 1024 || ['__proto__', 'constructor', 'prototype'].includes(key) || seen.has(key)) invalid();
                seen.add(key);
            }
            const start = at;
            value(depth + 1);
            if (depth === 0 && key === 'info') { infoStart = start; infoEnd = at; }
        }
        if (raw[at++] !== 101) invalid();
    }
    if (raw[0] !== 100) invalid();
    value(0);
    if (at !== raw.length || !infoEnd) invalid();
    return { meta: bencode.decode(raw), infoBytes: raw.subarray(infoStart, infoEnd) };
}

async function torrentRequest(source) {
    if (typeof source === 'string') {
        if (source.length > 8192 || !/^magnet:\?/i.test(source)) error('Enter a BitTorrent magnet link.');
        const parsed = magnet.decode(source);
        if (!/^[a-f0-9]{40}$/i.test(parsed.infoHash || '')) error('A BitTorrent v1 or hybrid magnet is required.');
        const hash = parsed.infoHash.toLowerCase();
        const sources = (parsed.announce || []).filter((t) => trackers.has(t)).map((t) => 'tracker:' + t);
        return { path: '/server/' + hash + '/create', hash, body: { torrent: { infoHash: hash }, guessFileIdx: false,
            peerSearch: { sources: [...new Set([...sources, 'dht:' + hash])], min: 40, max: 200 } } };
    }
    if (!source?.size || source.size > MAX_META) error('Choose a .torrent file under 2 MiB.');
    const raw = Buffer.from(await source.arrayBuffer());
    const { meta, infoBytes } = checkedMetadata(raw);
    const info = meta?.info;
    const files = info?.files || [{ length: info?.length, path: [info?.name] }];
    if (!info || !safePart(info.name) || (info['name.utf-8'] && !safePart(info['name.utf-8'])) ||
        !Buffer.isBuffer(info.pieces) || !info.pieces.length || info.pieces.length % 20 ||
        !Number.isSafeInteger(info['piece length']) || info['piece length'] < 1 || info['piece length'] > 64 * 1024 * 1024 ||
        !Array.isArray(files) || !files.length || files.length > 10000) error('Unsupported or invalid BitTorrent v1 metadata.');
    let total = 0;
    for (const file of files) {
        if (!file || !Number.isSafeInteger(file.length) || file.length < 0 || !Array.isArray(file.path) ||
            !file.path.length || !file.path.every(safePart) || file['symlink path'] || file.attr?.toString().includes('l') ||
            (file['path.utf-8'] && (!Array.isArray(file['path.utf-8']) || !file['path.utf-8'].length || !file['path.utf-8'].every(safePart)))) {
            error('This torrent has an unsupported file path or length.');
        }
        total += file.length;
    }
    if (!Number.isSafeInteger(total) || Math.ceil(total / info['piece length']) !== info.pieces.length / 20) error('Invalid torrent piece count.');
    const encoded = bencode.encode(info);
    if (!infoBytes.equals(encoded)) error('The torrent metadata is not canonically encoded.');
    if (info['symlink path'] || info.attr?.toString().includes('l')) error('This torrent contains an unsupported link.');
    const listed = [meta.announce, ...(Array.isArray(meta['announce-list']) ? meta['announce-list'].flat(1) : [])];
    const approved = [...new Set(listed.filter(Buffer.isBuffer).map((t) => t.toString()).filter((t) => trackers.has(t)))];
    const webseeds = uploadWebseeds(meta);
    const webseedOnly = !!info.private && !approved.length;
    if (webseedOnly && !webseeds) error('This private torrent requires a tracker that Sahilo does not support.');
    const clean = { info };
    if (approved.length) { clean.announce = approved[0]; clean['announce-list'] = approved.map((t) => [t]); }
    const hash = Buffer.from(await crypto.subtle.digest('SHA-1', encoded)).toString('hex');
    return { path: '/server/create', hash, body: { blob: bencode.encode(clean).toString('hex') }, webseeds, webseedOnly };
}

function engineEndpoint(path, engineBase = '/server') {
    if (!/^\/server\/(?:create|[a-f0-9]{40}\/(?:create|\d{1,5}))$/.test(path)) error('Invalid torrent service request.');
    if (engineBase === '/server') return { url: path, credentials: 'same-origin' };
    if (engineBase === 'http://127.0.0.1:11470') return { url: engineBase + path.slice(7), credentials: 'omit' };
    error('This torrent service is not supported.');
}

async function peerFiles(req, signal, engineBase = '/server') {
    const endpoint = engineEndpoint(req.path, engineBase);
    const response = await fetch(endpoint.url, { method: 'POST', credentials: endpoint.credentials, redirect: 'error', signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(req.body) });
    if (!response.ok) error('The local torrent service could not open this source. Check that playback is enabled and try again.');
    const stats = await response.json();
    if (stats?.infoHash?.toLowerCase() !== req.hash || !Array.isArray(stats.files)) error('Torrent metadata is unavailable. Check for active peers and retry.');
    const files = stats.files.flatMap((f, index) => {
        const name = typeof f?.name === 'string' && f.name.split(/[\\/]/).pop();
        if (!name || !extensions.test(name) || !Number.isSafeInteger(f.length) || f.length < 1) return [];
        return [{ id: req.hash + ':' + index, hash: req.hash, index, name, path: typeof f.path === 'string' ? f.path : name, size: f.length,
            ...(engineBase !== '/server' ? { engineBase } : {}) }];
    });
    if (!files.length) error('This torrent contains no PDF, EPUB, CBZ or CBR files.');
    return files;
}

async function listFiles(source, signal, engineBase = '/server') {
    const req = await torrentRequest(source);
    signal.throwIfAborted();
    engineEndpoint(req.path, engineBase);
    req.engineBase = engineBase;
    if (!req.webseeds) return peerFiles(req, signal, engineBase);
    const files = [];
    req.webseeds.layout.forEach((row, index) => {
        if (row.padding || !row.size || !extensions.test(row.name)) return;
        const file = { id: req.hash + ':' + index, hash: req.hash, index, name: row.name, path: row.path, size: row.size,
            ...(engineBase !== '/server' ? { engineBase } : {}) };
        uploaded.set(file, req);
        files.push(file);
    });
    if (!files.length) error('This torrent contains no PDF, EPUB, CBZ or CBR files.');
    return files;
}

async function receive(file, signal, onProgress, identity, onSource = () => { /* Optional transport status. */ }) {
    if (file.size > MAX_FILE) error('This file exceeds the 256 MiB download limit.');
    const req = uploaded.get(file);
    if (req) {
        const ctx = req.webseeds;
        const sources = ctx.seeds.map((seed) => seedReader(seed, ctx.multi, identity, signal));
        onSource('webseed');
        try {
            const bytes = await verifiedFile(ctx, file.index, sources, signal, onProgress);
            if (!readingSignature(bytes, file.name)) error('The file contents do not match the selected reading format.');
            return new Blob([bytes]);
        } catch (err) {
            signal.throwIfAborted();
            if (req.webseedOnly || err.name === 'SecurityError') throw err;
            onSource('peers');
            const peers = await peerFiles(req, signal, req.engineBase);
            if (!peers.some((row) => row.id === file.id && row.size === file.size && row.name === file.name)) throw err;
        }
    }
    const endpoint = engineEndpoint('/server/' + file.hash + '/' + file.index, file.engineBase);
    const response = await fetch(endpoint.url, { signal, credentials: endpoint.credentials, redirect: 'error', cache: 'no-store' });
    if (response.status !== 200 || !response.body) error('Download unavailable. Check for active peers and retry.');
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            signal.throwIfAborted();
            if (done) break;
            size += value.length;
            if (size > file.size) error('The download exceeds the expected torrent file size.');
            chunks.push(value); onProgress(size);
        }
    } finally { await reader.cancel().catch(() => { /* The reader may already have closed. */ }); }
    if (size !== file.size) error('The transfer was incomplete. Please retry.');
    const blob = new Blob(chunks);
    if (!readingSignature(new Uint8Array(await blob.slice(0, 8).arrayBuffer()), file.name)) error('The file contents do not match the selected reading format.');
    return blob;
}

module.exports = { listFiles, receive, torrentRequest, checkedMetadata, MAX_FILE };
