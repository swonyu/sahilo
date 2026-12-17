const test = require('node:test');
const assert = require('node:assert/strict');
const { ZipReader, BlobReader, TextWriter } = require('@zip.js/zip.js');
const { XMLParser, XMLValidator } = require('../../gateway/node_modules/fast-xml-parser');
const { buildClassicEpub } = require('../src/routes/Books/ClassicDownload');

test('a synthetic classic with verified test checksums becomes a valid EPUB, with exact sections, attribution and cancellation', async () => {
    const { createClassicReader } = await import('./fixtures/books.mjs');
    const doc = createClassicReader().exportBook('pg-1497');
    const blob = await buildClassicEpub(doc, doc, new AbortController().signal);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    assert.equal(new DataView(bytes.buffer).getUint16(28, true), 0, 'EPUB mimetype must have no extra fields');
    const zip = new ZipReader(new BlobReader(blob));
    try {
        const entries = await zip.getEntries();
        assert.equal(entries.length, doc.pageCount + 4);
        assert.equal(entries[0].filename, 'mimetype');
        assert.equal(entries[0].compressionMethod, 0);
        assert.equal(await entries[0].getData(new TextWriter()), 'application/epub+zip');
        const parser = new XMLParser({ parseTagValue: false, trimValues: false });
        let count = 0;
        for (const entry of entries.slice(1)) {
            const xml = await entry.getData(new TextWriter());
            assert.equal(XMLValidator.validate(xml), true, entry.filename);
            if (/\/section\d+\.xhtml$/.test(entry.filename)) {
                assert.equal(parser.parse(xml).html.body.article.pre, doc.pages[count++]);
            }
            if (entry.filename === 'OEBPS/content.opf') {
                assert.ok(xml.includes(doc.sourceUrl));
                assert.ok(xml.includes(doc.license.url));
                assert.ok(xml.includes('<dc:creator>Plato</dc:creator>'));
            }
        }
        assert.equal(count, doc.pageCount);
    } finally { await zip.close(); }
    await assert.rejects(buildClassicEpub(doc, { ...doc, editionVersion: 'f'.repeat(64) }), /does not match/);
    const cancelled = new AbortController(); cancelled.abort();
    await assert.rejects(buildClassicEpub(doc, doc, cancelled.signal), error => error.name === 'AbortError');
    const escaped = { ...doc, pages: ['<script> & "quotes"'], pageCount: 1 };
    const safe = new ZipReader(new BlobReader(await buildClassicEpub(escaped, escaped)));
    try {
        const entry = (await safe.getEntries()).find(e => e.filename === 'OEBPS/section1.xhtml');
        const xml = await entry.getData(new TextWriter());
        assert.ok(!xml.includes('<script>')); assert.ok(xml.includes('&lt;script&gt; &amp;'));
    } finally { await safe.close(); }
});

test('an unmounted or changed account cannot save or open an EPUB download', async () => {
    const { loadActualModule, findNode } = require('./helpers/actualModuleHarness.cjs');
    const { createClassicReader } = await import('./fixtures/books.mjs');
    const doc = createClassicReader().exportBook('pg-1656');
    let saves = 0, routes = 0;
    const make = (checkAccount, entries = []) => {
        const cleanup = [];
        const react = { Fragment: 'fragment', createElement: (type, attrs, ...children) => ({type, attrs, children}),
            useState: initial => [initial, () => {}], useRef: initial => ({current:initial}), useEffect: fn => cleanup.push(fn()) };
        const Component = loadActualModule('routes/Books/ClassicDownload.js', {
            react, '../ReadingTorrents/shelf': {checkAccount, list:async()=>entries, save: async()=>{saves++;}},
        }, {AbortController, URL, TextEncoder, Blob, Response, crypto, fetch:async()=>Response.json(doc), window:{location:{assign(){routes++;}}}});
        return {tree:Component({book:doc,identity:'a'.repeat(64)}),unmount:()=>cleanup.forEach(fn=>fn?.())};
    };
    let release;
    const pending = new Promise(resolve=>{release=resolve;});
    const first = make(async (_,signal)=>{await pending;signal.throwIfAborted();});
    const work = findNode(first.tree,n=>n.type==='button').attrs.onClick();
    first.unmount();release();await work;
    assert.equal(saves,0);assert.equal(routes,0);
    let checks=0;
    const changed = make(async()=>{if(++checks===3)throw new Error('account changed');});
    await findNode(changed.tree,n=>n.type==='button').attrs.onClick();
    assert.equal(checks,3);assert.equal(saves,0);assert.equal(routes,0);changed.unmount();
    const saved = make(async()=>{}, [{ id:'local:12345678-1234-1234-1234-123456789012', name:'Apology.epub', classicId:doc.id, editionVersion:doc.editionVersion }]);
    await findNode(saved.tree,n=>n.type==='button').attrs.onClick();
    assert.equal(saves,0);assert.equal(routes,1);saved.unmount();
});
