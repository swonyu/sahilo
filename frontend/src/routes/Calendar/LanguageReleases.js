// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const featureCopy = require('../../translations/readingDiscovery.en.json').languageReleases;
const React = require('react');
const PropTypes = require('prop-types');
const { getActiveAccountId } = require('stremio/core/accountStorage');
const { normalizeRelease, readLanguageReleases, saveLanguageReleases, officialLanguageLookup, OFFICIAL_EXAMPLE } = require('./versionReleasePolicy');
const styles = require('./LanguageReleases.less');
const { readLibrary, keyFor } = require('../Discover/DiscoveryTools/libraryTools');
const empty = { title: '', language: '', region: 'Saudi Arabia', provider: '', date: '', version: 'dub', status: 'announced', source: '', confirmed: false };
const snapshot = () => {
    try { const owner = getActiveAccountId(); return { owner, entries: readLanguageReleases(window.localStorage, owner), titles: readLibrary(window.localStorage, owner).filter((item) => ['series', 'anime'].includes(item.type)) }; }
    catch (_) { return { owner: null, entries: [], titles: [] }; }
};
function LanguageReleases({ month }) {
    const [state, setState] = React.useState(snapshot);
    const [form, setForm] = React.useState(empty);
    const [message, setMessage] = React.useState('');
    const [filter, setFilter] = React.useState('all');
    const [lookupKey, setLookupKey] = React.useState('example');
    const confirmationRef = React.useRef(null);
    const chosenTitle = lookupKey === 'example' ? OFFICIAL_EXAMPLE : state.titles.find((item) => keyFor(item) === lookupKey);
    const lookup = officialLanguageLookup(chosenTitle);
    React.useEffect(() => {
        const refresh = () => { setState(snapshot()); setForm(empty); setMessage(''); setLookupKey('example'); };
        window.addEventListener('streamio:account-updated', refresh);
        window.addEventListener('storage', refresh);
        window.addEventListener('streamio:library-updated', refresh);
        return () => { window.removeEventListener('streamio:account-updated', refresh); window.removeEventListener('storage', refresh); window.removeEventListener('streamio:library-updated', refresh); };
    }, []);
    const change = (name) => (event) => setForm((current) => ({ ...current, [name]: name === 'confirmed' ? event.target.checked : event.target.value }));
    const save = (entries) => {
        saveLanguageReleases(window.localStorage, state.owner, entries);
        setState((current) => ({ ...current, entries }));
    };
    const submit = (event) => {
        event.preventDefault();
        try {
            const entry = normalizeRelease(form);
            const previous = state.entries.filter((value) => JSON.stringify([value.title, value.version, value.language, value.region, value.provider, value.date]) !==
                JSON.stringify([entry.title, entry.version, entry.language, entry.region, entry.provider, entry.date]));
            save([...previous, entry]); setForm(empty); setMessage('Your verification was saved on this browser.');
        } catch (error) { setMessage(error.message); }
    };
    const shown = state.entries.filter((entry) => entry.date.startsWith(month) && (filter === 'all' || entry.version === filter)).sort((a, b) => a.date.localeCompare(b.date));
    return <details className={styles['versions']}>
        <summary>{featureCopy.dubSubtitleReleaseTracker}{' '}<span>{shown.length}{' '}{featureCopy.personalConfirmationsThisMonth}</span></summary>
        <p>{featureCopy.broadcastDatesBelowDoNotConfirm}</p>
        <section className={styles['official']} aria-label={'Check official language tracks'}>
            <h3>{featureCopy.checkOfficialLanguageTracks}</h3>
            <label>{featureCopy.animeToCheck}<select value={lookupKey} onChange={(event) => setLookupKey(event.target.value)}>
                <option value={'example'}>{featureCopy.attackOnTitanOfficialExample}</option>
                {state.titles.slice(0, 200).map((item) => <option key={keyFor(item)} value={keyFor(item)}>{item.name}{' '}{featureCopy.yourLibrary}</option>)}
            </select></label>
            <p>{featureCopy.openTheProviderChooseMoreDetails}</p>
            <p><a href={'https://help.crunchyroll.com/article/What-languages-are-available-for-shows'} target={'_blank'} rel={'noopener noreferrer'}>{featureCopy.crunchyrollSLanguageListingGuide}</a></p>
            {lookup && <div><a href={lookup.href} target={'_blank'} rel={'noopener noreferrer'}>{lookup.direct ? `Check ${lookup.title} languages on Crunchyroll` : `Find ${lookup.title} on Crunchyroll`}</a>
                <button type={'button'} onClick={() => {
                    setForm({ ...empty, title: lookup.title, provider: lookup.provider, source: lookup.evidenceURL });
                    if (confirmationRef.current) confirmationRef.current.open = true;
                    setMessage('Title and provider prepared. Enter the exact episode, language and evidence; no availability or date has been assumed.');
                }}>{featureCopy.recordWhatIVerified}</button></div>}
            <small>{featureCopy.theProviderOpensOnlyWhenYou}</small>
        </section>
        <label>{featureCopy.show}<select value={filter} onChange={(event) => setFilter(event.target.value)}><option value={'all'}>{featureCopy.allVersions}</option><option value={'dub'}>{featureCopy.dubs}</option><option value={'sub'}>{featureCopy.subtitles}</option></select></label>
        <ul>{shown.map((entry) => <li key={`${entry.title}:${entry.version}:${entry.language}:${entry.region}:${entry.provider}:${entry.date}`}><strong>{entry.title}</strong><p>{entry.language} {entry.version === 'dub' ? 'dub' : 'subtitles'} · {entry.provider} · {entry.region}</p><p><time dateTime={entry.date}>{entry.date}</time> · {entry.status === 'available' ? 'Availability personally verified' : 'Announced date — availability unconfirmed'}</p><p>{featureCopy.checkedByYouOn}{' '}{new Date(entry.checkedAt).toLocaleString()}{featureCopy.thisRecordDoesNotAutoConfirm}</p><a href={entry.source} target={'_blank'} rel={'noopener noreferrer'}>{featureCopy.verificationSource}</a><button type={'button'} onClick={() => {
            try { save(state.entries.filter((value) => value !== entry)); setMessage('Confirmation removed.'); } catch (error) { setMessage(error.message); }
        }} aria-label={`Remove ${entry.title} ${entry.language} ${entry.version} confirmation`}>{featureCopy.remove}</button></li>)}</ul>
        {!shown.length && <p>{featureCopy.noVerifiedLanguageVersionRecordsFor}{' '}{month}{featureCopy.originalBroadcastEntriesAreKeptSeparate}</p>}
        <details ref={confirmationRef}><summary>{featureCopy.addAPersonallyVerifiedVersion}</summary><p>{featureCopy.savedForThisAccountOnThis}</p>
            {!state.owner && <p>{featureCopy.signInToSavePersonalConfirmations}</p>}
            <form onSubmit={submit}>
                <label>{featureCopy.titleEpisode}<input value={form.title} maxLength={200} required onChange={change('title')} /></label>
                <label>{featureCopy.language}<input value={form.language} maxLength={40} required placeholder={'Arabic, Japanese, English…'} onChange={change('language')} /></label>
                <label>{featureCopy.version}<select value={form.version} onChange={change('version')}><option value={'dub'}>{featureCopy.dubAudio}</option><option value={'sub'}>{featureCopy.subtitles}</option></select></label>
                <label>{featureCopy.region}<input value={form.region} maxLength={60} required onChange={change('region')} /></label>
                <label>{featureCopy.providerPublisher}<input value={form.provider} maxLength={100} required onChange={change('provider')} /></label>
                <label>{featureCopy.versionReleaseDate}<input type={'date'} value={form.date} required onChange={change('date')} /></label>
                <label>{featureCopy.whatDidYouVerify}<select value={form.status} onChange={change('status')}><option value={'announced'}>{featureCopy.officiallyAnnouncedDate}</option><option value={'available'}>{featureCopy.versionIsAlreadyAvailable}</option></select></label>
                <label>{featureCopy.publicEvidenceUrl}<input type={'url'} value={form.source} maxLength={2000} required placeholder={'https://publisher.example/release'} onChange={change('source')} /></label>
                <label className={styles['confirmation']}><input type={'checkbox'} required checked={form.confirmed} onChange={change('confirmed')} />{featureCopy.iCheckedThisExactLanguageVersion}</label>
                <button type={'submit'} disabled={!state.owner}>{featureCopy.saveConfirmation}</button>
            </form>
        </details><p role={'status'} aria-live={'polite'}>{message}</p>
    </details>;
}
LanguageReleases.propTypes = { month: PropTypes.string.isRequired };
module.exports = LanguageReleases;
