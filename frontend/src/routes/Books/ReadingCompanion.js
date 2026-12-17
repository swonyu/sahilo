// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const featureCopy = require('../../translations/readingDiscovery.en.json').readingCompanion;
const React = require('react');
const PropTypes = require('prop-types');
const { createPrivateNotes, normalizeAnchor, priorReferences, createPassage, readPassage, estimateMinutes } = require('./readingToolsModel');
const styles = require('./ReadingTools.less');
const ReadingTools = ({ owner, resource, title, bookId, initialPassage = '', section, total, text = '', offset = 0, unit = 'Page', currentOwner, onJump, readSection, visibleTextLength = 0, fraction = 0, audioRemaining, audioNext }) => {
    const [notes, setNotes] = React.useState([]);
    const [draft, setDraft] = React.useState('');
    const [query, setQuery] = React.useState('');
    const [references, setReferences] = React.useState(null);
    const [share, setShare] = React.useState('');
    const [incoming, setIncoming] = React.useState('');
    const [message, setMessage] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [pace, setPace] = React.useState({ units: 0, seconds: 0, characters: 0 });
    const cache = React.useRef(new Map());
    const [nextText, setNextText] = React.useState('');
    const latest = React.useRef({ owner, resource, section, currentOwner, readSection });
    latest.current = { owner, resource, section, currentOwner, readSection };
    const store = React.useMemo(() => createPrivateNotes({ storage: { getItem: (key) => window.localStorage.getItem(key), setItem: (key, value) => window.localStorage.setItem(key, value) }, owner, resource, currentOwner: () => latest.current.currentOwner() }), [owner, resource]);
    const owned = React.useCallback(() => latest.current.owner === owner && latest.current.resource === resource && latest.current.currentOwner() === owner, [owner, resource]);
    React.useEffect(() => {
        cache.current = new Map(); setNotes([]); setDraft(''); setReferences(null); setShare(''); setIncoming(initialPassage); setPace({ units: 0, seconds: 0, characters: 0 });
        try { setNotes(store.read()); setMessage(''); } catch (error) { setMessage(error.message); }
        return () => { cache.current.clear(); };
    }, [store, initialPassage]);
    React.useEffect(() => { if (text) cache.current.set(section, text); }, [section, text]);
    React.useEffect(() => {
        let active = true; setNextText('');
        if (latest.current.readSection && section < total) latest.current.readSection(section + 1).then((value) => { if (active && owned()) setNextText(value); }).catch(() => { /* Estimates remain unavailable when the next section cannot be read. */ });
        return () => { active = false; };
    }, [owner, resource, section, total, owned]);
    React.useEffect(() => {
        let elapsed = 0;
        const timer = setInterval(() => { if (!document.hidden && document.hasFocus() && owned()) elapsed += 1; }, 1000);
        return () => { clearInterval(timer); if (elapsed >= 10 && elapsed <= 1800 && owned()) setPace((value) => ({ units: value.units + 1, seconds: value.seconds + elapsed, characters: value.characters + (cache.current.get(section)?.length || 0) })); };
    }, [owner, resource, section, owned]);
    const act = (fn) => { if (!owned()) { setNotes([]); setMessage('Reopen this title after signing in.'); return; } try { fn(); } catch (error) { setMessage(error.message || 'This action could not be completed.'); } };
    const load = async (number) => {
        if (cache.current.has(number)) return cache.current.get(number);
        if (!readSection) return '';
        const value = await readSection(number);
        if (!owned()) throw new Error('Your reading session changed.');
        cache.current.set(number, value);
        if (cache.current.size > 100) cache.current.delete(cache.current.keys().next().value);
        return value;
    };
    const search = async () => {
        if (!owned() || query.trim().length < 2 || busy) return;
        const boundary = section, cutoff = visibleTextLength;
        setBusy(true); setReferences(null); setMessage('Searching earlier text…');
        try {
            const result = [];
            for (let number = 1; number < boundary && result.length < 30; number++) {
                if (!owned() || latest.current.section !== boundary) return;
                const value = await load(number);
                result.push(...priorReferences(new Map([[number, value]]), query, boundary, cutoff).slice(0, 30 - result.length));
            }
            if (!owned() || latest.current.section !== boundary) return;
            setReferences({ boundary, result }); setMessage(result.length ? `${result.length} earlier reference${result.length === 1 ? '' : 's'}.` : 'No earlier reference found in the available text.');
        } catch (error) { if (owned()) setMessage(error.message); } finally { setBusy(false); }
    };
    const copyPassage = async () => {
        if (!owned()) return;
        try {
            const selected = window.getSelection()?.toString() || '';
            const packet = createPassage({ title, bookId, section, anchor: selected });
            if (!normalizeAnchor(text).includes(packet.anchor)) throw new Error('Select a short passage in the current text first.');
            const link = `${window.location.origin}${window.location.pathname}#/books?passage=${encodeURIComponent(JSON.stringify(packet))}`;
            setShare(link);
            if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(link); if (owned()) setMessage('Passage link copied. Send it only to the people you choose.'); }
            else setMessage('Copy the passage link below.');
        } catch (error) { if (owned()) setMessage(error.message || 'Copy the passage link below.'); }
    };
    const locate = async () => {
        if (!owned() || busy) return;
        const boundary = section;
        setBusy(true);
        try {
            const packet = readPassage(incoming);
            // Verify the anchor against actual text; a title or section hint alone is never a match.
            const order = [...new Set([packet.section, ...Array.from({ length: total }, (_, index) => index + 1)])].filter((value) => value <= total);
            let found = null;
            for (const number of order) { if (!owned() || latest.current.section !== boundary) return; const candidate = normalizeAnchor(await load(number)); if (candidate.includes(packet.anchor)) { found = number; break; } if (!owned()) return; }
            if (!owned() || latest.current.section !== boundary) return;
            if (found === null) throw new Error('This passage was not found in this text. Open the matching book or edition.');
            onJump(found, 0, packet.anchor); setMessage(`Passage found in ${unit.toLowerCase()} ${found}.`);
        } catch (error) { if (owned()) setMessage(error.message); } finally { setBusy(false); }
    };
    const remaining = text && pace.characters ? estimateMinutes(text.length * (1 - Math.max(0, Math.min(1, fraction))), pace.characters, pace.seconds) : estimateMinutes(total - section, pace.units, pace.seconds);
    const next = text && nextText && pace.characters ? estimateMinutes(nextText.length, pace.characters, pace.seconds) : estimateMinutes(1, pace.units, pace.seconds);
    return <details className={styles['reading-tools']} open={initialPassage ? true : undefined} onKeyDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()}>
        <summary>{featureCopy.readingCompanion}</summary>
        <p>{audioRemaining !== undefined ? `Chapter remaining: ${Math.max(0, Math.ceil(audioRemaining / 60))} min${Number.isFinite(audioNext) ? ` · Next chapter: ${Math.ceil(audioNext / 60)} min at your playback speed` : ''}` : remaining ? `About ${remaining} min left in this ${text ? unit.toLowerCase() : 'title'} · Next ${unit.toLowerCase()}: ${next} min at your measured pace` : `Read a ${unit.toLowerCase()} for at least 10 seconds to estimate your pace.`}</p>
        <form onSubmit={(event) => { event.preventDefault(); act(() => { setNotes(store.add(draft, section, offset)); setDraft(''); setMessage(`Private note pinned to ${unit.toLowerCase()} ${section}.`); }); }}>
            <label>{featureCopy.privateNoteAtThisPlace}<textarea maxLength={500} value={draft} onChange={(event) => setDraft(event.target.value)} required rows={2} /></label>
            <button type={'submit'}>{featureCopy.pinNoteHere}</button>
        </form>
        <p>{featureCopy.notesStayInThisBrowserSeparated}</p>
        {notes.length > 0 && <ul>{notes.map((note) => <li key={note.id}><button type={'button'} onClick={() => act(() => onJump(note.section, note.offset))}>{unit} {note.section}{audioRemaining !== undefined ? ` · ${Math.floor(note.offset / 60)}:${String(Math.floor(note.offset) % 60).padStart(2, '0')}` : ''} · {note.text}</button><button type={'button'} aria-label={`Delete note: ${note.text}`} onClick={() => act(() => setNotes(store.remove(note.id)))}>{featureCopy.delete}</button></li>)}</ul>}
        {text && <><form onSubmit={(event) => { event.preventDefault(); void search(); }}>
            <label>{featureCopy.whoWasThisAgain}<input type={'search'} maxLength={100} minLength={2} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={'Character or name'} required /></label>
            <button type={'submit'} disabled={busy}>{featureCopy.findEarlierReferences}</button>
        </form><p>{featureCopy.onlyEarlierSectionsOrPagesAppear}</p>
        {references?.boundary === section && <ul>{references.result.map((reference, index) => <li key={index}><button type={'button'} onClick={() => act(() => onJump(reference.section, 0))}>{unit} {reference.section}</button><q dir={'auto'}>{reference.text}</q></li>)}</ul>}
        <button type={'button'} onClick={() => void copyPassage()}>{featureCopy.copySelectedPassageLink}</button>
        {share && <label>{featureCopy.passageLink}<input readOnly value={share} onFocus={(event) => event.currentTarget.select()} /></label>}
        <form onSubmit={(event) => { event.preventDefault(); void locate(); }}><label>{featureCopy.findASharedPassage}<input value={incoming} maxLength={6000} onChange={(event) => setIncoming(event.target.value)} placeholder={'Paste a passage link'} required /></label><button type={'submit'} disabled={busy}>{featureCopy.openPassageInThisText}</button></form></>}
        {message && <p role={'status'}>{message}</p>}
    </details>;
};
ReadingTools.propTypes = { owner: PropTypes.string.isRequired, resource: PropTypes.string.isRequired, title: PropTypes.string.isRequired, bookId: PropTypes.string, initialPassage: PropTypes.string, section: PropTypes.number.isRequired, total: PropTypes.number.isRequired, text: PropTypes.string, offset: PropTypes.number, unit: PropTypes.string, currentOwner: PropTypes.func.isRequired, onJump: PropTypes.func.isRequired, readSection: PropTypes.func, visibleTextLength: PropTypes.number, fraction: PropTypes.number, audioRemaining: PropTypes.number, audioNext: PropTypes.number };
module.exports = ReadingTools;
