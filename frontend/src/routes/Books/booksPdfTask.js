// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const { PDF_WORKER_URL } = require('./booksPdfRuntime');

// Each attempt owns its worker. PDF.js's implicit fallback caches a rejected
// worker import after a network failure, which otherwise poisons later attempts.
// Use the public PDFWorker({ port }) API, never mutate PDF.js private state.
function createPdfLoadingTask(pdfjs, options, { WorkerType, onWorkerError } = {}) {
    if (typeof WorkerType !== 'function') throw new Error('pdf_worker_unavailable');
    const port = new WorkerType(PDF_WORKER_URL, { type: 'module' });
    let worker, task, destroyed, released = false, failed = false;
    let rejectFailure;
    const failure = new Promise((_resolve, reject) => { rejectFailure = reject; });
    const release = () => {
        if (released) return;
        released = true;
        port.removeEventListener('error', workerFailed);
        port.removeEventListener('messageerror', workerFailed);
        try { worker?.destroy(); } finally { port.terminate(); }
    };
    const destroy = () => {
        if (destroyed) return destroyed;
        rejectFailure(new Error('pdf_loading_cancelled'));
        // The pinned runtime bounds native setup/termination and releases its
        // own fonts, network and handlers. Never cut off that cleanup here.
        let cleanup;
        try { cleanup = task?.destroy(); } catch (error) { cleanup = Promise.reject(error); }
        destroyed = Promise.resolve(cleanup).finally(release);
        return destroyed;
    };
    function workerFailed() {
        if (destroyed || failed) return;
        failed = true;
        const error = new Error('pdf_worker_unavailable');
        rejectFailure(error);
        try { onWorkerError?.(error); } finally { void destroy().catch(() => { /* Worker resources have been released. */ }); }
    }
    port.addEventListener('error', workerFailed);
    port.addEventListener('messageerror', workerFailed);
    try {
        worker = new pdfjs.PDFWorker({ port });
        task = pdfjs.getDocument({ ...options, worker });
    } catch (error) {
        release();
        throw error;
    }
    return {
        promise: Promise.race([task.promise, failure]),
        set onProgress(callback) { task.onProgress = callback; },
        destroy,
    };
}

module.exports = { createPdfLoadingTask };
