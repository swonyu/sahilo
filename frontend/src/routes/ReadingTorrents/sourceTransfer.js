// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Same-origin reading index only. This module never requests nyaa.si or a caller-supplied URL.

const LIMITS = {
    queryMin: 2,
    queryMax: 100,
    pageMin: 1,
    pageMax: 3,
    maxItems: 25,
    maxTitle: 1000,
    maxMetaBytes: 2 * 1024 * 1024,
    maxSearchBytes: 1024 * 1024,
};

const fail = (message) => { throw new Error(message); };

function normalizeQuery(query) {
    const text = typeof query === 'string' ? query.trim() : '';
    // eslint-disable-next-line no-control-regex
    if (text.length < LIMITS.queryMin || text.length > LIMITS.queryMax || /[\u0000-\u001f\u007f]/.test(text)) {
        fail('Enter a title between 2 and 100 characters.');
    }
    return text;
}

function normalizeKind(kind) {
    if (kind !== 'books' && kind !== 'manga') fail('Choose books or manga.');
    return kind;
}

function normalizePage(page) {
    if (!Number.isInteger(page) || page < LIMITS.pageMin || page > LIMITS.pageMax) fail('Choose a results page from 1 to 3.');
    return page;
}

function normalizeId(id) {
    if (typeof id !== 'string' || !/^[1-9]\d{0,15}$/.test(id)) fail('This source record is invalid.');
    return id;
}

function normalizeIdentity(identity) {
    if (typeof identity !== 'string' || !/^[a-f0-9]{64}$/.test(identity)) {
        fail('Sign in again to use this source.');
    }
    return identity;
}

function requireSignal(signal) {
    if (!signal || typeof signal.throwIfAborted !== 'function') fail('This source request was rejected.');
    signal.throwIfAborted();
    return signal;
}

function infoHashMatches(actual, expected) {
    return typeof actual === 'string' && typeof expected === 'string' && /^[a-f0-9]{40}$/.test(expected) && actual === expected;
}

function cleanItem(item) {
    const id = normalizeId(item && item.id);
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    // eslint-disable-next-line no-control-regex
    if (title.length < 1 || title.length > LIMITS.maxTitle || /[\u0000-\u001f\u007f]/.test(title)) fail('This source record is invalid.');
    if (item.sourceUrl !== 'https://nyaa.si/view/' + id) fail('This source record is invalid.');
    if (!/^[a-f0-9]{40}$/.test(item.infoHash || '')) fail('This source record is invalid.');
    if (!Number.isSafeInteger(item.seeders) || item.seeders < 0 || !Number.isSafeInteger(item.size) || item.size < 0) {
        fail('This source record is invalid.');
    }
    return { id, title, sourceUrl: 'https://nyaa.si/view/' + id, infoHash: item.infoHash, seeders: item.seeders, size: item.size };
}

function sourceFailure(response) {
    const status = response.status;
    if (status === 401 || status === 403) fail('Sign in again to use this source.');
    if (status === 404) fail('This source record could not be found. Search again.');
    if (status === 410) fail('This source record is no longer available. Search again.');
    if (status === 408 || status === 504) fail('The source stopped responding. Please try again later.');
    if (status === 429) fail('The torrent source is busy. Please try again later.');
    if (status === 400) fail('This source request was rejected.');
    fail('The torrent source is unavailable. Please try again.');
}

