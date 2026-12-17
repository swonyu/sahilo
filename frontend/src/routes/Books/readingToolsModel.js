// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const OWNER = /^[a-f0-9]{64}$/;
const normalizeAnchor = (text) => String(text || '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
function createPrivateNotes({ storage, owner, resource, currentOwner }) {
    const check = () => { if (!OWNER.test(owner || '') || currentOwner() !== owner || typeof resource !== 'string' || !resource || resource.length > 2048) throw new Error('Private notes are unavailable for this session.'); };
    const key = `streamio-private-notes-v1:${owner}:${encodeURIComponent(resource)}`;
    const read = () => {
        check(); const raw = storage.getItem(key); check();
        if (!raw) return [];
        if (raw.length > 100000) throw new Error('Private notes could not be read.');
        const rows = JSON.parse(raw);
        if (!Array.isArray(rows) || rows.length > 100 || rows.some((row) => !row || typeof row.id !== 'string' || typeof row.text !== 'string' || row.text.length > 500 || !Number.isSafeInteger(row.section) || row.section < 1 || !Number.isFinite(row.offset) || row.offset < 0 || row.offset > 1e9)) throw new Error('Private notes could not be read.');
        return rows;
    };
    const write = (rows) => { check(); storage.setItem(key, JSON.stringify(rows)); return rows; };
    return {
        read,
        add(text, section, offset = 0) {
            check(); text = String(text).trim();
            if (!text || text.length > 500 || !Number.isSafeInteger(section) || section < 1 || !Number.isFinite(offset) || offset < 0 || offset > 1e9) throw new Error('Choose a valid place and a note of up to 500 characters.');
            const rows = read();
            if (rows.length >= 100) throw new Error('This title has 100 notes. Remove a note before adding another.');
            return write([...rows, { id: globalThis.crypto.randomUUID(), text, section, offset }]);
        },
        remove(id) { return write(read().filter((row) => row.id !== id)); },
    };
}
function priorReferences(sections, query, currentSection, visibleTextLength) {
    const needle = normalizeAnchor(query).toLocaleLowerCase();
    if (needle.length < 2 || needle.length > 100) return [];
    const result = [];
    [...sections.entries()].sort(([a], [b]) => a - b).forEach(([section, text]) => {
        if (section > currentSection) return;
        const safe = section === currentSection ? text.slice(0, Math.max(0, visibleTextLength)) : text;
        const haystack = normalizeAnchor(safe);
        let at = haystack.toLocaleLowerCase().indexOf(needle);
        while (at >= 0 && result.length < 30) {
            result.push({ section, text: haystack.slice(Math.max(0, at - 80), Math.min(haystack.length, at + needle.length + 140)) });
            at = haystack.toLocaleLowerCase().indexOf(needle, at + needle.length);
        }
    });
    return result;
}
function createPassage({ title, bookId, section, anchor }) {
    anchor = normalizeAnchor(anchor);
    if (!Number.isSafeInteger(section) || section < 1 || anchor.length < 12 || anchor.length > 240) throw new Error('Select a passage between 12 and 240 characters.');
    return { v: 1, title: String(title).slice(0, 300), ...(typeof bookId === 'string' && /^[a-z0-9][a-z0-9_.-]{0,119}$/i.test(bookId) && bookId !== 'local' ? { bookId } : {}), section, anchor };
}
function readPassage(value) {
    let encoded = value.trim();
    if (encoded.length > 6000) throw new Error('That passage link is too long.');
    if (encoded.includes('#/books?')) encoded = new URLSearchParams(encoded.split('#/books?')[1]).get('passage') || '';
    else if (encoded.includes('#passage=')) encoded = decodeURIComponent(encoded.split('#passage=')[1]);
    const packet = JSON.parse(encoded);
    if (packet?.v !== 1 || typeof packet.title !== 'string' || packet.title.length > 300 || typeof packet.anchor !== 'string') throw new Error('This is not a passage link.');
    return createPassage(packet);
}
function passageParts(text, anchor) {
    if (!anchor) return null;
    const escaped = normalizeAnchor(anchor).split(' ').map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
    const match = new RegExp(escaped, 'u').exec(text);
    return match ? [text.slice(0, match.index), match[0], text.slice(match.index + match[0].length)] : null;
}
const estimateMinutes = (units, sampleUnits, sampleSeconds) => sampleUnits >= 1 && sampleSeconds >= 10 && units >= 0 ? Math.max(1, Math.ceil(units * sampleSeconds / sampleUnits / 60)) : null;
module.exports = { createPrivateNotes, normalizeAnchor, priorReferences, createPassage, readPassage, estimateMinutes, passageParts };
