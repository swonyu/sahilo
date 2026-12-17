// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const { Buffer } = require('buffer');
const { fetchPdfBlob } = require('../Books/booksDownload');
const { checkedMetadata, torrentRequest } = require('./transfer');
const { checkAccount } = require('./shelf');

// These commitments identify the approved edition records without publishing their source locations.
const pins = Object.freeze({
    'one-piece': '521ec714c44c3fcecba02a690d25adfe3878f325bde10d496a72c15359602470',
    'jujutsu-kaisen': '7647083dc0da1fff12f22bd0b89d6af189dc23f941c6e748c99f4c1132954ba5',
    'the-last-wish': '6701fcf82a223dc052ee3e3cd3ed9d9d7aad5ca95facd9eea5a1adbbbac7b604',
});
const titles = Object.freeze({ 'one-piece': 'One Piece', 'jujutsu-kaisen': 'Jujutsu Kaisen', 'the-last-wish': 'The Last Wish' });
const maxConfig = 128 * 1024;
const storageKey = (identity) => 'reading-editions:v1:' + identity;
const entryFields = ['key', 'archiveId', 'name', 'id', 'size', 'sha256', 'torrent'];
const invalid = () => new Error('This catalog edition configuration could not be verified.');
const digest = async (bytes) => Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');

function getVerifiedEdition(key, editions) {
    return Array.isArray(editions) && Object.hasOwn(titles, key) ? editions.find((edition) => edition.key === key) || null : null;
}

function createEditionAccess({ commitments = pins, fetchImpl = (...args) => fetch(...args), storage = () => localStorage } = {}) {
    async function verifyEntry(entry) {
        if (!entry || Object.keys(entry).length !== entryFields.length || !entryFields.every((key) => Object.hasOwn(entry, key)) ||
            typeof entry.key !== 'string' || !Object.hasOwn(titles, entry.key) || !Object.hasOwn(commitments, entry.key) ||
            typeof entry.archiveId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}$/.test(entry.archiveId) ||
            typeof entry.name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9 _().-]{0,245}\.pdf$/i.test(entry.name) ||
            typeof entry.id !== 'string' || !/^[a-f0-9]{40}:(0|[1-9]\d{0,3})$/.test(entry.id) ||
            !Number.isSafeInteger(entry.size) || entry.size < 5 || entry.size > 64 * 1024 * 1024 ||
            typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256) ||
            typeof entry.torrent !== 'string' || !entry.torrent.length || entry.torrent.length > maxConfig ||
            !/^[a-zA-Z0-9+/]+={0,2}$/.test(entry.torrent)) throw invalid();
        const { key, archiveId, name, id, size, sha256 } = entry;
        const bytes = Buffer.from(entry.torrent, 'base64');
        if (bytes.toString('base64') !== entry.torrent) throw invalid();
        const binding = ['reading-edition-v1', key, archiveId, name, id, size, sha256, await digest(bytes)];
        if (await digest(new TextEncoder().encode(JSON.stringify(binding))) !== commitments[key]) throw invalid();

        // Resolve the exact enrolled metainfo each time. Upstream regeneration cannot change the chosen torrent.
        const { hash } = await torrentRequest(new Blob([bytes]));
        const { meta } = checkedMetadata(bytes);
        const index = Number(id.split(':')[1]);
        const file = meta.info.files?.[index];
        const webseeds = Array.isArray(meta['url-list']) ? meta['url-list'] : [meta['url-list']];
        if (id !== hash + ':' + index || meta.info.private || meta.info.name.toString() !== archiveId ||
            file?.length !== size || file.path.length !== 1 || file.path[0].toString() !== name ||
            !webseeds.some((seed) => Buffer.isBuffer(seed) && seed.toString() === 'https://archive.org/download/')) throw invalid();
        return { key, id, hash, index, archiveId, name, path: name, size, sha256,
            kind: key === 'the-last-wish' ? 'books' : 'manga', sourceTitle: titles[key],
            sourceUrl: 'https://archive.org/details/' + archiveId, transport: 'verified-https-webseed' };
    }

    async function verifyConfig(text) {
        if (typeof text !== 'string' || text.length > maxConfig) throw invalid();
        let config;
        try { config = JSON.parse(text); } catch { throw invalid(); }
        if (config?.version !== 1 || Object.keys(config).length !== 2 || !Array.isArray(config.editions) || !config.editions.length || config.editions.length > 3 ||
            new Set(config.editions.map((entry) => entry?.key)).size !== config.editions.length) throw invalid();
        return Promise.all(config.editions.map(verifyEntry));
    }

    async function importVerifiedEditions(config, identity, signal) {
        const text = typeof config === 'string' ? config : JSON.stringify(config);
        const editions = await verifyConfig(text);
        await checkAccount(identity, signal, fetchImpl);
        storage().setItem(storageKey(identity), text);
        return editions;
    }

    async function listAvailableEditions(signal, identity) {
        await checkAccount(identity, signal, fetchImpl);
        const text = storage().getItem(storageKey(identity));
        if (!text) return [];
        const editions = await verifyConfig(text);
        signal?.throwIfAborted();
        return editions;
    }

    async function downloadVerifiedEdition(key, identity, signal, onProgress) {
        const file = getVerifiedEdition(key, await listAvailableEditions(signal, identity));
        if (!file) throw new Error('Connect this edition in Reading downloads first.');
        // The Archive’s CORS endpoint delivers the file selected from the canonical Archive webseed.
        const url = 'https://archive.org/cors/' + file.archiveId + '/' + encodeURIComponent(file.name);
        const blob = await fetchPdfBlob(url, {
            maximum: file.size, signal, onProgress: onProgress ? (received) => onProgress(received, file.size) : null,
            fetchImpl: async (endpoint, options) => {
                const result = await fetchImpl(endpoint, { ...options, mode: 'cors', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
                if (result.url !== url || result.redirected) throw new Error('The edition source changed.');
                return result;
            },
        });
        if (blob.size !== file.size || await digest(await blob.arrayBuffer()) !== file.sha256)
            throw new Error('The downloaded PDF did not match this edition.');
        await checkAccount(identity, signal, fetchImpl);
        return { file, blob };
    }

    return { importVerifiedEditions, listAvailableEditions, downloadVerifiedEdition };
}

module.exports = { getVerifiedEdition, createEditionAccess, ...createEditionAccess() };
