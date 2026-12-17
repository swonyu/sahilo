// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const featureCopy = require('../../translations/readingDiscovery.en.json').storyCompanion;
const React = require('react');
const PropTypes = require('prop-types');
const styles = require('./styles.less');
const { illustrationFor } = require('../../common/artworkFallback');
const adaptations = require('./adaptations.json');
const { REVIEWED, guides, sources, demonArcs } = require('./catalog');
const { matchGuide, searchGuides, volumeForChapter, chapterBridge, demonNumber, absoluteFromSeason,
    demonPlan, catalogueSearch, queueCatalogue, queueKey, readQueue, saveQueue, verifiedCreditTime } = require('./model');

const Sources = ({ ids }) => <div className={styles.sources}>{ids.map((id) => <a key={id} href={sources[id].url} target="_blank" rel="noopener noreferrer">
    <span>{sources[id].kind}</span>{sources[id].label}<span aria-hidden="true"> ↗</span>
</a>)}</div>;
Sources.propTypes = { ids: PropTypes.arrayOf(PropTypes.string).isRequired };

const GuideArtwork = ({ guide, compact = false }) => {
    const [failed, setFailed] = React.useState(false);
    return <span className={compact ? styles['art-thumbnail'] : styles['guide-art']} aria-hidden="true" title={failed ? 'Illustrated placeholder' : guide.artwork.label}
        style={{ backgroundImage: `linear-gradient(0deg, #15151bcc, transparent 70%), url("${illustrationFor(guide.title, guide.category === 'anime' ? 'anime' : guide.category === 'series' ? 'series' : 'movie')}")` }}>
        {!failed && <img src={guide.artwork.src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" width="160" height="240" onError={() => setFailed(true)} />}
        {failed && !compact && <small>{featureCopy.illustratedPlaceholder}</small>}
    </span>;
};
GuideArtwork.propTypes = { guide: PropTypes.object.isRequired, compact: PropTypes.bool };

const Section = ({ number, title, children }) => <section className={styles.section}>
    <div className={styles['section-heading']}><span aria-hidden="true">{number}</span><h3>{title}</h3></div>{children}
</section>;
Section.propTypes = { number: PropTypes.string, title: PropTypes.string.isRequired, children: PropTypes.node };

const MangaBridge = ({ context, add, canSave }) => {
    const id = React.useId();
    const initial = context?.episode !== undefined ? (Number(context.season ?? 1) === 1 && chapterBridge(Number(context.episode)) ? String(context.episode) : '') : '12';
    const [episode, setEpisode] = React.useState(initial);
    const [chapter, setChapter] = React.useState(initial ? String(chapterBridge(Number(initial)).resume) : '');
    const [edition, setEdition] = React.useState('viz-single');
    const bridge = chapterBridge(Number(episode));
    const volume = volumeForChapter(Number(chapter), edition);
    return <>
        <Section number="01" title="Pick up the manga">
            <p className={styles.muted}>{featureCopy.label2022TvSeasonOnlyChapterRanges}</p>
            <label className={styles.field} htmlFor={`${id}-episode`}>{featureCopy.lastFinishedEpisode}<select id={`${id}-episode`} value={episode} onChange={(event) => { setEpisode(event.target.value); setChapter(String(chapterBridge(Number(event.target.value)).resume)); }}>
                {!episode && <option value="" disabled>{featureCopy.contextOutsideThisGuideChooseAn}</option>}
                {Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{featureCopy.season1Episode}{' '}{i + 1}</option>)}
            </select>
            </label>
            {bridge ? <div className={styles['bridge-result']} aria-live="polite">
                <div><span className={styles.eyebrow}>{featureCopy.adaptedMaterial}</span><strong>{featureCopy.chapter}{' '}{bridge.start}{bridge.end !== bridge.start ? `–${bridge.end}` : ''}</strong></div>
                <span className={styles['bridge-arrow']} aria-hidden="true">→</span>
                <div><span className={styles.eyebrow}>{featureCopy.safeOverlap}</span><strong>{featureCopy.readFrom}{' '}{bridge.resume}</strong></div>
                <p>{featureCopy.rereadingTheBoundaryChapterPreservesPartial}{' '}{episode === '12' ? 'Chapter 38 has closing pages beyond the TV finale; starting at 39 skips them.' : 'This recommendation deliberately overlaps the episode ending.'}</p>
            </div> : <p role="status">{featureCopy.thisEpisodeIsNotMappedSelect}</p>}
            {bridge?.omitted.length > 0 && <div className={styles.note}><strong>{featureCopy.materialSkippedChapter2}</strong><p>{featureCopy.theCommunityComparisonIdentifiesOmittedMaterial}</p>
                <button type="button" disabled={!canSave} onClick={() => add(['chainsaw:chapter:2'])}>{featureCopy.addMissingChapterToPlan}</button>
            </div>}
            {bridge && <button type="button" className={styles.primary} disabled={!canSave} onClick={() => add([`chainsaw:chapter:${bridge.resume}`])}>{featureCopy.addReadingStartingPoint}</button>}
            <Sources ids={['csm']} />
        </Section>
        <Section number="02" title="Chapter → print volume">
            <div className={styles['field-row']}>
                <label className={styles.field} htmlFor={`${id}-chapter`}>{featureCopy.chapterNumber}<input id={`${id}-chapter`} type="number" min="1" max="97" step="1" value={chapter} onChange={(event) => setChapter(event.target.value)} /></label>
                <label className={styles.field} htmlFor={`${id}-edition`}>{featureCopy.printEdition}<select id={`${id}-edition`} value={edition} onChange={(event) => setEdition(event.target.value)}>
                    <option value="viz-single">{featureCopy.englishVizSingleVolumes}</option><option value="other">{featureCopy.anotherEditionOmnibus}</option>
                </select></label>
            </div>
            <div className={styles['volume-result']} aria-live="polite">{volume ? <>
                <span className={styles['volume-number']}>{String(volume.volume).padStart(2, '0')}</span><div><span className={styles.eyebrow}>{featureCopy.vizEnglishPaperback}</span><h4>{featureCopy.volume}{' '}{volume.volume}</h4><p>{featureCopy.containsChapters}{' '}{volume.start}–{volume.end}{featureCopy.coverageVolumes111Chapters1}</p></div>
            </> : <p>{edition === 'other' ? 'This edition is not mapped. Check its publisher’s contents page; omnibus volume numbers may differ.' : 'Enter a whole chapter number from 1 to 97. Later volumes are not mapped here.'}</p>}</div>
            <Sources ids={['viz']} />
            <p className={styles.footnote}>{featureCopy.publisherLinksOpenExternallyAvailabilityPrices}</p>
        </Section>
    </>;
};
MangaBridge.propTypes = { context: PropTypes.object, add: PropTypes.func.isRequired, canSave: PropTypes.bool.isRequired };

const AnimeNumbering = ({ context, add, canSave }) => {
    const id = React.useId();
    const [scheme, setScheme] = React.useState('combined');
    const [mode, setMode] = React.useState(context?.season !== undefined && context?.episode !== undefined ? 'season' : 'absolute');
    const [absolute, setAbsolute] = React.useState('27');
    const [season, setSeason] = React.useState(String(context?.season ?? 2));
    const [episode, setEpisode] = React.useState(String(context?.episode ?? 1));
    const [arcId, setArcId] = React.useState('mugen');
    const [mangaOnly, setMangaOnly] = React.useState(true);
    const selected = mode === 'absolute' ? Number(absolute) : mode === 'season' ? absoluteFromSeason(Number(season), Number(episode), scheme) : null;
    const result = demonNumber(selected, scheme);
    const arc = demonArcs.find((item) => item.id === arcId);
    const planned = demonPlan(arc.start, arc.start + arc.count - 1, mangaOnly);
    return <>
        <Section number="01" title="Find the same episode">
            <p className={styles.muted}>{featureCopy.tvEpisodes163ThroughHashira}</p>
            <label className={styles.field} htmlFor={`${id}-scheme`}>{featureCopy.seasonGrouping}<select id={`${id}-scheme`} value={scheme} onChange={(event) => setScheme(event.target.value)}>
                <option value="combined">{featureCopy.combinedSeasonsMugenTrainEntertainmentDistrict}</option><option value="arcs">{featureCopy.separateArcsEachNamedArcIs}</option>
            </select></label>
            <div className={styles['field-row']}>
                <label className={styles.field} htmlFor={`${id}-mode`}>{featureCopy.numberingInput}<select id={`${id}-mode`} value={mode} onChange={(event) => setMode(event.target.value)}>
                    <option value="absolute">{featureCopy.absoluteEpisode}</option><option value="season">{featureCopy.seasonEpisode}</option><option value="special">{featureCopy.filmSpecial}</option>
                </select></label>
                {mode === 'absolute' && <label className={styles.field} htmlFor={`${id}-absolute`}>{featureCopy.tvEpisode}<input id={`${id}-absolute`} type="number" min="1" max="63" step="1" value={absolute} onChange={(event) => setAbsolute(event.target.value)} /></label>}
                {mode === 'season' && <><label className={styles.field} htmlFor={`${id}-season`}>{featureCopy.season}<input id={`${id}-season`} type="number" min="1" max="5" step="1" value={season} onChange={(event) => setSeason(event.target.value)} /></label>
                    <label className={styles.field} htmlFor={`${id}-season-episode`}>{featureCopy.episode}<input id={`${id}-season-episode`} type="number" min="1" max="26" step="1" value={episode} onChange={(event) => setEpisode(event.target.value)} /></label></>}
            </div>
            <div className={styles['number-result']} aria-live="polite">{mode === 'special' ? <><strong>{featureCopy.filmsAndSpecialsHaveNoTv}</strong><p>{featureCopy.mugenTrainFilmAndMugenTrain}</p></> : result ? <>
                <span className={styles.badge}>{result.flag}</span><h4>{featureCopy.absolute}{' '}{result.absolute} <span aria-hidden="true">↔</span>{' '}{featureCopy.s}{result.season}{' '}{featureCopy.e}{result.episode}</h4><p>{result.arc.title}{' '}{featureCopy.arcEpisode}{' '}{result.arcEpisode}</p>
                {result.absolute === 27 && <p>{featureCopy.thisTvOriginalRengokuEpisodeIs}</p>}
            </> : <p>{featureCopy.noReviewedMatchForTheseNumbers}</p>}</div>
        </Section>
        <Section number="02" title="Build a manga-story queue">
            <p className={styles.muted}>{featureCopy.keepMangaBasedEpisodesIncludingEpisodes}</p>
            <label className={styles.field} htmlFor={`${id}-arc`}>{featureCopy.arcToQueue}<select id={`${id}-arc`} value={arcId} onChange={(event) => setArcId(event.target.value)}>{demonArcs.map((item) => <option key={item.id} value={item.id}>{item.title} · {item.count}{' '}{featureCopy.episodes}</option>)}</select></label>
            <label className={styles.check}><input type="checkbox" checked={mangaOnly} onChange={(event) => setMangaOnly(event.target.checked)} /><span>{featureCopy.mangaStoryMode}{' '}<small>{featureCopy.omitTheVerifiedTvOriginalEpisode}</small></span></label>
            <div className={styles['episode-strip']} aria-label="Episodes included in this arc">{Array.from({ length: arc.count }, (_, i) => {
                const n = arc.start + i;
                const skipped = mangaOnly && n === 27;
                return <span key={n} className={skipped ? styles.excluded : ''} title={`Absolute ${n}${skipped ? ' · optional TV-original, excluded' : ' · included'}`}>{n}{skipped && <small>{featureCopy.skip}</small>}</span>;
            })}</div>
            <p>{planned.length}{' '}{featureCopy.episodesIncluded}{mangaOnly && arc.id === 'mugen' ? ' · 1 TV-original episode omitted' : ''}.</p>
            <button type="button" className={styles.primary} disabled={!canSave} onClick={() => add(planned)}>{featureCopy.add}{' '}{planned.length}{' '}{featureCopy.episodesToPlan}</button>
            <Sources ids={[arc.source]} />
        </Section>
    </>;
};
AnimeNumbering.propTypes = { context: PropTypes.object, add: PropTypes.func.isRequired, canSave: PropTypes.bool.isRequired };

const FranchiseRoutes = ({ guide, add, canSave }) => {
    const [routeId, setRouteId] = React.useState(guide.routes[0].id);
    const route = guide.routes.find((item) => item.id === routeId);
    return <Section number="01" title="Franchise routes">
        {guide.routes.length > 1 && <div className={styles.segmented} aria-label="Viewing order">{guide.routes.map((item) => <button type="button" key={item.id} aria-pressed={item.id === routeId} onClick={() => setRouteId(item.id)}>{item.title}</button>)}</div>}
        <p className={styles.muted}>{route.note}</p>
        <ol className={styles.timeline}>{route.steps.map((step, index) => <li key={step.id}>
            <span className={styles['step-number']} aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
            <div><strong>{step.title}</strong><span>{step.episode ? `Episode ${step.episode} · ` : ''}{step.year}</span></div>
            <a href={catalogueSearch(step.title)} aria-label={`Find ${step.title} in the catalogue`}>{featureCopy.find}{' '}<span aria-hidden="true">↗</span></a>
        </li>)}</ol>
        <button type="button" className={styles.primary} disabled={!canSave} onClick={() => add(route.steps.map((step) => `${guide.id}:route:${step.id}`))}>{featureCopy.addThisRouteToPlan}</button>
        <p className={styles.footnote}>{featureCopy.newItemsAppendInThisOrder}</p>
    </Section>;
};
FranchiseRoutes.propTypes = { guide: PropTypes.object.isRequired, add: PropTypes.func.isRequired, canSave: PropTypes.bool.isRequired };

const CreditGuide = ({ record }) => {
    const id = React.useId();
    const [cut, setCut] = React.useState('unknown');
    const exact = cut === record.cut;
    const time = verifiedCreditTime(record, cut);
    return <Section number="01" title="After the credits">
        <label className={styles.field} htmlFor={`${id}-cut`}>{featureCopy.yourRelease}<select id={`${id}-cut`} value={cut} onChange={(event) => setCut(event.target.value)}><option value="unknown">{featureCopy.unknownOtherRelease}</option><option value={record.cut}>{record.label}</option></select></label>
        <div className={styles.note} aria-live="polite"><strong>{exact ? record.presence : 'Release not matched'}</strong><p>{exact ? record.note : 'Choose the reviewed theatrical release to see its credit-scene information. Other edits are unverified.'}</p>
            <p>{time === null ? 'Exact timestamp: not verified. No skip-to-time link is offered.' : `Verified release timestamp: ${Math.floor(time / 60)}:${String(time % 60).padStart(2, '0')}`}</p>
        </div>
        {exact && <details className={styles.disclosure}><summary>{featureCopy.revealWhatHappensSpoilers}</summary><p>{record.spoiler}</p></details>}
        <Sources ids={[record.source]} />
    </Section>;
};
CreditGuide.propTypes = { record: PropTypes.object.isRequired };

const Guide = ({ guide, context, add, canSave }) => <article className={styles.guide}>
    <header className={`${styles['guide-header']} ${styles[guide.accent]}`}><GuideArtwork guide={guide} /><div><span className={styles.eyebrow}>{guide.subtitle}</span><h2>{guide.title}</h2><p>{guide.summary}</p></div></header>
    {guide.id === 'chainsaw' && <MangaBridge context={context} add={add} canSave={canSave} />}
    {guide.id === 'demon' && <AnimeNumbering context={context} add={add} canSave={canSave} />}
    {guide.routes && <FranchiseRoutes guide={guide} add={add} canSave={canSave} />}
    {guide.cuts && <Section number="01" title="Film cut comparison"><div className={styles['cut-grid']}>{guide.cuts.map((cut) => <div className={styles['cut-card']} key={cut.id}><span className={styles.eyebrow}>{cut.treatment}</span><h4>{cut.name}</h4><p>{cut.voice}</p><p>{cut.note}</p><details className={styles.disclosure}><summary>{featureCopy.endingTreatmentMildSpoiler}</summary><p>{cut.extra}</p></details></div>)}</div><p className={styles.footnote}>{featureCopy.confirmTheCutInYourSource}</p></Section>}
    {guide.pair && <Section number="01" title="A double-feature night"><div className={styles.pair}>{guide.pair.films.map((film, i) => <React.Fragment key={film.id}>{i > 0 && <span className={styles.plus} aria-hidden="true">+</span>}<div><span className={styles.eyebrow}>{i === 0 ? 'First feature' : 'Second feature'}</span><h4>{film.title}</h4><p>{film.year}</p><a href={catalogueSearch(film.title)}>{featureCopy.findInCatalogue}</a></div></React.Fragment>)}</div><p>{guide.pair.reason}</p><p className={styles.muted}>{guide.pair.note}</p><button type="button" className={styles.primary} disabled={!canSave} onClick={() => add(guide.pair.films.map((film) => `${guide.id}:pair:${film.id}`))}>{featureCopy.addBothFilmsToPlan}</button></Section>}
    {guide.ending && <Section number="02" title="Does the show have an ending?"><div className={styles['ending-status']}><span aria-hidden="true">◉</span><strong>{guide.ending.label}</strong></div><p>{guide.ending.note}</p></Section>}
    {guide.stopping && <Section number="03" title="A sensible place to pause">{guide.stopping.map((stop) => <div className={styles['stop-card']} key={stop.title}><h4>{stop.title}</h4><p>{stop.note}</p></div>)}</Section>}
    {guide.credits && <CreditGuide record={guide.credits} />}
    <details className={styles.provenance}><summary>{featureCopy.sourcesCoverageReviewed}{' '}{REVIEWED}</summary><p>{featureCopy.factsAreAttributedBelowRouteRecommendations}</p><Sources ids={guide.sources} /><p><a href={guide.artwork.source} target="_blank" rel="noopener noreferrer">{guide.artwork.label}{' '}{featureCopy.cinemetaMetahub}</a>{featureCopy.missingImagesUseOriginalDecorativeIllustrations}</p></details>
</article>;
Guide.propTypes = { guide: PropTypes.object.isRequired, context: PropTypes.object, add: PropTypes.func.isRequired, canSave: PropTypes.bool.isRequired };

const CompanionWorkspace = ({ identity, context }) => {
    const id = React.useId();
    const matched = matchGuide(context);
    const original = Object.values(adaptations).find((book) => book.screen.some((edition) => edition.id === context?.id && edition.type === context?.type));
    const [query, setQuery] = React.useState(matched ? '' : context?.title || '');
    const [category, setCategory] = React.useState('all');
    const [selected, setSelected] = React.useState(matched?.id || (context?.title || context?.id ? null : 'chainsaw'));
    const [queue, setQueue] = React.useState([]);
    const [message, setMessage] = React.useState('');
    const [storageError, setStorageError] = React.useState(false);
    const canSave = !!queueKey(identity);
    const visible = searchGuides(query, category);
    const guide = guides.find((item) => item.id === selected);
    React.useEffect(() => {
        const reload = () => {
            try { setQueue(readQueue(window.localStorage, identity)); setStorageError(false); }
            catch { setQueue([]); setStorageError(true); }
        };
        reload();
        const onStorage = (event) => { if (!event.key || event.key === queueKey(identity)) reload(); };
        window.addEventListener('storage', onStorage);
        window.addEventListener('streamio:story-plan-updated', reload);
        return () => { window.removeEventListener('storage', onStorage); window.removeEventListener('streamio:story-plan-updated', reload); };
    }, [identity]);
    const mutate = (action) => {
        try {
            const next = saveQueue(window.localStorage, identity, action);
            setQueue(next); setStorageError(false);
            window.dispatchEvent(new Event('streamio:story-plan-updated'));
            setMessage(action.type === 'add' ? 'Plan saved on this device. Existing items kept in place.' : 'Plan updated on this device.');
        } catch (error) { setMessage(error.message?.includes('100 items') ? error.message : 'Plan could not be saved. Check browser storage and try again.'); }
    };
    const add = (ids) => mutate({ type: 'add', ids });
    return <div className={styles.companion}>
        <header className={styles.hero}><div><span className={styles.eyebrow}>{featureCopy.theNextChapter}</span><h1>{featureCopy.storyCompanion}<span aria-hidden="true">.</span></h1><p>{featureCopy.findYourWayThroughASaga}</p></div><div className={styles['hero-seal']} aria-hidden="true"><span>{featureCopy.watch}</span><span>{featureCopy.read}</span><span>{featureCopy.continue}</span></div></header>
        {original && <section className={styles.section}><h2>{featureCopy.readTheOriginalNovel}</h2><div className={styles.sources}>
            <a href={`#/books?q=${encodeURIComponent(original.title)}`}>{original.title}</a>
            <a href={original.screen.find((edition) => edition.id === context.id).credit} target="_blank" rel="noopener noreferrer">{featureCopy.adaptationCredit}</a>
        </div></section>}
        <div className={styles['coverage-line']}><span>{guides.length}{' '}{featureCopy.curatedGuides}</span><span>{featureCopy.sourcesYouCanInspect}</span><a href={`#${id}-plan`} onClick={(event) => { event.preventDefault(); document.getElementById(`${id}-plan`)?.scrollIntoView({ block: 'start' }); document.getElementById(`${id}-plan`)?.focus(); }}>{featureCopy.yourPlan}{' '}{queue.length}</a></div>
        {!matched && (context?.title || context?.id) && <p className={styles['context-note']}>{featureCopy.noCuratedMatchFor}{' '}<strong>{context.title || context.id}</strong>{featureCopy.searchByTitleBelowAMissing}</p>}
        <div className={styles.layout}>
            <aside className={styles.browser} aria-label="Browse companion guides">
                <label className={styles.field} htmlFor={`${id}-search`}>{featureCopy.findATitle}<input id={`${id}-search`} type="search" value={query} placeholder="Title or franchise…" onChange={(event) => setQuery(event.target.value)} /></label>
                <label className={styles.field} htmlFor={`${id}-category`}>{featureCopy.browseByFormat}<select id={`${id}-category`} value={category} onChange={(event) => setCategory(event.target.value)}><option value="all">{featureCopy.allGuides}</option><option value="anime">{featureCopy.animeManga}</option><option value="film">{featureCopy.filmNights}</option><option value="series">{featureCopy.seriesEndings}</option><option value="saga">{featureCopy.franchiseRoutes}</option></select></label>
                <p className={styles['result-count']} role="status">{visible.length} {visible.length === 1 ? 'guide' : 'guides'}{' '}{featureCopy.found}</p>
                <div className={styles['guide-list']}>{visible.map((item) => <button type="button" key={item.id} aria-pressed={selected === item.id} className={styles['guide-button']} onClick={() => setSelected(item.id)}><GuideArtwork guide={item} compact /><span><strong>{item.title}</strong><small>{item.tags.join(' · ')}</small></span><span aria-hidden="true">↗</span></button>)}</div>
                {!visible.length && <div className={styles.empty}><strong>{featureCopy.noReviewedGuideYet}</strong><p>{featureCopy.tryAnotherTitleOrBrowseThe}</p><button type="button" onClick={() => { setQuery(''); setCategory('all'); }}>{featureCopy.showAllGuides}</button></div>}
                <p className={styles.footnote}>{featureCopy.manualTitleSearchIsAlwaysAvailable}</p>
            </aside>
            <div className={styles.content}>{guide ? <Guide key={guide.id} guide={guide} context={matched?.id === guide.id ? context : undefined} add={add} canSave={canSave} /> : <div className={styles['choose-guide']}><span aria-hidden="true">↖</span><h2>{featureCopy.chooseAGuide}</h2><p>{featureCopy.browseTheReviewedTitlesToFind}</p></div>}</div>
        </div>
        <section className={styles.plan} id={`${id}-plan`} tabIndex={-1} aria-labelledby={`${id}-plan-heading`}>
            <div className={styles['plan-heading']}><div><span className={styles.eyebrow}>{featureCopy.oneStoryAtATime}</span><h2 id={`${id}-plan-heading`}>{featureCopy.yourNextUpPlan}{' '}<span>{queue.length}</span></h2></div><p>{canSave ? 'Saved for this account on this device. Open a title to choose a source; playback does not start automatically.' : 'Sign in to save a private plan on this device.'}</p></div>
            <p role="status" className={styles['save-status']}>{storageError ? 'Browser storage is unavailable. Saved items could not be loaded.' : message}</p>
            {!queue.length && <div className={styles['plan-empty']}><span aria-hidden="true">＋</span><p>{featureCopy.addARouteReadingStartingPoint}<small>{featureCopy.yourLibraryAndWatchHistoryStay}</small></p></div>}
            {queue.length > 0 && <ol className={styles['queue-list']}>{queue.map((item, index) => {
                const entry = queueCatalogue[item.id];
                return <li key={item.id} className={item.done ? styles.done : ''}><label className={styles['queue-check']}><input type="checkbox" checked={item.done} onChange={() => mutate({ type: 'done', id: item.id })} /><span className={styles.sr}>{featureCopy.mark}{' '}{entry.title} {item.done ? 'unfinished' : 'finished'}</span></label><div className={styles['queue-title']}><span>{entry.kind}</span><strong>{entry.title}</strong></div><div className={styles['queue-actions']}><a href={entry.href} {...(entry.href.startsWith('https:') ? { target: '_blank', rel: 'noopener noreferrer' } : {})} aria-label={`Open ${entry.title}`}>{featureCopy.open}</a><button type="button" disabled={index === 0} aria-label={`Move ${entry.title} up`} onClick={() => mutate({ type: 'move', id: item.id, direction: -1 })}>↑</button><button type="button" disabled={index === queue.length - 1} aria-label={`Move ${entry.title} down`} onClick={() => mutate({ type: 'move', id: item.id, direction: 1 })}>↓</button><button type="button" aria-label={`Remove ${entry.title}`} onClick={() => mutate({ type: 'remove', id: item.id })}>×</button></div></li>;
            })}</ol>}
        </section>
    </div>;
};
CompanionWorkspace.propTypes = { identity: PropTypes.string, context: PropTypes.object };

// Remount immediately at account/context boundaries: a previous account's plan never flashes.
const StoryCompanion = ({ identity, context }) => {
    const content = <CompanionWorkspace key={JSON.stringify([identity || null, context?.id, context?.title, context?.type, context?.season, context?.episode])} identity={identity} context={context} />;
    return context ? <details className={styles.embed}><summary><span>{featureCopy.storyCompanion}</span><small>{matchGuide(context)?.subtitle || 'Find a route, chapter bridge or film guide'}</small><span aria-hidden="true">＋</span></summary>{content}</details> : content;
};
StoryCompanion.propTypes = { identity: PropTypes.string, context: PropTypes.shape({ title: PropTypes.string, id: PropTypes.string, type: PropTypes.string, season: PropTypes.oneOfType([PropTypes.string, PropTypes.number]), episode: PropTypes.oneOfType([PropTypes.string, PropTypes.number]) }) };
module.exports = StoryCompanion;