function mediaType(response) {
    return (response.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
}

async function postJson(path, payload, identity, signal, accept) {
    requireSignal(signal);
    const account = normalizeIdentity(identity);
    let response;
    try {
        response = await fetch(path, {
            method: 'POST',
            credentials: 'same-origin',
            redirect: 'error',
            mode: 'same-origin',
            cache: 'no-store',
            referrerPolicy: 'no-referrer',
            signal,
            headers: { Accept: accept, 'Content-Type': 'application/json', 'X-Streamio-Account': account },
            body: JSON.stringify(payload),
        });
    } catch (error) {
        if (signal.aborted || error?.name === 'AbortError') throw error;
        fail('The torrent source is unavailable. Please try again.');
    }
    if (signal.aborted) signal.throwIfAborted();
    if (!response || !response.ok) sourceFailure(response || { status: 0 });
    return response;
}

async function readBounded(response, limit, signal) {
    const declared = response.headers.get('content-length');
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > limit)) fail('The source response is too large.');
    const reader = response.body?.getReader();
    if (!reader) {
        const blob = await response.blob();
        if (signal.aborted) signal.throwIfAborted();
        if (blob.size > limit) fail('The source response is too large.');
        return new Uint8Array(await blob.arrayBuffer());
    }
    const chunks = [];
    let size = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            signal.throwIfAborted();
            if (done) break;
            if (value.byteLength > limit || size + value.byteLength > limit) fail('The source response is too large.');
            size += value.byteLength;
            chunks.push(value);
        }
    } finally {
        await reader.cancel().catch(() => { /* A closed stream needs no further cleanup. */ });
    }
    const raw = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { raw.set(chunk, offset); offset += chunk.byteLength; }
    return raw;
}

async function searchReadingSources(query, kind, page, identity, signal) {
    const payload = { query: normalizeQuery(query), kind: normalizeKind(kind), page: normalizePage(page) };
    const response = await postJson('/reading-sources/search', payload, identity, signal, 'application/json');
    if (mediaType(response) !== 'application/json') fail('The torrent index could not be read. Please try again.');
    let body;
    try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readBounded(response, LIMITS.maxSearchBytes, signal)));
    } catch (error) {
        if (signal.aborted || error?.name === 'AbortError') throw error;
        fail('The torrent index could not be read. Please try again.');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.items) || body.items.length > LIMITS.maxItems) {
        fail('The torrent index could not be read. Please try again.');
    }
    if (body.page !== payload.page || typeof body.hasNextPage !== 'boolean') fail('The torrent index could not be read. Please try again.');
    const seen = new Set();
    const items = body.items.map((item) => {
        const clean = cleanItem(item);
        if (seen.has(clean.id)) fail('The torrent index could not be read. Please try again.');
        seen.add(clean.id);
        return clean;
    });
    return { items, page: body.page, hasNextPage: body.hasNextPage };
}

async function fetchReadingTorrent(id, identity, signal) {
    const torrentId = normalizeId(id);
    const response = await postJson('/reading-sources/torrent', { id: torrentId }, identity, signal, 'application/x-bittorrent');
    if (mediaType(response) !== 'application/x-bittorrent') fail('The torrent source is unavailable. Please try again.');
    const raw = await readBounded(response, LIMITS.maxMetaBytes, signal);
    if (signal.aborted) signal.throwIfAborted();
    if (raw.byteLength < 1) fail('The torrent file was empty.');
    return new Blob([raw], { type: 'application/x-bittorrent' });
}

async function assertTorrentBlob(blob, infoHash, readTorrent) {
    if (typeof readTorrent !== 'function') fail('This source record is invalid.');
    const opened = await readTorrent(blob);
    if (!infoHashMatches(opened && opened.hash, infoHash)) fail('This torrent does not match the selected source record.');
    return opened;
}

async function inspectSourceTorrent({ item, identity, signal, torrentRequest: readTorrent, onInspect }) {
    if (typeof onInspect !== 'function') fail('This source record is invalid.');
    const clean = cleanItem(item);
    if (item.kind !== 'books' && item.kind !== 'manga') fail('Choose books or manga.');
    const blob = await fetchReadingTorrent(clean.id, identity, signal);
    await assertTorrentBlob(blob, clean.infoHash, readTorrent);
    signal.throwIfAborted();
    await onInspect(blob, signal, { ...clean, kind: item.kind });
}

module.exports = {
    searchReadingSources,
    fetchReadingTorrent,
    inspectSourceTorrent,
    infoHashMatches,
    LIMITS,
};
