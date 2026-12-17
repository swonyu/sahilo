'use strict';

const { normalizeSubtitleLanguage } = require('./subtitleLanguage');

// Require a supported text-subtitle header before interpreting BOM-less bytes
// as UTF-16. NUL bytes alone can also occur in malformed or binary input.
const SUBTITLE_HEADER = /^\s*(?:WEBVTT(?:[ \t\r\n]|$)|\[(?:Script Info|Events)\][ \t]*(?:\r?\n|$)|\d+[ \t]*\r?\n[ \t]*\d{2}:\d{2}:\d{2}[,.]\d{3}[ \t]*-->[ \t]*\d{2}:\d{2}:\d{2}[,.]\d{3}(?:[ \t\r\n]|$))/i;

function prepareLocalSubtitleBuffer(buffer, preferredLanguage, findLanguage) {
    const bytes = new Uint8Array(buffer);
    // Preserve Unicode BOMs; the video engine already decodes UTF-16 and UTF-8.
    if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) return buffer;
    const prefix = bytes.subarray(0, 1024);
    if (bytes.length % 2 === 0 && prefix.includes(0)) {
        for (const encoding of ['utf-16le', 'utf-16be']) {
            if (!SUBTITLE_HEADER.test(new TextDecoder(encoding).decode(prefix))) continue;
            try {
                return new TextEncoder().encode(new TextDecoder(encoding, { fatal: true }).decode(bytes)).buffer;
            } catch {
                // Leave invalid Unicode to the ordinary parsing and error path.
                return buffer;
            }
        }
    }
    if (normalizeSubtitleLanguage(preferredLanguage, findLanguage) !== 'ara') return buffer;
    try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        return buffer;
    } catch {
        // Local files have no language metadata. Only use the Arabic legacy
        // decoder when the viewer explicitly selected Arabic as their preference.
        return new TextEncoder().encode(new TextDecoder('windows-1256').decode(bytes)).buffer;
    }
}

module.exports = { prepareLocalSubtitleBuffer };
