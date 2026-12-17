// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const inventory = require('../../../scripts/pdfjs-runtime-assets.json');
const PDFJS_ROOT = `/books-assets/pdfjs-${inventory.version}/`;
const PDF_WORKER_URL = `${PDFJS_ROOT}pdf.worker.mjs`;

// Cache code and static fonts/maps only, never PDFs, account responses or page
// navigation. The build checks this inventory against the pinned runtime bytes.
async function preparePdfRuntime({ signal, onProgress = () => undefined, fetchImpl = globalThis.fetch, timeoutMs = 90000 } = {}) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, Math.min(90000, Math.max(1, timeoutMs)));
    let next = 0, complete = 0, bytes = 0;
    const check = () => { if (controller.signal.aborted) throw new Error('pdf_runtime_cancelled'); };
    const worker = async () => {
        while (next < inventory.files.length) {
            check();
            const asset = inventory.files[next++];
            const response = await fetchImpl(PDFJS_ROOT + asset.path, {
                credentials: 'same-origin', redirect: 'error', cache: 'force-cache',
                integrity: asset.integrity, signal: controller.signal,
            });
            check();
            if (response.status !== 200 || !response.body || /(?:text\/html|application\/json)/i.test(response.headers.get('content-type') || '')) {
                await response.body?.cancel();
                throw new Error('pdf_runtime_unavailable');
            }
            const length = response.headers.get('content-length');
            const encoded = response.headers.get('content-encoding');
            if ((!encoded || encoded === 'identity') && length !== null && Number(length) !== asset.bytes) { await response.body.cancel(); throw new Error('pdf_runtime_size'); }
            const reader = response.body.getReader();
            let received = 0;
            try {
                while (true) {
                    check();
                    const { done, value } = await reader.read();
                    check();
                    if (done) break;
                    received += value.byteLength;
                    if (received > asset.bytes) throw new Error('pdf_runtime_size');
                }
                if (received !== asset.bytes) throw new Error('pdf_runtime_size');
            } finally {
                await reader.cancel().catch(() => { /* An aborted transfer is already closed. */ });
                reader.releaseLock();
            }
            check();
            bytes += received; complete++;
            onProgress({ complete, total: inventory.files.length });
        }
    };
    const jobs = Array.from({ length: 3 }, () => worker().catch((error) => { abort(); throw error; }));
    try {
        const results = await Promise.allSettled(jobs);
        const failure = results.find((result) => result.status === 'rejected');
        if (failure) throw failure.reason;
        check();
        return { files: complete, bytes };
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
    }
}

module.exports = { PDFJS_ROOT, PDF_WORKER_URL, preparePdfRuntime };
