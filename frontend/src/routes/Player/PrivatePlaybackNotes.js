// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const featureCopy = require('../../translations/readingDiscovery.en.json').privatePlaybackNotes;
const React = require('react');
const PropTypes = require('prop-types');
const FocusLock = require('react-focus-lock').default;
const { createPrivateNotes } = require('../Books/readingToolsModel');
const styles = require('./PrivatePlaybackNotes.less');
const stamp = (time) => `${Math.floor(time / 60000)}:${String(Math.floor(time / 1000) % 60).padStart(2, '0')}`;
const PrivatePlaybackNotes = ({ owner, resource, time, currentOwner, onSeek, onClose }) => {
    const [notes, setNotes] = React.useState([]), [draft, setDraft] = React.useState(''), [message, setMessage] = React.useState('');
    const ownerRef = React.useRef(currentOwner); ownerRef.current = currentOwner;
    const store = React.useMemo(() => createPrivateNotes({ owner, resource, currentOwner: () => ownerRef.current(), storage: { getItem: (key) => localStorage.getItem(key), setItem: (key, value) => localStorage.setItem(key, value) } }), [owner, resource]);
    React.useEffect(() => { setNotes([]); setDraft(''); try { setNotes(store.read()); } catch (error) { setMessage(error.message); } }, [store]);
    const act = (callback) => { try { if (currentOwner() !== owner) { setNotes([]); onClose(); return; } callback(); } catch (error) { setMessage(error.message); } };
    return <FocusLock returnFocus><section className={styles['playback-notes']} role={'dialog'} aria-modal={'true'} aria-label={'Private playback notes'}
        onMouseDown={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()} onKeyDown={(event) => { event.stopPropagation(); if (event.key === 'Escape') onClose(); }}>
        <header><h2>{featureCopy.privateNotes}</h2><button type={'button'} onClick={onClose}>{featureCopy.closeNotes}</button></header>
        <p>{featureCopy.pinAThoughtToThisEpisode}{' '}{stamp(time)}{featureCopy.notesStayInThisBrowserFor}</p>
        <form onSubmit={(event) => { event.preventDefault(); act(() => { setNotes(store.add(draft, 1, time)); setDraft(''); setMessage(`Note saved at ${stamp(time)}.`); }); }}>
            <label>{featureCopy.note}<textarea value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={500} required rows={3} /></label>
            <button type={'submit'} disabled={!Number.isFinite(time)}>{featureCopy.pinAt}{' '}{stamp(time)}</button>
        </form>
        <ul>{notes.map((note) => <li key={note.id}><button type={'button'} onClick={() => act(() => { onSeek(note.offset); onClose(); })}>{stamp(note.offset)} · {note.text}</button><button type={'button'} aria-label={`Delete note: ${note.text}`} onClick={() => act(() => setNotes(store.remove(note.id)))}>{featureCopy.delete}</button></li>)}</ul>
        {message && <p role={'status'}>{message}</p>}
    </section></FocusLock>;
};
PrivatePlaybackNotes.propTypes = { owner: PropTypes.string.isRequired, resource: PropTypes.string.isRequired, time: PropTypes.number, currentOwner: PropTypes.func.isRequired, onSeek: PropTypes.func.isRequired, onClose: PropTypes.func.isRequired };
module.exports = PrivatePlaybackNotes;
