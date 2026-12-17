// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const { updateRecent } = require('./booksRecent');
const React = require('react');
const PropTypes = require('prop-types');
const FocusLock = require('react-focus-lock').default;
const copy = require('./booksClassicsCopy');
const { validClassicPage, validClassicAudio, createClassicProgress } = require('./booksClassics');
const { DEFAULT_READER_PREFERENCES, READER_PREFERENCE_OPTIONS, normalizeReaderPreferences, createReaderPreferences } = require('./booksReaderPreferences');
const { readBrowseJson } = require('./booksBrowse');
const { startBooksSearchRequest } = require('./booksSearch');
const { peekWorkspaceAccess } = require('../../common/workspaceAccessRequest');
const styles = require('./Books.less');
const ReadingTools = require('./ReadingCompanion');
const { passageParts } = require('./readingToolsModel');

const FONT_FAMILIES = { serif: 'Georgia, serif', sans: '-apple-system, "Segoe UI", Roboto, Arial, sans-serif' };
const WIDTHS = { comfortable: '52rem', wide: '68rem' };
const noop = () => { /* Browser exit can already be complete. */ };
const exitOwnFullscreen = () => {
    try { const result = document.exitFullscreen && document.exitFullscreen(); if (result && result.catch) result.catch(noop); } catch { /* Nothing left to exit. */ }
};

// Makes everything outside the reader frame inert and hidden from assistive technology while it is expanded.
const isolateFrame = (frame) => {
    const changed = [];
    let node = frame;
    while (node && node !== document.body && node.parentElement) {
        const parent = node.parentElement;
        Array.from(parent.children).forEach((sibling) => {
            if (sibling === node || sibling.hasAttribute('data-focus-guard') || sibling.hasAttribute('data-focus-lock-disabled')) return;
            changed.push({ sibling, inert: sibling.hasAttribute('inert'), hidden: sibling.getAttribute('aria-hidden'), opacity: sibling.style.getPropertyValue('opacity'), priority: sibling.style.getPropertyPriority('opacity') });
            sibling.setAttribute('inert', ''); sibling.setAttribute('aria-hidden', 'true');
            // The app header has its own stacking context. Preserve layout but hide
            // every outside surface, including children with a higher z-index.
            sibling.style.setProperty('opacity', '0', 'important');
        });
        node = parent;
    }
    return () => changed.forEach(({ sibling, inert, hidden, opacity, priority }) => {
        if (!inert) sibling.removeAttribute('inert');
        if (hidden === null) sibling.removeAttribute('aria-hidden'); else sibling.setAttribute('aria-hidden', hidden);
        if (opacity) sibling.style.setProperty('opacity', opacity, priority); else sibling.style.removeProperty('opacity');
    });
};

