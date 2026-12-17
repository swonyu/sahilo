// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const featureCopy = require('../../../translations/readingDiscovery.en.json').discoveryTools;
const React = require('react');
const { useProfile } = require('stremio/common');
const { default: useSettingsUpdater } = require('stremio/common/useSettingsUpdater');
const { getActiveAccountId } = require('stremio/core/accountStorage');
const { timeBudgetChoices, actorMatches } = require('./libraryTools');
const usePersonalLibrary = require('./usePersonalLibrary');
const styles = require('./DiscoveryTools.less');

const post = async (path, body, account) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
        const response = await fetch(path, { method: 'POST', credentials: 'same-origin', signal: controller.signal,
            headers: { 'Content-Type': 'application/json', 'X-Streamio-Account': account || '' }, body: JSON.stringify(body) });
        const data = await response.json().catch(() => { throw Error('This request could not be completed. Sign in again or retry shortly.'); });
        if (!response.ok) throw Error(data.message || 'Please try again.');
        if (getActiveAccountId() !== account) throw Error('Your account changed. Reload to continue.');
        return data;
    } finally { clearTimeout(timer); }
};
function DiscoveryTools() {
    const profile = useProfile();
    const updateSettings = useSettingsUpdater(profile);
    const library = usePersonalLibrary();
    const [budget, setBudget] = React.useState('35');
    const [actor, setActor] = React.useState('');
    const [selection, setSelection] = React.useState([]);
    const [hostYes, setHostYes] = React.useState([]);
    const [invite, setInvite] = React.useState(null);
    const [receipt, setReceipt] = React.useState('');
    const [result, setResult] = React.useState(null);
    const [message, setMessage] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [movieQuery, setMovieQuery] = React.useState('');
    const [scope, setScope] = React.useState(library.owner);
    const sameOwner = scope === library.owner;
    React.useEffect(() => {
        setSelection([]); setHostYes([]); setInvite(null); setReceipt(''); setResult(null); setMessage(''); setBusy(false); setActor(''); setMovieQuery(''); setScope(library.owner);
    }, [library.owner]);
    const options = timeBudgetChoices(library.items, library.metadata, Number(budget));
    const matches = actorMatches(library.items, library.metadata, sameOwner ? actor : '');
    const movies = library.items.filter((item) => item.type === 'movie' && /^tt\d{1,12}$/.test(item._id) && !item.removed);
    const selected = sameOwner ? movies.filter((item) => selection.includes(item._id)) : [];
    const toggleSelection = (id) => {
        setSelection((current) => current.includes(id) ? current.filter((value) => value !== id) : current.length < 5 ? [...current, id] : current);
        setHostYes((current) => current.filter((value) => value !== id)); setInvite(null); setResult(null);
    };
    const create = async () => {
        setBusy(true); setMessage('');
        const owner = library.owner;
        try {
            const value = await post('/account/shortlists', { movies: selected.map((item) => ({ id: item._id, name: item.name })), yes: hostYes }, owner);
            if (getActiveAccountId() === owner) { setInvite({ ...value, owner }); setResult(null); setMessage('Invitation ready. It expires in 24 hours.'); }
        } catch (error) { if (getActiveAccountId() === owner) setMessage(error.name === 'AbortError' ? 'Invitation request timed out. Please retry.' : error.message); }
        finally { if (getActiveAccountId() === owner) setBusy(false); }
    };
    const importResponse = async () => {
        const owner = library.owner;
        setBusy(true); setMessage('');
        try {
            if (receipt.length > 16000) throw Error('This response is too large.');
            const payload = JSON.parse(receipt);
            const value = await post('/account/shortlists/result', payload, owner);
            if (getActiveAccountId() === owner) { setResult({ ...value, owner }); setMessage('Shared picks revealed.'); }
        } catch (error) { if (getActiveAccountId() === owner) setMessage(error instanceof SyntaxError ? 'Paste the complete response code from your friend.' : error.message); }
        finally { if (getActiveAccountId() === owner) setBusy(false); }
    };
    const download = () => {
        const blob = new Blob([invite.html], { type: 'text/html;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'five-movies-invitation.html'; anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    const activeInvite = invite?.owner === library.owner ? invite : null;
    return <details className={styles['tools']}>
        <summary>{featureCopy.chooseTonight}{' '}<span>{featureCopy.timeFriendsFamiliarFaces}</span></summary>
        <div className={styles['content']}>
            <label className={styles['spoilers']}><input type={'checkbox'} checked={profile.settings.hideSpoilers}
                onChange={() => updateSettings((current) => ({ hideSpoilers: !current.hideSpoilers }))} />{featureCopy.hideUnseenEpisodeTitlesArtworkAnd}</label>
            <p>{featureCopy.usesYourLibraryAndSavedProgress}</p>
            {library.items.length === 0 && <p role={'status'}>{featureCopy.saveAMovieOrSeriesOr}</p>}
            <div className={styles['metadata']}>
                <span>{Object.keys(library.metadata).length}{' '}{featureCopy.libraryTitlesHaveRuntimeCastMetadata}</span>
                {library.missing > 0 && <button type={'button'} onClick={library.loadMore} disabled={library.busy}>{library.busy ? 'Loading…' : `Load details for ${Math.min(30, library.missing)} titles`}</button>}
                <small>{featureCopy.onRequestPublicImdbIdsAre}</small>
                {library.failures > 0 && <p role={'status'}>{library.failures}{' '}{featureCopy.metadataRequestsFailedRetryWithLoad}</p>}
            </div>
            <section aria-label={'Find something that fits your time'}>
                <h2>{featureCopy.iHave}</h2>
                <label className={styles['budget']}><input type={'number'} min={1} max={1440} value={budget} onChange={(event) => setBudget(event.target.value)} />{featureCopy.minutes}</label>
                <div className={styles['presets']}>{[20, 35, 60, 120].map((value) => <button key={value} type={'button'} aria-pressed={Number(budget) === value} onClick={() => setBudget(String(value))}>{value}{' '}{featureCopy.min}</button>)}</div>
                <p>{featureCopy.savedRemainingTimeTakesPrioritySeries}</p>
                <ul className={styles['results']}>{options.slice(0, 12).map((item) => <li key={item.key}><div><strong>{item.name}</strong>{item.episode && <span> · {item.episode}</span>}<small>{item.basis}: {item.minutes}{' '}{featureCopy.min}</small></div><a href={item.href}>{item.resumed ? 'Resume' : 'Find play source'}</a></li>)}</ul>
                {!options.length && <p role={'status'}>{featureCopy.noKnownRuntimeFitsYetLoad}</p>}
            </section>
            <details className={styles['section']}><summary>{featureCopy.pickWithAFriend}{' '}<span>{featureCopy.aPrivateFiveMovieShortlist}</span></summary>
                <p>{featureCopy.selectExactlyFiveSavedMoviesThen}</p>
                {!library.owner && <p>{featureCopy.signInToYourWebsiteAccount}</p>}
                <label>{featureCopy.findASavedMovie}<input type={'search'} value={sameOwner ? movieQuery : ''} maxLength={200} onChange={(event) => setMovieQuery(event.target.value)} /></label>
                <div className={styles['movie-picker']}>{movies.filter((item) => item.name?.toLowerCase().includes(movieQuery.toLowerCase())).slice(0, 60).map((item) => <label key={item._id}><input type={'checkbox'} checked={sameOwner && selection.includes(item._id)} disabled={busy || (!selection.includes(item._id) && selection.length === 5)} onChange={() => toggleSelection(item._id)} />{item.name}</label>)}</div>
                <p>{selected.length}{' '}{featureCopy.of5SelectedMarkYourYes}</p>
                <div className={styles['posters']}>{selected.map((item) => <label key={item._id}><img src={`https://images.metahub.space/poster/medium/${item._id}/img`} alt={''} referrerPolicy={'no-referrer'} loading={'lazy'} /><span>{item.name}</span><span><input type={'checkbox'} checked={hostYes.includes(item._id)} disabled={busy} onChange={() => { setHostYes((current) => current.includes(item._id) ? current.filter((id) => id !== item._id) : [...current, item._id]); setInvite(null); setResult(null); }} />{featureCopy.iWouldWatchThis}</span></label>)}</div>
                <button type={'button'} onClick={create} disabled={busy || selected.length !== 5 || !library.owner}>{featureCopy.create24HourInvitation}</button>
                {activeInvite && <div className={styles['invite']}><p>{featureCopy.expires}{' '}{new Date(activeInvite.expiresAt).toLocaleString()}{featureCopy.anyoneWithTheInvitationCanVote}</p>
                    <label>{featureCopy.scopedGuestLink}<input readOnly value={`${window.location.origin}${activeInvite.href}`} onFocus={(event) => event.target.select()} /></label>
                    <p>{featureCopy.onALocalOnlyInstallationThis}</p>
                    <button type={'button'} onClick={download}>{featureCopy.downloadPortableInvitation}</button></div>}
                <label>{featureCopy.pasteYourFriendSResponse}<textarea value={sameOwner ? receipt : ''} maxLength={16000} onChange={(event) => setReceipt(event.target.value)} rows={3} /></label>
                <button type={'button'} onClick={importResponse} disabled={busy || !receipt || !library.owner}>{featureCopy.revealSharedPicks}</button>
                {result?.owner === library.owner && result && <div className={styles['matches']}><h3>{result.overlap.length ? 'You both picked' : 'No overlap this round'}</h3>{result.overlap.map((movie) => <a key={movie.id} href={`#/detail/movie/${movie.id}`}>{movie.name}{' '}{featureCopy.findPlaySource}</a>)}</div>}
                <p role={'status'} aria-live={'polite'}>{sameOwner ? message : ''}</p>
            </details>
            <details className={styles['section']}><summary>{featureCopy.whereHaveISeenThisActor}</summary>
                <label>{featureCopy.actorSName}<input type={'search'} value={sameOwner ? actor : ''} maxLength={200} onChange={(event) => setActor(event.target.value)} placeholder={'Search the cast of your library'} /></label>
                <p>{featureCopy.matchesComeOnlyFromLoadedCast}</p>
                <ul className={styles['results']}>{matches.map((item) => <li key={item.key}><div><strong>{item.name}</strong><small>{item.actors.join(', ')} · {item.watched ? 'In your viewing history' : 'Saved in your library'}</small></div><a href={item.href}>{featureCopy.openTitle}</a></li>)}</ul>
                {actor.trim().length >= 2 && !matches.length && <p role={'status'}>{featureCopy.noMatchInTheCastMetadata}</p>}
            </details>
        </div>
    </details>;
}
module.exports = DiscoveryTools;
