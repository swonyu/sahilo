const CHANNEL = 'streamio:manga';
const VERSION = 2;
const MAX_ROUTE_LENGTH = 4096;
const CHILD_COMMANDS = new Set(['ready', 'navigate', 'replace', 'home', 'account', 'auth-required', 'account-changed', 'download']);
const BLOB_UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ARCHIVE_FILENAME = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,119}\.(?:cbz|zip)$/;

function canonicalizeReaderRoute(value) {
    if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ROUTE_LENGTH ||
        !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) {
        return null;
    }
    for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index);
        if (code <= 31 || code === 127) return null;
    }

    try {
        const url = new URL('https://reader.invalid/');
        url.hash = value;
        const route = url.hash.slice(1);
        return route.length <= MAX_ROUTE_LENGTH && route.startsWith('/') && !route.startsWith('//') ? route : null;
    } catch (_) {
        return null;
    }
}

function getInitialReaderRoute(search) {
    const value = new URLSearchParams(search).get('reader');
    return value === null ? '/' : canonicalizeReaderRoute(value) || '/';
}

function parseDownload(data, origin, expectedAccountId) {
    const { accountId, url, filename } = data;
    if (typeof accountId !== 'string' || accountId.length !== 64 || !/^[a-f0-9]{64}$/.test(accountId) || accountId !== expectedAccountId) return null;
    if (typeof filename !== 'string' || ARCHIVE_FILENAME.exec(filename)?.[0] !== filename) return null;
    const prefix = `blob:${origin}/`;
    if (typeof url !== 'string' || url.length !== prefix.length + 36 || !url.startsWith(prefix) || !BLOB_UUID.test(url.slice(prefix.length))) return null;
    try {
        if (new URL(url).origin !== origin) return null;
    } catch (_) {
        return null;
    }
    return { type: 'download', accountId, url, filename };
}

function parseChildMessage(event, origin, iframeWindow, expectedDownloadAccountId) {
    if (!event || !iframeWindow || event.origin !== origin || event.source !== iframeWindow) return null;
    const data = event.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    if (data.channel !== CHANNEL || data.version !== VERSION || !CHILD_COMMANDS.has(data.type)) return null;
    if (data.type === 'download') {
        const fields = Object.keys(data);
        if (fields.length !== 6 || fields.some((key) => !['channel', 'version', 'type', 'accountId', 'url', 'filename'].includes(key))) return null;
        return parseDownload(data, origin, expectedDownloadAccountId);
    }
    if (Object.keys(data).some((key) => !['channel', 'version', 'type', 'route', 'accountId'].includes(key))) return null;

    if (data.type === 'ready') {
        return Object.keys(data).length === 4 && /^[a-f0-9]{64}$/.test(data.accountId || '') ? { type: 'ready', accountId: data.accountId } : null;
    }
    if (Object.prototype.hasOwnProperty.call(data, 'accountId')) return null;

    if (data.type === 'navigate' || data.type === 'replace') {
        const route = canonicalizeReaderRoute(data.route);
        return route === null ? null : { type: data.type, route };
    }

    if (Object.prototype.hasOwnProperty.call(data, 'route')) return null;
    return { type: data.type };
}

function createParentMessage(type, route, accountId) {
    if (type !== 'connect' && type !== 'restore') return null;
    if (type === 'restore') {
        const canonicalRoute = canonicalizeReaderRoute(route);
        if (canonicalRoute === null) return null;
        return { channel: CHANNEL, version: VERSION, type, route: canonicalRoute };
    }
    return /^[a-f0-9]{64}$/.test(accountId || '') ? { channel: CHANNEL, version: VERSION, type, accountId } : null;
}

module.exports = { CHANNEL, VERSION, canonicalizeReaderRoute, getInitialReaderRoute, parseChildMessage, createParentMessage };