const ClassicReader = ({ book, identity, onClose, onSessionExpired, initialPassage = '' }) => {
    const audioMode = book.readerMode === 'audio';
    const total = Number.isInteger(book.pageCount) && book.pageCount > 0 ? book.pageCount : 1;
    const [content, setContent] = React.useState(null);
    const [loaded, setLoaded] = React.useState(null);
    const [status, setStatus] = React.useState('loading');
    const [audioRetry, setAudioRetry] = React.useState(0);
    const [textRetry, setTextRetry] = React.useState(0);
    const [expired, setExpired] = React.useState(false);
    const [page, setPage] = React.useState(1);
    const [chapter, setChapter] = React.useState(0);
    const [prefs, setPrefs] = React.useState(DEFAULT_READER_PREFERENCES);
    const [prefsFailed, setPrefsFailed] = React.useState(false);
    const [settingsOpen, setSettingsOpen] = React.useState(false);
    const [mode, setMode] = React.useState('inline');
    const [slotHeight, setSlotHeight] = React.useState(null);
    const [speed, setSpeed] = React.useState(1);
    const [progressFailed, setProgressFailed] = React.useState(false);
    const [audioFailed, setAudioFailed] = React.useState(false);
    const [readingOffset, setReadingOffset] = React.useState(0);
    const [passage, setPassage] = React.useState(null);
    const visibleTextLength = 0; // Only completed earlier sections are searched; no current-section text can leak ahead.
    const pendingJump = React.useRef(null);
    const audioRef = React.useRef(null);
    const textRef = React.useRef(null);
    const backRef = React.useRef(null);
    const frameRef = React.useRef(null);
    const settingsButtonRef = React.useRef(null);
    const sessionRef = React.useRef(null);
    const prefsStoreRef = React.useRef(null);
    const focusedRef = React.useRef(false);
    const openedRef = React.useRef(false);
    const aliveRef = React.useRef(true);
    const wantRef = React.useRef(false);
    const tokenRef = React.useRef(0);
    const leaveRef = React.useRef(noop);
    if (sessionRef.current && (sessionRef.current.owner !== identity || sessionRef.current.book !== book)) sessionRef.current.active = false;
    const immersive = mode !== 'inline';
    const loading = status === 'loading';

    React.useEffect(() => {
        const session = { owner: identity, book, active: true, restored: false, audioReady: false, lastSave: 0, position: 0, index: 0, content: null, requested: 0 };
        sessionRef.current = session;
        let request;
        const stop = () => {
            session.active = false;
            session.companionRequest?.cancel();
            const audio = session.audio || audioRef.current;
            if (audio) { audio.pause(); audio.removeAttribute('src'); audio.load(); }
        };
        session.owned = () => {
            if (!session.active || sessionRef.current !== session) return false;
            const cached = peekWorkspaceAccess()?.accountId;
            let marker;
            try { marker = localStorage.getItem('streamio-account'); } catch { /* Reading does not require local storage. */ }
            if ((cached && cached !== identity) || (marker && marker !== identity)) {
                stop(); setExpired(true); leaveRef.current(); setContent(null); setLoaded(null); onSessionExpired(); return false;
            }
            return true;
        };
        try {
            session.store = createClassicProgress({ storage: localStorage, owner: identity, currentOwner: () => session.owned() ? identity : null });
            if (!audioMode) {
                const saved = session.store.load(book.editionVersion, 'text');
                if (saved && saved.index < total) { session.index = saved.index; session.position = saved.position; }
            }
        } catch { setProgressFailed(true); }
        session.waitForRestore = !audioMode && session.index > 0;
        setPage(session.index + 1);
        if (!focusedRef.current) { focusedRef.current = true; backRef.current?.focus(); }
        const accountChanged = (event) => {
            if (event.key !== null && event.key !== 'streamio-account') return;
            try { if (localStorage.getItem('streamio-account') === identity) return; } catch { /* Fail closed on account changes. */ }
            stop(); setExpired(true); leaveRef.current(); request?.cancel(); setContent(null); setLoaded(null); onSessionExpired();
        };
        // Persist only an already validated sample, while this exact loaded session still owns it.
        const flushProgress = () => {
            const pending = session.pendingProgress;
            if (!pending || !session.store || peekWorkspaceAccess()?.accountId !== identity || !session.owned() ||
                pending[2] !== session.index || (audioMode ? !session.audioReady : !session.content || session.requested !== session.index + 1)) return;
            try { session.store.save(...pending); session.pendingProgress = null; }
            catch { setProgressFailed(true); }
        };
        const onVisibility = () => { if (document.hidden) flushProgress(); };
        window.addEventListener('storage', accountChanged);
        window.addEventListener('pagehide', flushProgress);
        document.addEventListener('visibilitychange', onVisibility);
        if (audioMode) {
            request = startBooksSearchRequest(book.listenUrl, { readJson: readBrowseJson, onSessionExpired,
                onTimeout: () => { if (session.owned()) setStatus('failed'); } });
            request.promise.then((data) => {
                if (!data || !session.owned()) return;
                if (!validClassicAudio(data, book)) throw new Error('invalid_audio');
                try {
                    const saved = session.store?.load(data.version, 'audio');
                    if (saved && saved.index < data.tracks.length && saved.position < data.tracks[saved.index].seconds) {
                        session.index = saved.index; session.position = saved.position;
                    }
                } catch { setProgressFailed(true); }
                setChapter(session.index); setContent(data); setStatus('ready');
            }).catch(() => { if (session.owned() && !request.signal.aborted) setStatus('failed'); });
        }
        return () => {
            flushProgress(); stop(); request?.cancel();
            window.removeEventListener('storage', accountChanged);
            window.removeEventListener('pagehide', flushProgress);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [book, identity, audioMode, onSessionExpired, audioRetry, total]);

    // Reading preferences load once per account; nothing is written until the reader changes a setting.
    React.useEffect(() => {
        let store = null;
        let value = DEFAULT_READER_PREFERENCES;
        let failed = false;
        try {
            store = createReaderPreferences({ storage: localStorage, owner: identity, currentOwner: () => sessionRef.current?.owned() ? identity : null });
            value = store.load();
        } catch { failed = true; }
        prefsStoreRef.current = store;
        setPrefs(normalizeReaderPreferences(value)); setPrefsFailed(failed);
        return () => { prefsStoreRef.current = null; };
    }, [identity]);

    React.useEffect(() => {
        if (audioMode) return undefined;
        const session = sessionRef.current;
        if (!session?.owned()) return undefined;
        if (session.waitForRestore && page !== session.index + 1) return undefined;
        session.waitForRestore = false;
        session.requested = page; session.content = null;
        setStatus('loading'); setLoaded(null);
        const current = () => session.requested === page && session.owned();
        const request = startBooksSearchRequest(`${book.readUrl}?page=${page}`, { readJson: readBrowseJson, onSessionExpired,
            onTimeout: () => { if (current()) { setStatus('failed'); } } });
        request.promise.then((data) => {
            if (!data || request.signal.aborted || !current()) return;
            if (!validClassicPage(data, book, page)) throw new Error('invalid_page');
            if (session.index !== page - 1) session.position = 0;
            if (pendingJump.current?.section === page) { session.position = pendingJump.current.offset; }
            session.index = page - 1;
            session.content = data;
            openedRef.current = true;
            setLoaded({ page, data }); setStatus('ready');
            try { session.store?.save(book.editionVersion, 'text', session.index, session.position); updateRecent(identity, book, page, total); }
            catch { setProgressFailed(true); }
        }).catch(() => { if (!request.signal.aborted && current()) { setStatus('failed'); } });
        return () => request.cancel();
    }, [book, identity, page, audioMode, textRetry, onSessionExpired, total]);

    // Only the inner text viewport is positioned: the saved offset for a restored section, 0 for a new one.
    React.useLayoutEffect(() => {
        if (!audioMode && loaded && textRef.current) {
            const node = textRef.current;
            node.scrollTop = sessionRef.current?.position || 0;
            const anchor = pendingJump.current?.section === loaded.page && pendingJump.current.anchor;
            if (anchor) {
                const at = loaded.data.text.replace(/\s+/gu, ' ').indexOf(anchor);
                if (at >= 0) node.scrollTop = Math.max(0, at / loaded.data.text.length * node.scrollHeight - node.clientHeight / 3);
            }
            pendingJump.current = null;
            if (passage?.section === loaded.page) node.querySelector?.('[data-reading-anchor]')?.scrollIntoView({ block: 'center' });
            setReadingOffset(node.scrollTop);
        }
    }, [loaded, audioMode, passage]);
    React.useEffect(() => { if (audioRef.current) audioRef.current.playbackRate = speed; }, [speed, chapter, content]);
    React.useLayoutEffect(() => { if (mode === 'inline') setSlotHeight(null); }, [mode]);

    // Native fullscreen is reflected from the browser; the frame only exits a fullscreen it owns.
    React.useEffect(() => {
        const frame = frameRef.current;
        aliveRef.current = true;
        const onChange = () => {
            if (!aliveRef.current) return;
            if (frame && document.fullscreenElement === frame) {
                if (wantRef.current) setMode('fullscreen'); else exitOwnFullscreen();
            } else {
                wantRef.current = false;
                setMode((value) => value === 'fullscreen' ? 'inline' : value);
            }
        };
        document.addEventListener('fullscreenchange', onChange);
        return () => {
            aliveRef.current = false; wantRef.current = false; tokenRef.current += 1;
            document.removeEventListener('fullscreenchange', onChange);
            if (frame && document.fullscreenElement === frame) exitOwnFullscreen();
        };
    }, [audioMode]);

    React.useEffect(() => {
        if (!immersive || !frameRef.current) return undefined;
        return isolateFrame(frameRef.current);
    }, [immersive]);

    const leaveImmersive = () => {
        wantRef.current = false; tokenRef.current += 1;
        if (frameRef.current && document.fullscreenElement === frameRef.current) exitOwnFullscreen();
        setSettingsOpen(false); setSlotHeight(null); setMode('inline');
    };
    leaveRef.current = leaveImmersive;
    const enterImmersive = () => {
        const frame = frameRef.current;
        if (!frame || mode !== 'inline' || wantRef.current) return;
        setSlotHeight(Math.ceil(frame.getBoundingClientRect().height));
        wantRef.current = true;
        const token = tokenRef.current += 1;
        if (document.fullscreenEnabled === false || typeof frame.requestFullscreen !== 'function') { setMode('expanded'); return; }
        let pending;
        try { pending = frame.requestFullscreen(); } catch { setMode('expanded'); return; }
        Promise.resolve(pending).then(() => {
            // An older request can settle after re-entry on this same frame.
            if ((!aliveRef.current || !wantRef.current) && document.fullscreenElement === frame) exitOwnFullscreen();
        }).catch(() => { if (aliveRef.current && wantRef.current && tokenRef.current === token) setMode('expanded'); });
    };
    const frameKeyDown = (event) => {
        if (event.key !== 'Escape' || mode !== 'expanded') return;
        event.preventDefault();
        if (settingsOpen) { setSettingsOpen(false); settingsButtonRef.current?.focus(); } else leaveImmersive();
    };

    const updatePref = (key, value) => {
        if (sessionRef.current?.owner !== identity || !sessionRef.current?.owned()) return;
        const next = normalizeReaderPreferences({ ...prefs, [key]: value });
        if (next[key] === prefs[key]) return;
        setPrefs(next);
        const store = prefsStoreRef.current;
        if (!store) { setPrefsFailed(true); return; }
        try { store.save(next); setPrefsFailed(false); } catch { setPrefsFailed(true); }
    };

    const save = (position, force = false) => {
        const session = sessionRef.current;
        if (audioMode && (audioRef.current?.readyState === 0 || audioRef.current?.error)) position = session?.position;
        if (session?.owner !== identity || !session?.owned() || !Number.isFinite(position) || position < 0 ||
            (audioMode ? !content || !session.audioReady : !loaded || session.content !== loaded.data || loaded.page !== page)) return;
        session.position = position;
        setReadingOffset(position);
        session.pendingProgress = [audioMode ? content.version : book.editionVersion, audioMode ? 'audio' : 'text', audioMode ? chapter : session.index, position];
        const now = Date.now();
        if (!force && now - session.lastSave < (audioMode ? 3000 : 500)) return;
        session.lastSave = now;
        try { session.store?.save(...session.pendingProgress); session.pendingProgress = null;
            if (audioMode) updateRecent(identity, book, chapter + 1, content.tracks.length); }
        catch { setProgressFailed(true); }
    };
    const changeChapter = (index) => {
        const session = sessionRef.current;
        if (!session?.owned() || index < 0 || index >= content.tracks.length) return;
        save(audioRef.current?.currentTime || 0, true);
        session.index = index; session.position = 0; session.audioReady = false;
        setReadingOffset(0); setAudioFailed(false); setChapter(index);
    };
    const changePage = (value) => {
        if (loading || !Number.isInteger(value) || value < 1 || value > total || value === page) return;
        save(textRef.current?.scrollTop || 0, true); setPage(value);
    };
    const retryText = () => { if (loading) return; setStatus('loading'); setTextRetry((value) => value + 1); };
    const close = () => { save(audioMode ? audioRef.current?.currentTime || 0 : textRef.current?.scrollTop || 0, true); leaveImmersive(); onClose(); };
    const currentTrack = audioMode ? content?.tracks[chapter] : null;
    const saveAudio = (event, force) => { if (event.currentTarget === audioRef.current && event.currentTarget.readyState !== 0 && !event.currentTarget.error) save(event.currentTarget.currentTime, force); };

    const shown = loaded && loaded.page === page ? loaded.data : null;
    const jumpToNote = (target, offset = 0, anchor = '') => {
        const session = sessionRef.current;
        if (!session?.owned()) return;
        setPassage(anchor ? { section: target, anchor } : null);
        if (audioMode) {
            if (target - 1 === chapter && audioRef.current) audioRef.current.currentTime = offset;
            else { changeChapter(target - 1); session.position = offset; }
        } else if (target === page) {
            if (textRef.current) { textRef.current.scrollTop = offset; save(offset, true); }
        } else { pendingJump.current = { section: target, offset, anchor }; changePage(target); }
    };
    const readSection = async (number) => {
        const session = sessionRef.current;
        if (!session?.owned()) throw new Error('Your reading session changed.');
        const request = startBooksSearchRequest(`${book.readUrl}?page=${number}`, { readJson: readBrowseJson, onSessionExpired });
        session.companionRequest?.cancel(); session.companionRequest = request;
        const data = await request.promise;
        if (!session.owned() || !validClassicPage(data, book, number)) throw new Error('This section could not be searched.');
        return data.text;
    };
    const companion = (audioMode ? currentTrack : book) && <ReadingTools
        key={`${identity}:${book.editionVersion}:${audioMode}`} owner={identity} resource={`classic:${book.editionVersion}:${audioMode ? content.version : 'text'}`}
        title={book.title} bookId={book.id} initialPassage={initialPassage} section={audioMode ? chapter + 1 : page} total={audioMode ? content.tracks.length : total}
        fraction={textRef.current ? Math.min(1, readingOffset / Math.max(1, textRef.current.scrollHeight - textRef.current.clientHeight)) : 0}
        unit={audioMode ? 'Chapter' : 'Section'} text={shown?.text || ''} offset={readingOffset} visibleTextLength={visibleTextLength}
        currentOwner={() => sessionRef.current?.owner === identity && sessionRef.current?.owned() ? identity : null}
        onJump={jumpToNote} readSection={audioMode ? undefined : readSection}
        audioRemaining={audioMode ? Math.max(0, currentTrack.seconds - readingOffset) / speed : undefined}
        audioNext={audioMode && content.tracks[chapter + 1] ? content.tracks[chapter + 1].seconds / speed : undefined} />;
    const markedText = shown && passage?.section === page ? passageParts(shown.text, passage.anchor) : null;
    const toggleLabel = mode === 'expanded' ? copy.exitExpanded : mode === 'fullscreen' ? copy.exitFullscreen : copy.enterFullscreen;
    const toggleText = mode === 'inline' ? copy.fullscreen : toggleLabel;
    const frameClass = [styles['reader-frame'], mode === 'expanded' && styles['reader-expanded'], mode === 'fullscreen' && styles['reader-fullscreen']].filter(Boolean).join(' ');
    const optionLabels = {
        fontSize: (value) => `${value}px`, theme: (value) => copy[value], font: (value) => copy[value],
        lineHeight: (value) => `${value}`, width: (value) => copy[value],
    };
    const settingField = (key, label) => <label key={key}>{label}
        <select value={prefs[key]} onChange={(event) => updatePref(key, typeof prefs[key] === 'number' ? Number(event.target.value) : event.target.value)}>
            {READER_PREFERENCE_OPTIONS[key].map((value) => <option key={value} value={value}>{optionLabels[key](value)}</option>)}
        </select></label>;
    const header = <header className={styles['reader-header']}>
        <button ref={backRef} type={'button'} className={styles['reader-back']} aria-label={copy.back} onClick={close}>{audioMode ? copy.back : copy.backShort}</button>
        <div className={styles['reader-title']}><h2 dir={'auto'}>{book.title}</h2><p dir={'auto'}>{book.authors}</p></div>
        {!audioMode && <div className={styles['reader-controls']}>
            <button ref={settingsButtonRef} type={'button'} aria-expanded={settingsOpen} aria-controls={'classic-reader-settings'} onClick={() => setSettingsOpen((value) => !value)}>{copy.settings}</button>
            <button type={'button'} aria-label={toggleLabel} onClick={() => mode === 'inline' ? enterImmersive() : leaveImmersive()}>{toggleText}</button>
        </div>}
    </header>;

    if (expired) return null;
    return <section className={styles['classic-reader']}>
        {audioMode ? header : <div className={styles['reader-slot']} style={slotHeight ? { minHeight: slotHeight } : undefined}>
            <FocusLock disabled={!immersive} returnFocus autoFocus={false}>
                <div ref={frameRef} className={frameClass} onKeyDown={frameKeyDown}>
                    {header}
                    <div id={'classic-reader-settings'} className={styles['reader-settings']} role={'group'} aria-label={copy.settingsLabel} hidden={!settingsOpen}>
                        {settingField('fontSize', copy.typeSize)}{settingField('theme', copy.theme)}{settingField('font', copy.font)}
                        {settingField('lineHeight', copy.lineSpacing)}{settingField('width', copy.width)}
                    </div>
                    {progressFailed && <p role={'alert'} className={styles['reader-note']}>{copy.progressFailed}</p>}
                    {prefsFailed && <p role={'status'} className={styles['reader-note']}>{copy.preferencesFailed}</p>}
                    {companion}
                    <div ref={textRef} className={`${styles['classic-text']} ${prefs.theme === 'night' ? styles['night-page'] : ''}`} tabIndex={0}
                        aria-label={copy.textLabel(book.title)} aria-busy={loading}
                        style={{ fontSize: prefs.fontSize, '--reader-font': FONT_FAMILIES[prefs.font], '--reader-leading': prefs.lineHeight, '--reader-width': WIDTHS[prefs.width] }}
                        onScroll={(event) => save(event.currentTarget.scrollTop)} onBlur={(event) => save(event.currentTarget.scrollTop, true)}>
                        {shown && <p dir={'auto'}>{markedText ? <>{markedText[0]}<mark data-reading-anchor={true}>{markedText[1]}</mark>{markedText[2]}</> : shown.text}</p>}
                        {!shown && loading && <p role={'status'} className={styles['reader-pane-note']}>{openedRef.current ? copy.loadingSection : copy.opening}</p>}
                        {!shown && status === 'failed' && <div role={'alert'} className={styles['reader-pane-note']}>
                            <p>{copy.sectionFailed}</p><button type={'button'} onClick={retryText}>{copy.retry}</button></div>}
                    </div>
                    <nav className={styles['pagination']} aria-label={copy.sectionNav}>
                        <button type={'button'} disabled={loading || page <= 1} onClick={() => changePage(page - 1)}>{copy.previous}</button>
                        <select aria-label={copy.sectionLabel} value={page} disabled={loading} onChange={(event) => changePage(Number(event.target.value))}>
                            {Array.from({ length: total }, (_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}
                        </select>
                        <button type={'button'} disabled={loading || page >= total} onClick={() => changePage(page + 1)}>{copy.next}</button>
                        <span aria-live={'polite'}>{copy.section(page, total)}</span>
                    </nav>
                </div>
            </FocusLock>
        </div>}
        {audioMode && progressFailed && <p role={'alert'} className={styles['reader-note']}>{copy.progressFailed}</p>}
        {audioMode && status === 'loading' && <p role={'status'}>{copy.opening}</p>}
        {audioMode && status === 'failed' && <div role={'alert'}><p>{copy.failed}</p><button type={'button'} onClick={() => { setStatus('loading'); setAudioRetry((value) => value + 1); }}>{copy.retry}</button></div>}
        {audioMode && status === 'ready' && currentTrack && <div className={styles['classic-audio']}>
            <h2 dir={'auto'}>{currentTrack.title}</h2><p>{copy.narrator}: {currentTrack.readers}</p>
            {companion}
            <audio key={`${currentTrack.id}:${audioRetry}`} ref={audioRef} controls preload={'metadata'} src={currentTrack.url} aria-label={copy.audioLabel(book.title)}
                onLoadedMetadata={(event) => {
                    const session = sessionRef.current;
                    if (!session?.owned()) return;
                    const audio = event.currentTarget;
                    if (audio !== audioRef.current) return;
                    session.audio = audio;
                    if (Number.isFinite(audio.duration)) audio.currentTime = Math.min(session.position, Math.max(0, audio.duration - 1));
                    audio.playbackRate = speed; session.audioReady = true; setAudioFailed(false);
                }}
                onTimeUpdate={(event) => saveAudio(event, false)} onPause={(event) => saveAudio(event, true)}
                onEnded={(event) => saveAudio(event, true)} onError={(event) => {
                    const session = sessionRef.current;
                    if (event.currentTarget !== audioRef.current || !session?.owned()) return;
                    save(session.position, true);
                    session.audioReady = false; setAudioFailed(true);
                }} />
            {audioFailed && <div role={'alert'}><p>{copy.audioFailed}</p><button type={'button'} onClick={() => { const session = sessionRef.current; if (!session?.owned()) return; session.audioReady = false; audioRef.current?.load(); }}>{copy.retry}</button></div>}
            <div className={styles['toolbar']}>
                <label>{copy.chapter}<select value={chapter} onChange={(event) => changeChapter(Number(event.target.value))}>{content.tracks.map((track, index) => <option value={index} key={track.id}>{`${index + 1}. ${track.title}`}</option>)}</select></label>
                <label>{copy.speed}<select value={speed} onChange={(event) => setSpeed(Number(event.target.value))}>{[0.75, 1, 1.25, 1.5, 1.75, 2].map((value) => <option key={value} value={value}>{`${value}×`}</option>)}</select></label>
            </div>
            <div className={styles['actions']}>
                <button type={'button'} disabled={chapter === 0} onClick={() => changeChapter(chapter - 1)}>{copy.previousChapter}</button>
                <button type={'button'} disabled={chapter === content.tracks.length - 1} onClick={() => changeChapter(chapter + 1)}>{copy.nextChapter}</button>
            </div>
            <a href={content.sourceUrl} target={'_blank'} rel={'noopener noreferrer'}>{copy.official} · {copy.librivox}</a>
        </div>}
        <details className={styles['catalogue-provenance']}><summary>{copy.sources}</summary>
            <p className={styles['reader-note']}>{copy.progress}</p>
            <p className={styles['reader-note']}>{copy.gutenbergNoticeBefore}
                <a href={book.license.url} target={'_blank'} rel={'noopener noreferrer'}>{copy.gutenbergDomain}</a>{copy.gutenbergNoticeAfter}</p>
            {book.translators && <p>{copy.translator}: {book.translators}</p>}
            <p>{book.rightsNote}</p><a href={book.sourceUrl} target={'_blank'} rel={'noopener noreferrer'}>{copy.official} · {copy.gutenberg}</a>
            <p><a href={audioMode && content ? content.license.url : book.license.url} target={'_blank'} rel={'noopener noreferrer'}>{audioMode && content ? content.license.label : book.license.label}</a></p>
        </details>
    </section>;
};
ClassicReader.propTypes = { book: PropTypes.object.isRequired, identity: PropTypes.string.isRequired, onClose: PropTypes.func.isRequired, initialPassage: PropTypes.string, onSessionExpired: PropTypes.func.isRequired };
module.exports = ClassicReader;
