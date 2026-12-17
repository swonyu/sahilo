const { pdfHttpError } = require('./booksAvailability');
const { MAX_PDF_BYTES: MAX_DOWNLOAD_BYTES } = require('./booksPolicy');

const checkedPdf = async (blob) => {
    if (await blob.slice(0, 5).text() !== '%PDF-') throw new Error('pdf_download_invalid_signature');
    return blob;
};

async function fetchPdfBlob(url, { fetchImpl = fetch, signal, onProgress = null, maximum = MAX_DOWNLOAD_BYTES, timeoutMs = 120000 } = {}) {
    const controller = new AbortController();
    let timedOut = false;
    const externalAbort = () => controller.abort();
    signal?.addEventListener('abort', externalAbort, { once: true });
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    try {
        signal?.throwIfAborted();
        const response = await fetchImpl(url, { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal: controller.signal, headers: { Accept: 'application/pdf' } });
        if (response.status !== 200) throw pdfHttpError(response, `pdf_download_http_${response.status}`);
        const contentType = response.headers?.get?.('content-type') || '';
        if (!/^application\/pdf(?:\s*;|$)/i.test(contentType)) throw new Error('pdf_download_invalid_type');
        const advertised = Number(response.headers?.get?.('content-length'));
        if (Number.isFinite(advertised) && advertised > maximum) throw new Error('pdf_download_too_large');
        if (!response.body?.getReader) {
            const blob = await response.blob();
            if (!blob.size || blob.size > maximum) throw new Error('pdf_download_too_large');
            if (advertised > 0 && blob.size !== advertised) throw new Error('pdf_download_truncated');
            if (onProgress) onProgress(blob.size, blob.size);
            return await checkedPdf(blob);
        }
        const reader = response.body.getReader();
        const chunks = [];
        let received = 0;
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                received += value.byteLength;
                if (received > maximum || (Number.isFinite(advertised) && advertised > 0 && received > advertised)) {
                    await reader.cancel();
                    throw new Error('pdf_download_too_large');
                }
                chunks.push(value);
                if (onProgress) onProgress(received, Number.isFinite(advertised) ? advertised : 0);
            }
        } finally { reader.releaseLock?.(); }
        if (!received || (Number.isFinite(advertised) && advertised > 0 && received !== advertised)) throw new Error('pdf_download_truncated');
        return await checkedPdf(new Blob(chunks, { type: 'application/pdf' }));
    } catch (error) {
        if (timedOut) { const timeoutError = new Error('pdf_download_timeout'); timeoutError.name = 'TimeoutError'; throw timeoutError; }
        throw error;
    } finally { clearTimeout(timeout); signal?.removeEventListener('abort', externalAbort); }
}

module.exports = { MAX_DOWNLOAD_BYTES, fetchPdfBlob };
