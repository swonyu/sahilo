const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../assets/books/pdfjs/pdf.mjs'), 'utf8');
const extract = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const classes = extract('class FontLoader {', 'class FontFaceObject {') + extract('class PDFDocumentLoadingTask {', 'class PDFDataRangeTransport {') + extract('class WorkerTransport {', 'class RenderTask {');
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// Execute the actual pinned runtime classes. Only worker messages, DOM fonts,
// transport and timers are controlled; cleanup is not reimplemented here.
function fixture({ setupPending = false } = {}) {
    const counters = { network: 0, objects: 0, handler: 0, filters: 0, renderer: 0, worker: 0 };
    const ownerDocument = { fonts: new Set() }, termination = deferred(), warnings = [];
    const context = { Promise, console, setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 30)), clearTimeout,
        PDFObjects: class { clear() { counters.objects++; } }, ObjectHandler: class {}, TextLayer: { cleanup() {} },
        AbortException: Error, shadow: (object, key, value) => object[key] = value, AnnotationStorage: class {},
        assert() {}, warn: message => warnings.push(message), info() {}, RenderingIntentFlag: {}, AnnotationMode: {},
    };
    vm.createContext(context);
    vm.runInContext(classes + '\nthis.testClasses = { PDFDocumentLoadingTask, WorkerTransport };', context);
    const { PDFDocumentLoadingTask, WorkerTransport } = context.testClasses;
    const task = new PDFDocumentLoadingTask();
    task._rendererWorker = { destroy() { counters.renderer++; } };
    task._worker = { port: {}, destroy() { counters.worker++; } };
    const handler = { on() {}, sendWithPromise(name) { assert.equal(name, 'Terminate'); return termination.promise; }, destroy() { counters.handler++; } };
    const transport = new WorkerTransport(handler, task, { cancelAllRequests() { counters.network++; } }, { ownerDocument }, { filterFactory: { destroy() { counters.filters++; } } }, {});
    transport.fontLoader.addNativeFontFace({ name: 'test-font' });
    task._transport = setupPending ? null : transport;
    if (!setupPending) task._setupCapability.resolve();
    return { task, transport, termination, ownerDocument, counters, warnings };
}

function cleaned(f) {
    assert.equal(f.ownerDocument.fonts.size, 0, 'native document fonts released');
    assert.deepEqual(f.counters, { network: 1, objects: 1, handler: 1, filters: 1, renderer: 1, worker: 1 });
    assert.equal(f.task._transport, null);
    assert.equal(f.task._worker, null);
}

test('pinned PDF.js releases native resources after normal termination', async () => {
    const f = fixture(); f.termination.resolve(); await f.task.destroy(); cleaned(f);
    assert.deepEqual(f.warnings, []);
});

test('pinned PDF.js releases fonts, network and handlers even when termination rejects', async () => {
    const f = fixture(); f.termination.reject(new Error('dead worker'));
    await assert.rejects(f.task.destroy(), /dead worker/); cleaned(f);
});

test('pinned PDF.js bounds missing termination acknowledgement and still cleans native resources', async () => {
    const f = fixture();
    const closing = f.task.destroy().then(() => 'resolved', () => 'rejected');
    try {
        assert.equal(await Promise.race([closing, delay(150).then(() => 'pending')]), 'rejected');
        cleaned(f); assert.equal(f.warnings.length, 1);
    } finally { f.termination.resolve(); await closing; }
});

test('pinned PDF.js bounds incomplete startup before releasing its owned worker', async () => {
    const f = fixture({ setupPending: true });
    const closing = f.task.destroy().then(() => 'resolved', () => 'rejected');
    try {
        assert.equal(await Promise.race([closing, delay(150).then(() => 'pending')]), 'resolved');
        assert.equal(f.counters.worker, 1); assert.equal(f.counters.renderer, 1);
        assert.equal(f.warnings.length, 1);
    } finally { f.task._setupCapability.resolve(); await closing; }
});

test('the application wrapper waits for actual pinned PDF.js cleanup before releasing the port', async () => {
    const f = fixture(); let released = false;
    const { createPdfLoadingTask } = require('../src/routes/Books/booksPdfTask');
    class WorkerType {
        addEventListener() {} removeEventListener() {}
        terminate() { cleaned(f); released = true; }
    }
    const wrapped = createPdfLoadingTask({ PDFWorker: class { destroy() {} }, getDocument() { return f.task; } }, {}, { WorkerType });
    f.task._capability.resolve({ numPages: 1 }); await wrapped.promise;
    await assert.rejects(wrapped.destroy(), /termination timed out/);
    assert.equal(released, true); cleaned(f);
});
