const test = require('node:test');
const assert = require('node:assert/strict');
const { createPdfLoadingTask } = require('../src/routes/Books/booksPdfTask');
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

function runtime({ stalledCleanup = false, constructorError = false } = {}) {
    const ports = [], tasks = [], wrappers = [];
    class WorkerType {
        constructor(url, options) { this.url = url; this.options = options; this.listeners = new Map(); this.terminations = 0; ports.push(this); }
        addEventListener(type, listener) { this.listeners.set(type, listener); }
        removeEventListener(type) { this.listeners.delete(type); }
        terminate() { this.terminations++; }
        fail(type = 'error') { this.listeners.get(type)?.({}); }
    }
    const pdfjs = {
        GlobalWorkerOptions: Object.freeze({ workerPort: null }),
        PDFWorker: class {
            constructor({ port }) { if (constructorError) throw new Error('setup_failed'); this.port = port; this.destructions = 0; wrappers.push(this); }
            destroy() { this.destructions++; }
        },
        getDocument(options) {
            assert.ok(options.worker instanceof this.PDFWorker, 'implicit PDF.js fallback must never run');
            const pending = deferred(), cleanup = deferred();
            const task = { ...pending, options, cleanup, destructions: 0, destroy() { this.destructions++; return stalledCleanup ? cleanup.promise : Promise.resolve(); } };
            tasks.push(task); return task;
        },
    };
    return { pdfjs, WorkerType, ports, tasks, wrappers, open(onWorkerError) { return createPdfLoadingTask(pdfjs, { data: new Uint8Array([1]) }, { WorkerType, onWorkerError }); } };
}

test('a failed startup can retry using the same PDF.js module with a new worker', async () => {
    const r = runtime(); let errors = 0;
    const first = r.open(() => errors++);
    const rejected = assert.rejects(first.promise, /pdf_worker_unavailable/);
    r.ports[0].fail(); await rejected; await first.destroy();
    assert.equal(errors, 1); assert.equal(r.ports[0].terminations, 1);
    const next = r.open(); r.tasks[1].resolve({ numPages: 5 });
    assert.equal((await next.promise).numPages, 5);
    assert.notEqual(r.tasks[0].options.worker, r.tasks[1].options.worker);
    assert.equal(r.pdfjs.GlobalWorkerOptions.workerPort, null);
    await next.destroy(); assert.equal(r.ports[1].terminations, 1);
});

test('normal close is idempotent and releases the document before worker termination', async () => {
    const r = runtime(); const reader = r.open(); r.tasks[0].resolve({ numPages: 1 }); await reader.promise;
    const progress = () => {}; reader.onProgress = progress; assert.equal(r.tasks[0].onProgress, progress);
    const closing = reader.destroy(); assert.equal(reader.destroy(), closing); await closing;
    assert.equal(r.tasks[0].destructions, 1); assert.equal(r.wrappers[0].destructions, 1); assert.equal(r.ports[0].terminations, 1);
    assert.equal(r.ports[0].listeners.size, 0);
});

test('cancellation settles the load but does not close the port before native cleanup', async () => {
    const r = runtime({ stalledCleanup: true }); const reader = r.open();
    const rejected = assert.rejects(reader.promise, /pdf_loading_cancelled/);
    const closing = reader.destroy(); await rejected;
    assert.equal(r.ports[0].terminations, 0);
    r.tasks[0].cleanup.resolve(); await closing;
    assert.equal(r.ports[0].terminations, 1); assert.equal(r.tasks[0].destructions, 1);
});

test('a late worker error notifies once and releases the port only after native cleanup', async () => {
    const r = runtime({ stalledCleanup: true }); let errors = 0;
    const reader = r.open(() => errors++); r.tasks[0].resolve({ numPages: 1 }); await reader.promise;
    r.ports[0].fail('messageerror'); r.ports[0].fail();
    assert.equal(errors, 1); assert.equal(r.ports[0].terminations, 0);
    r.tasks[0].cleanup.resolve();
    await reader.destroy(); assert.equal(r.ports[0].terminations, 1);
});

test('constructor and unsupported-worker failures do not fall back to a main-thread import', () => {
    const r = runtime({ constructorError: true });
    assert.throws(() => r.open(), /setup_failed/);
    assert.equal(r.ports[0].terminations, 1); assert.equal(r.tasks.length, 0);
    assert.throws(() => createPdfLoadingTask(r.pdfjs, {}), /pdf_worker_unavailable/);
    assert.equal(r.ports.length, 1);
});
