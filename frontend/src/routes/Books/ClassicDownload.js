// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const copy = require('../../translations/readingDiscovery.en.json').readingTorrents;
const PropTypes = require('prop-types');
const { ZipWriter, BlobWriter, TextReader } = require('@zip.js/zip.js');
const { save, list, checkAccount } = require('../ReadingTorrents/shelf');
const { recentHref } = require('./booksRecent');
const { createTimeoutAbort } = require('./booksAsync');

const MAX_BYTES = 8 * 1024 * 1024;
const CLASSIC_ID = /^pg-[1-9]\d{0,8}$/;
const ACCOUNT = /^[a-f0-9]{64}$/;
const LANG = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8}){0,3}$/;
const CONTAINER_XML = '<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';

function escapeXml(value) {
    // eslint-disable-next-line no-control-regex
    return String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&apos;' }[ch]));
}
function httpUrl(value) {
    if (value === null || value === undefined || value === '') return '';
    if (typeof value !== 'string' || value.length > 2000) throw new Error('Export metadata is invalid.');
    let url;
    try { url = new URL(value); } catch (_err) { throw new Error('Export metadata is invalid.'); }
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) throw new Error('Export metadata is invalid.');
    return url.href;
}
function needText(value, max, emptyOk) {
    if (typeof value !== 'string' || value.length > max || (!emptyOk && value.trim().length === 0)) throw new Error('Export metadata is invalid.');
    return value;
}
function versionsMatch(expected, actual) {
    return typeof expected === 'string' && /^[a-f0-9]{64}$/.test(expected) && expected === actual;
}
function validateClassic(data, expected) {
    if (!expected || typeof expected.id !== 'string' || !CLASSIC_ID.test(expected.id)) throw new Error('Export does not match this edition.');
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Export is invalid.');
    if (data.id !== expected.id || !versionsMatch(expected.editionVersion, data.editionVersion)) throw new Error('Export does not match this edition.');
    if (!Array.isArray(data.pages) || data.pages.length < 1 || data.pages.length > 2000) throw new Error('Export sections are invalid.');
    const enc = new TextEncoder();
    let pageBytes = 0;
    const pages = [];
    for (const page of data.pages) {
        if (typeof page !== 'string' || page.length > 7100) throw new Error('Export sections are invalid.');
        pageBytes += enc.encode(page).byteLength;
        if (pageBytes > MAX_BYTES) throw new Error('Export is too large.');
        pages.push(page);
    }
    const authors = typeof data.authors === 'string' ? [data.authors] : data.authors;
    if (!Array.isArray(authors) || authors.length > 128 || data.pages.length !== expected.pageCount) throw new Error('Export metadata is invalid.');
    const license = data.license;
    if (!license || typeof license !== 'object' || Array.isArray(license)) throw new Error('Export metadata is invalid.');
    if (typeof data.languageCode !== 'string' || !LANG.test(data.languageCode)) throw new Error('Export metadata is invalid.');
    return {
        id: data.id, title: needText(data.title, 300, false), authors: authors.map((author) => needText(author, 1000, false)), translators: needText(data.translators || '', 1000, true),
        languageCode: data.languageCode, sourceUrl: httpUrl(data.sourceUrl),
        license: { label: needText(license.label, 500, false), url: httpUrl(license.url) },
        rightsNote: needText(data.rightsNote, 20000, true), pages
    };
}
function contentOpf(doc) {
    const modified = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    let manifest = '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>';
    let spine = '';
    for (let i = 0; i < doc.pages.length; i++) {
        const n = String(i + 1);
        manifest += '<item id="section' + n + '" href="section' + n + '.xhtml" media-type="application/xhtml+xml"/>';
        spine += '<itemref idref="section' + n + '"/>';
    }
    return '<?xml version="1.0" encoding="UTF-8"?>'
        + '<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="3.0" xml:lang="' + escapeXml(doc.languageCode) + '">'
        + '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="bookid">' + escapeXml(doc.id) + '</dc:identifier>'
        + '<dc:title>' + escapeXml(doc.title) + '</dc:title><dc:language>' + escapeXml(doc.languageCode) + '</dc:language>'
        + doc.authors.map((author) => '<dc:creator>' + escapeXml(author) + '</dc:creator>').join('')
        + (doc.translators ? '<dc:contributor>' + escapeXml(doc.translators) + '</dc:contributor>' : '')
        + (doc.sourceUrl ? '<dc:source>' + escapeXml(doc.sourceUrl) + '</dc:source>' : '')
        + '<dc:rights>' + escapeXml(doc.rightsNote) + '</dc:rights>'
        + '<meta property="dcterms:license">' + escapeXml(doc.license.label) + '</meta>'
        + (doc.license.url ? '<meta property="dcterms:license">' + escapeXml(doc.license.url) + '</meta>' : '')
        + '<meta property="dcterms:modified">' + modified + '</meta></metadata><manifest>' + manifest + '</manifest><spine>' + spine + '</spine></package>';
}
function navXhtml(doc) {
    const lang = escapeXml(doc.languageCode);
    const items = doc.pages.map((_, i) => '<li><a href="section' + (i + 1) + '.xhtml">Section ' + (i + 1) + '</a></li>').join('');
    return '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n'
        + '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="' + lang + '" lang="' + lang + '">'
        + '<head><title>' + escapeXml(doc.title) + '</title><meta charset="utf-8"/></head><body><header><h1>' + escapeXml(doc.title) + '</h1>'
        + (doc.authors.length ? '<p>' + doc.authors.map(escapeXml).join(', ') + '</p>' : '')
        + (doc.sourceUrl ? '<p>' + escapeXml(doc.sourceUrl) + '</p>' : '')
        + '<p>' + escapeXml(doc.license.label) + '</p>'
        + (doc.license.url ? '<p>' + escapeXml(doc.license.url) + '</p>' : '')
        + (doc.rightsNote ? '<p>' + escapeXml(doc.rightsNote) + '</p>' : '')
        + '</header><nav epub:type="toc" id="toc"><ol>' + items + '</ol></nav></body></html>';
}
function sectionXhtml(doc, text) {
    const lang = escapeXml(doc.languageCode);
    return '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n'
        + '<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="' + lang + '" lang="' + lang + '"><head><title>' + escapeXml(doc.title) + '</title>'
        + '<meta charset="utf-8"/><style>pre{white-space:pre-wrap;overflow-wrap:anywhere}</style></head>'
        + '<body><article><h1>' + escapeXml(doc.title) + '</h1><pre>' + escapeXml(text) + '</pre></article></body></html>';
}
async function buildClassicEpub(data, expected, signal) {
    const doc = validateClassic(data, expected);
    signal?.throwIfAborted();
    const writer = new ZipWriter(new BlobWriter('application/epub+zip'), { useWebWorkers: false });
    const enc = new TextEncoder();
    let raw = 0;
    let closed = false;
    const add = async (name, text, stored) => {
        signal?.throwIfAborted();
        raw += enc.encode(text).byteLength;
        if (raw > 48 * 1024 * 1024) throw new Error('EPUB is too large.');
        const options = { zip64: false, keepOrder: true };
        if (stored) { options.level = 0; options.extendedTimestamp = false; options.dataDescriptor = false; }
        if (signal) options.signal = signal;
        await writer.add(name, new TextReader(text), options);
    };
    try {
        await add('mimetype', 'application/epub+zip', true);
        await add('META-INF/container.xml', CONTAINER_XML, false);
        await add('OEBPS/content.opf', contentOpf(doc), false);
        await add('OEBPS/nav.xhtml', navXhtml(doc), false);
        for (let i = 0; i < doc.pages.length; i++) await add('OEBPS/section' + (i + 1) + '.xhtml', sectionXhtml(doc, doc.pages[i]), false);
        const blob = await writer.close();
        closed = true;
        signal?.throwIfAborted();
        if (blob.size > MAX_BYTES) throw new Error('EPUB is too large.');
        if (!blob.size) throw new Error('Export is invalid.');
        return new Blob([blob], { type: 'application/epub+zip' });
    } finally {
        if (!closed) await writer.close().catch(() => { /* An aborted ZIP may already be closed. */ });
    }
}
function decodeJson(bytes) {
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch (_err) { throw new Error('Export is invalid.'); }
}
async function readBoundedJson(res, signal) {
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_BYTES) throw new Error('Export is too large.');
    if (!res.body || typeof res.body.getReader !== 'function') throw new Error('Export failed.');
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    try {
        for (;;) {
            signal?.throwIfAborted();
            const step = await reader.read();
            signal?.throwIfAborted();
            if (step.done) break;
            size += step.value.byteLength;
            if (size > MAX_BYTES) throw new Error('Export is too large.');
            chunks.push(step.value);
        }
    } catch (err) {
        try { await reader.cancel(); } catch (_cancelErr) { /* The body is already closed. */ }
        throw err;
    }
    if (!size) throw new Error('Export is invalid.');
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    signal?.throwIfAborted();
    return decodeJson(bytes);
}
async function fetchClassic(id, account, signal) {
    if (!CLASSIC_ID.test(id)) throw new Error('Export does not match this edition.');
    const res = await fetch('/books/api/classics/' + id + '/export', {
        method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
        headers: { Accept: 'application/json', 'X-Streamio-Account': account }
    });
    const mime = String(res.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
    if (!res.ok || mime !== 'application/json') throw new Error('Export failed.');
    return readBoundedJson(res, signal);
}
function epubName(title) {
    // eslint-disable-next-line no-control-regex
    const clean = String(title || '').replace(/[\u0000-\u001f\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    return (clean || 'Classic') + '.epub';
}
function canExport(identity, book) {
    return typeof identity === 'string' && ACCOUNT.test(identity) && !!book && typeof book.id === 'string' && CLASSIC_ID.test(book.id)
        && typeof book.editionVersion === 'string' && /^[a-f0-9]{64}$/.test(book.editionVersion);
}
function ClassicDownload({ book, identity }) {
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState('');
    const acRef = React.useRef(null);
    const bookId = book && book.id;
    const edition = book && book.editionVersion;
    React.useEffect(() => {
        setError('');
        setBusy(false);
        return () => { const ctrl = acRef.current; acRef.current = null; ctrl?.abort(); };
    }, [identity, bookId, edition]);
    async function start() {
        if (!canExport(identity, book) || (acRef.current && !acRef.current.signal.aborted)) return;
        const ctrl = new AbortController();
        acRef.current = ctrl;
        const signal = ctrl.signal;
        const account = identity;
        const expected = { id: book.id, editionVersion: book.editionVersion, pageCount: book.pageCount };
        const mine = () => acRef.current === ctrl && !signal.aborted;
        const timeout = createTimeoutAbort(ctrl, () => { if (acRef.current === ctrl) setError('The download took too long. Please retry.'); }, 120000);
        setBusy(true);
        setError('');
        try {
            await checkAccount(account, signal);
            const existing = (await list(account)).find((item) => item.classicId === expected.id && item.editionVersion === expected.editionVersion && /\.epub$/i.test(item.name));
            await checkAccount(account, signal);
            if (existing) {
                if (mine()) window.location.assign(recentHref({ id: existing.id, mode: 'file', kind: 'book' }));
                return;
            }
            const payload = await fetchClassic(expected.id, account, signal);
            const blob = await buildClassicEpub(payload, expected, signal);
            await checkAccount(account, signal);
            const id = 'local:' + crypto.randomUUID();
            const title = String(payload.title || '').slice(0, 300);
            await save(account, { id, name: epubName(title), path: epubName(title), title, kind: 'books', classicId: expected.id, editionVersion: expected.editionVersion, size: blob.size }, blob, signal);
            await checkAccount(account, signal);
            if (!mine()) return;
            window.location.assign(recentHref({ id, mode: 'file', kind: 'book' }));
        } catch (err) {
            if (!mine()) return;
            setError(err instanceof Error && err.message ? err.message : 'Download failed.');
        } finally {
            timeout.dispose();
            if (acRef.current === ctrl) { acRef.current = null; setBusy(false); }
        }
    }
    function cancel() {
        const ctrl = acRef.current;
        acRef.current = null;
        ctrl?.abort();
        setBusy(false);
        setError('Download cancelled.');
    }
    return React.createElement(React.Fragment, null,
        React.createElement('button', { type: 'button', disabled: busy || !canExport(identity, book), 'aria-busy': busy ? 'true' : 'false', onClick: start }, busy ? copy.preparingEpub : copy.downloadEpub),
        busy ? React.createElement('button', { type: 'button', onClick: cancel }, copy.cancel) : null,
        error ? React.createElement('p', { role: 'alert' }, error) : null);
}
ClassicDownload.propTypes = { book: PropTypes.object.isRequired, identity: PropTypes.string.isRequired };
module.exports = ClassicDownload;
module.exports.buildClassicEpub = buildClassicEpub;
