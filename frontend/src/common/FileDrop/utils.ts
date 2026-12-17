import { MIME_SIGNATURES } from 'stremio/common/CONSTANTS';

const SIGNATURES = MIME_SIGNATURES as Record<string, string[]>;

const isSubtitleHeader = (bytes: Uint8Array, type: string) => {
    if (type !== 'application/x-subrip' && type !== 'text/vtt') return false;
    let encodings: string[];
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) encodings = ['utf-8'];
    else if (bytes[0] === 0xff && bytes[1] === 0xfe) encodings = ['utf-16le'];
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) encodings = ['utf-16be'];
    else if (bytes.includes(0)) encodings = ['utf-16le', 'utf-16be'];
    else encodings = ['utf-8'];

    return encodings.some((encoding) => {
        const header = new TextDecoder(encoding).decode(bytes);
        return type === 'text/vtt' ? /^WEBVTT(?:[ \t\r\n]|$)/.test(header) :
            // The ending timestamp can extend beyond the 64-byte UTF-16
            // header. Full timing validation happens when the player parses it.
            /^\d+[ \t]*\r?\n[ \t]*\d{2}:\d{2}:\d{2}[,.]\d{3}[ \t]*-->[ \t]*\d{2}:/.test(header);
    });
};

const isFileType = (buffer: ArrayBuffer, type: string, strictSubtitleHeader = false) => {
    const signatures = SIGNATURES[type];
    const array = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 64));
    return (!strictSubtitleHeader && signatures.some((signature) => {
        const signatureBuffer = Buffer.from(signature, 'hex');
        const bufferToCompare = array.subarray(0, signatureBuffer.length);

        return Buffer.compare(signatureBuffer, bufferToCompare) === 0;
    })) || isSubtitleHeader(array, type);
};

const isFileTypeSupported = (buffer: ArrayBuffer) => {
    return Object.keys(SIGNATURES).some((type) => isFileType(buffer, type));
};

export {
    isFileType,
    isFileTypeSupported,
};
