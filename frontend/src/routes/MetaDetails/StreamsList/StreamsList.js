// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const { workspaceUiCopy, localizeUiMessage } = require('stremio/common/workspaceUiCopy');
const { sourceLabel } = require('stremio/common/sourceLabel');
const { useNavigate, useLocation, useParams } = require('react-router');
const { default: toPath } = require('stremio-router/toPath');
const { useGoBack } = require('stremio-router');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { useTranslation } = require('react-i18next');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { Button, Image, MultiselectMenu } = require('stremio/components');
const { useCore } = require('stremio/core');
const Stream = require('./Stream');
const styles = require('./styles');
const { usePlatform, useProfile } = require('stremio/common');
const { default: SeasonEpisodePicker } = require('../EpisodePicker');
const { getSourceFormat, getSourceResolutionLabel, QUALITY_CHOICES } = require('../../Player/playbackPolicy');
const { default: useWorkspaceAccess } = require('stremio/common/useWorkspaceAccess');

const { isWebsiteAccount, getActiveAccountId } = require('stremio/core/accountStorage');
const { subtitleSourceHandoff } = require('../../Player/subtitleSourceHandoff');
const { isDirectSource, getStreamListState, getSourceChoices, getSourceViewKey, getVisibleSources, DEFAULT_SOURCE_FILTERS, normalizeSourceFilters,
    getSourcePreferenceKey, readSourceFilters, saveSourceFilters, getDeclaredSubtitleLanguages, getSourceMetadata,
    getAvailableSourceQualities, getListed4KSources, get4KOnlyFilters, getSourceDelivery, saveSourceQualityHint, SESSION_QUALITY_KEY } = require('./streamListState');

const useEpisodeAutoplay = require('./useEpisodeAutoplay');

const ALL_ADDONS_KEY = 'ALL';

const StreamsList = ({ className, video, sourceVideoId = video?.id, sourceRequestReady = true, type, externalPlayerCallbackCanMarkWatched, onEpisodeSearch, ...props }) => {
    const { t, i18n } = useTranslation();
    const copy = workspaceUiCopy(i18n.language);
    const { t: sourceText } = useTranslation('streamioSources');
    const core = useCore();
    const platform = usePlatform();
    const profile = useProfile();
    const workspace = useWorkspaceAccess();
    const managed = Boolean(workspace) || isWebsiteAccount();
    const directPlayback = React.useMemo(() => {
        try { return managed && localStorage.getItem('streamio-direct-playback') === '1'; } catch { return false; }
    }, [managed]);
    const navigate = useNavigate();
    const location = useLocation();
    const { id: titleId, videoId: routeVideoId } = useParams();
    const switchToken = location.state?.streamioSubtitleSwitch;
    const subtitleSwitch = typeof switchToken === 'string' && routeVideoId === sourceVideoId
        && subtitleSourceHandoff.matches(switchToken, { accountId: getActiveAccountId(), videoId: sourceVideoId, titleId, type })
        ? { streamioSubtitleSwitch: switchToken } : undefined;
    const goBack = useGoBack();
    const streamsContainerRef = React.useRef(null);
    const [selectedAddon, setSelectedAddon] = React.useState(ALL_ADDONS_KEY);
    const [expandedKey, setExpandedKey] = React.useState(null);
    const preferenceKey = getSourcePreferenceKey(workspace?.accountId || profile?.auth?.user?.id);
    const savedFilters = React.useMemo(() => {
        try {
            return managed ? readSourceFilters(localStorage, preferenceKey)
                : normalizeSourceFilters({ maxQuality: Number(sessionStorage.getItem(SESSION_QUALITY_KEY)) });
        } catch { return { ...DEFAULT_SOURCE_FILTERS }; }
    }, [preferenceKey, managed]);
    const [filterState, setFilterState] = React.useState(() => ({ key: preferenceKey, filters: savedFilters }));
    const filters = filterState.key === preferenceKey ? filterState.filters : savedFilters;
    const maxQuality = filters.maxQuality;
    const updateFilters = React.useCallback((change) => {
        const next = normalizeSourceFilters({ ...filters, ...change });
        setFilterState({ key: preferenceKey, filters: next });
        setExpandedKey(null);
        try {
            if (managed) saveSourceFilters(localStorage, preferenceKey, next);
            else sessionStorage.setItem(SESSION_QUALITY_KEY, String(next.maxQuality));
        } catch { /* Storage may be blocked. */ }
    }, [filters, managed, preferenceKey]);
    React.useEffect(() => {
        const update = ({ detail }) => {
            if (managed && detail?.preferenceKey !== preferenceKey) return;
            const resolution = managed ? detail?.resolution : detail;
            if (QUALITY_CHOICES.some(([value]) => value === resolution)) updateFilters({ maxQuality: resolution });
        };
        window.addEventListener('streamio:quality-change', update);
        return () => window.removeEventListener('streamio:quality-change', update);
    }, [managed, preferenceKey, updateFilters]);
    const onAddonSelected = React.useCallback((value) => {
        streamsContainerRef.current?.scrollTo({ top: 0, left: 0, behavior: platform.name === 'ios' ? 'smooth' : 'instant' });
        setSelectedAddon(value);
    }, [platform]);
    const showInstallAddonsButton = React.useMemo(() => {
        if (managed) return false;
        return !profile || profile.auth === null || profile.auth?.user?.isNewUser === true && !video?.upcoming;
    }, [profile, video, managed]);
    const backButtonLabel = (type === 'series' || type === 'anime') && typeof video?.deepLinks?.metaDetailsVideos === 'string' ?
        'Back to episodes' : 'Go back';
    const backButtonOnClick = React.useCallback(() => {
        if (video.deepLinks && typeof video.deepLinks.metaDetailsVideos === 'string') {
            const season = typeof video.season === 'number' && Number.isFinite(video.season) ? String(video.season) : 'other';
            const navigateTo = `${video.deepLinks.metaDetailsVideos}?${new URLSearchParams({ season })}`;
            navigate(toPath(navigateTo), { replace: true });
        } else {
            goBack();
        }
    }, [video, navigate, goBack]);
    const countLoadingAddons = React.useMemo(() => {
        return props.streams.filter((stream) => stream.content.type === 'Loading').length;
    }, [props.streams]);
    const streamsByAddon = React.useMemo(() => {
        return props.streams
            .filter((streams) => streams.content.type === 'Ready')
            .reduce((streamsByAddon, streams) => {
                streamsByAddon[streams.addon.transportUrl] = {
                    addon: streams.addon,
                    streams: streams.content.content.map((stream) => ({
                        ...stream,
                        onClick: () => {
                            core.transport.analytics({
                                event: 'StreamClicked',
                                args: {
                                    stream
                                }
                            });
                            if (profile.settings.playerType !== null) {
                                core.transport.dispatch({
                                    action: 'MetaDetails',
                                    args: {
                                        action: 'ExternalPlayerStreamOpened',
                                        args: stream
                                    }
                                });
                            }
                        },
                        addonName: streams.addon.manifest.name
                    }))
                };

                return streamsByAddon;
            }, {});
    }, [props.streams, profile.settings.playerType, core.transport]);
    const effectiveSelectedAddon = Object.prototype.hasOwnProperty.call(streamsByAddon, selectedAddon) ? selectedAddon : ALL_ADDONS_KEY;
    const addonStreams = React.useMemo(() => {
        return effectiveSelectedAddon === ALL_ADDONS_KEY ?
            Object.values(streamsByAddon).map(({ streams }) => streams).flat(1)
            :
            streamsByAddon[effectiveSelectedAddon].streams;
    }, [streamsByAddon, effectiveSelectedAddon]);
    const playableStreams = React.useMemo(() => directPlayback ? addonStreams.filter(isDirectSource) : addonStreams, [addonStreams, directPlayback]);
    const compactSources = managed;
    const preferBrowserFormats = directPlayback && !platform.shell?.active && profile.settings.playerType === null;
    const sourceChoices = React.useMemo(() => getSourceChoices(playableStreams, maxQuality, compactSources, filters, preferBrowserFormats),
        [playableStreams, maxQuality, compactSources, preferBrowserFormats, filters]);
    const viewKey = getSourceViewKey([preferenceKey, sourceVideoId], effectiveSelectedAddon, JSON.stringify(filters));
    const filteredStreams = getVisibleSources(sourceChoices, expandedKey, viewKey);
    const subtitleLanguages = [...new Set(['ar', 'en', filters.subtitleLanguage, ...playableStreams.flatMap(getDeclaredSubtitleLanguages)])].filter(Boolean).sort();
    const activeFilterCount = [filters.exactQuality, !filters.exactQuality && filters.minQuality > 0,
        !filters.includeUnknownQuality, Boolean(filters.audioPreference), filters.requireSubtitles && Boolean(filters.subtitleLanguage)].filter(Boolean).length;
    const availableQualities = React.useMemo(() => sourceRequestReady ? getAvailableSourceQualities(playableStreams, filters) : [], [playableStreams, filters, sourceRequestReady]);
    const listed4K = React.useMemo(() => sourceRequestReady ? getListed4KSources(playableStreams, filters) : [], [playableStreams, filters, sourceRequestReady]);
    const only4K = maxQuality === 2160 && filters.exactQuality && !filters.includeUnknownQuality;
    const languageName = (language) => sourceText(`language_${language}`, { defaultValue: language.toUpperCase() });
    const listState = getStreamListState({ providers: props.streams, streams: addonStreams, playableStreams, visibleCount: filteredStreams.length });
    React.useEffect(() => {
        try { saveSourceQualityHint(sessionStorage, preferenceKey, sourceVideoId, availableQualities); } catch { /* Optional hint only. */ }
    }, [availableQualities, preferenceKey, sourceVideoId]);
    const selectableOptions = React.useMemo(() => {
        return {
            options: [
                {
                    value: ALL_ADDONS_KEY,
                    label: t('ALL_ADDONS'),
                    title: t('ALL_ADDONS')
                },
                ...Object.keys(streamsByAddon).map((transportUrl) => ({
                    value: transportUrl,
                    label: sourceLabel(streamsByAddon[transportUrl].addon.manifest.name, 'Playback'),
                    title: sourceLabel(streamsByAddon[transportUrl].addon.manifest.name, 'Playback'),
                }))
            ],
            value: effectiveSelectedAddon,
            onSelect: onAddonSelected
        };
    }, [streamsByAddon, effectiveSelectedAddon, onAddonSelected, t]);

    const onAutomaticSource = React.useCallback((stream) => {
        const path = toPath(stream.deepLinks.player);
        navigate(path, { replace: true, state: { streamioAutomaticSource: { path, id: sourceVideoId, account: preferenceKey, maxQuality: filters.maxQuality } } });
    }, [navigate, sourceVideoId, preferenceKey, filters.maxQuality]);
    const autoplay = useEpisodeAutoplay({
        enabled: managed && Boolean(preferenceKey) && sourceRequestReady && filters.autoPlayEpisodes && profile.settings.playerType === null
            && location.state?.streamioEpisodeAutoplay?.id === sourceVideoId,
        requestKey: JSON.stringify([location.key, sourceVideoId]), accountKey: preferenceKey,
        streams: playableStreams, filters, loading: countLoadingAddons > 0, initialized: props.streams.length > 0,
        onSelect: onAutomaticSource,
    });

    const supportsEpisodeRecovery = type === 'series' || type === 'anime';
    const handleEpisodePicker = React.useCallback((season, episode) => {
        onEpisodeSearch(season, episode);
    }, [onEpisodeSearch]);

    return (
        <div dir={copy.direction} className={classnames(className, styles['streams-list-container'])}
            onPointerDownCapture={autoplay.cancel} onKeyDownCapture={autoplay.cancel} onClickCapture={autoplay.cancel}>
            {['searching', 'starting', 'manual'].includes(autoplay.status) && <div className={styles['autoplay-status']}>
                <div className={styles['autoplay-status-copy']}>
                    <span role={'status'}>{sourceText(autoplay.status === 'manual' ? 'autoManual' : autoplay.status === 'starting' ? 'autoStarting' : 'autoFinding')}</span>
                    {['autoFinding', 'autoStarting', 'autoManual'].map((key) => (
                        <span key={key} className={styles['autoplay-status-reserve']} aria-hidden={true}>{sourceText(key)}</span>
                    ))}
                </div>
                <button type={'button'} onClick={autoplay.cancel} disabled={autoplay.status === 'manual'}
                    aria-hidden={autoplay.status === 'manual'} className={autoplay.status === 'manual' ? styles['autoplay-status-reserve'] : undefined}>
                    {sourceText('autoChoose')}
                </button>
            </div>}
            <div className={styles['select-choices-wrapper']}>
                {
                    video ?
                        <React.Fragment>
                            <Button className={classnames(styles['button-container'], styles['back-button-container'])} tabIndex={0}
                                aria-label={backButtonLabel} title={backButtonLabel} onClick={backButtonOnClick}>
                                <Icon className={styles['icon']} name={'chevron-back'} />
                            </Button>
                            <div className={styles['episode-title']}>
                                {typeof video.season === 'number' && typeof video.episode === 'number'
                                    ? `${copy.episodeLabel(video.season, video.episode)}${video.title ? ` ${video.title}` : ''}`
                                    : (video.title ?? '')}
                            </div>
                        </React.Fragment>
                        :
                        null
                }
                {
                    Object.keys(streamsByAddon).length > 1 ?
                        <MultiselectMenu
                            {...selectableOptions}
                            className={styles['select-input-container']}
                        />
                        :
                        null
                }
            </div>
            <section className={styles['source-preferences']} aria-label={sourceText('preferences')}>
                <div className={styles['preferences-heading']}>
                    <span>{sourceText('preferences')}</span>
                    {compactSources && (listed4K.length > 0 || only4K) && <button type={'button'} className={styles['quality-badge']}
                        aria-pressed={only4K} aria-label={sourceText(only4K ? 'showAllQualities' : 'show4K')}
                        title={sourceText('qualityListedHint')}
                        onClick={() => updateFilters(only4K ? { maxQuality: 2160, minQuality: 0, exactQuality: false, includeUnknownQuality: true }
                            : get4KOnlyFilters(filters))}>
                        {sourceText(only4K ? 'showAllQualities' : 'available4K', { count: listed4K.length })}
                    </button>}
                </div>
                <div className={styles['preference-fields']}>
                    <label className={styles['quality-filter']}><span>{sourceText('quality')}</span>
                        <span className={styles['select-wrap']}>
                            <select value={maxQuality} onChange={(event) => updateFilters({ maxQuality: Number(event.target.value) })}>
                                {QUALITY_CHOICES.map(([resolution]) => <option key={resolution} value={resolution}>{filters.exactQuality ? (resolution === 2160 ? sourceText('only4K') : sourceText('exactOption', { quality: resolution })) : sourceText(`quality${resolution}`)}</option>)}
                            </select>
                            <span aria-hidden={'true'} className={styles['select-chevron']}>⌄</span>
                        </span>
                    </label>
                    {compactSources && <label className={styles['quality-filter']}><span>{sourceText('subtitlePreference')}</span>
                        <span className={styles['select-wrap']}>
                            <select value={filters.subtitleLanguage} onChange={(event) => updateFilters({ subtitleLanguage: event.target.value })}>
                                <option value={''}>{sourceText('anyLanguage')}</option>
                                {subtitleLanguages.map((language) => <option key={language} value={language}>{languageName(language)}</option>)}
                            </select>
                            <span aria-hidden={'true'} className={styles['select-chevron']}>⌄</span>
                        </span>
                    </label>}
                </div>
                {compactSources && <React.Fragment>
                    <p className={styles['preference-note']}>{sourceText('preferenceHint')}</p>
                    <details className={styles['advanced-filters']}>
                        <summary><span>{sourceText('advanced')}</span>
                            {activeFilterCount > 0 && <span className={styles['filter-count']}>{activeFilterCount}</span>}
                            <span aria-hidden={'true'} className={styles['advanced-chevron']}>⌄</span>
                        </summary>
                        <div className={styles['advanced-body']}>
                            <label className={styles['switch-row']}>
                                <span className={styles['switch-copy']}><span>{sourceText('autoEpisodes')}</span><small>{sourceText('autoHint')}</small></span>
                                <span className={styles['switch-control']}><input type={'checkbox'} role={'switch'} checked={filters.autoPlayEpisodes}
                                    onChange={(event) => updateFilters({ autoPlayEpisodes: event.target.checked })} /><span className={styles['switch-track']} aria-hidden={'true'} /></span>
                            </label>
                            <label className={styles['switch-row']}>
                                <span className={styles['switch-copy']}><span>{sourceText('exactQuality')}</span><small>{sourceText('exactHint')}</small></span>
                                <span className={styles['switch-control']}><input type={'checkbox'} role={'switch'} checked={filters.exactQuality}
                                    onChange={(event) => updateFilters({ exactQuality: event.target.checked })} /><span className={styles['switch-track']} aria-hidden={'true'} /></span>
                            </label>
                            <label className={styles['advanced-select']}><span>{sourceText('minimumQuality')}</span>
                                <span className={styles['select-wrap']}><select value={filters.minQuality} disabled={filters.exactQuality}
                                    onChange={(event) => updateFilters({ minQuality: Number(event.target.value) })}>
                                    <option value={0}>{sourceText('anyQuality')}</option>
                                    {QUALITY_CHOICES.filter(([value]) => value <= maxQuality).map(([value]) => <option key={value} value={value}>{value === 2160 ? '4K' : `${value}p`}</option>)}
                                </select><span aria-hidden={'true'} className={styles['select-chevron']}>⌄</span></span>
                            </label>
                            <label className={styles['switch-row']}>
                                <span className={styles['switch-copy']}><span>{sourceText('unknownQuality')}</span></span>
                                <span className={styles['switch-control']}><input type={'checkbox'} role={'switch'} checked={filters.includeUnknownQuality}
                                    onChange={(event) => updateFilters({ includeUnknownQuality: event.target.checked })} /><span className={styles['switch-track']} aria-hidden={'true'} /></span>
                            </label>
                            <label className={styles['advanced-select']}><span>{sourceText('audioPreference')}</span>
                                <span className={styles['select-wrap']}><select value={filters.audioPreference}
                                    onChange={(event) => updateFilters({ audioPreference: event.target.value })}>
                                    <option value={''}>{sourceText('audioAny')}</option><option value={'stereo'}>{sourceText('audioStereo')}</option><option value={'surround'}>{sourceText('audioSurround')}</option>
                                </select><span aria-hidden={'true'} className={styles['select-chevron']}>⌄</span></span>
                            </label>
                            <p className={styles['field-note']}>{sourceText('audioHint')}</p>
                            <label className={styles['switch-row']}>
                                <span className={styles['switch-copy']}><span>{sourceText('requireSubtitles')}</span><small>{sourceText(filters.subtitleLanguage ? 'requireHint' : 'chooseSubtitle')}</small></span>
                                <span className={styles['switch-control']}><input type={'checkbox'} role={'switch'} checked={filters.requireSubtitles} disabled={!filters.subtitleLanguage}
                                    onChange={(event) => updateFilters({ requireSubtitles: event.target.checked })} /><span className={styles['switch-track']} aria-hidden={'true'} /></span>
                            </label>
                            <label className={styles['switch-row']}>
                                <span className={styles['switch-copy']}><span>{sourceText('unknownSubtitles')}</span></span>
                                <span className={styles['switch-control']}><input type={'checkbox'} role={'switch'} checked={filters.includeUnknownSubtitles} disabled={!filters.requireSubtitles || !filters.subtitleLanguage}
                                    onChange={(event) => updateFilters({ includeUnknownSubtitles: event.target.checked })} /><span className={styles['switch-track']} aria-hidden={'true'} /></span>
                            </label>
                            <p className={styles['field-note']}>{sourceText('advancedHint')}</p>
                        </div>
                    </details>
                    <div className={styles['preferences-footer']}>
                        <span role={'status'} aria-live={'polite'}>{sourceText('sourceCount', { count: sourceChoices.all.length })}</span>
                        <button type={'button'} className={styles['reset-filters']} onClick={() => updateFilters(DEFAULT_SOURCE_FILTERS)}>{sourceText('resetFilters')}</button>
                    </div>
                </React.Fragment>}
            </section>
            {compactSources && <details className={styles['source-hint']}>
                <summary>{sourceText('aboutSources')}</summary>
                <p>{sourceText('qualityListedHint')} {sourceText(preferBrowserFormats ? 'hint' : 'hintExternal')}
                    {!filters.exactQuality && sourceChoices.best.length > 0 && !sourceChoices.best.some((stream) => getSourceFormat(stream).resolution === maxQuality)
                        ? ` ${sourceText('fallback')}` : ''}</p>
            </details>}
            {
                managed && filteredStreams.length === 0 ?
                    <div className={styles['message-container']}>
                        {supportsEpisodeRecovery ? <SeasonEpisodePicker className={styles['search']} onSubmit={handleEpisodePicker} /> : null}
                        {listState.type === 'loading' ? <React.Fragment><Stream.Placeholder /><Stream.Placeholder /><div className={styles['label']}>{copy.loadingSources}</div></React.Fragment>
                            : <React.Fragment>
                                <Image className={styles['image']} src={require('/assets/images/empty.png')} alt={' '} />
                                <div className={styles['label']}>{compactSources && playableStreams.length > 0 ? sourceText('filterEmpty') : localizeUiMessage(listState.message, i18n.language)}</div>
                                {listState.type !== 'quality' && <Button className={styles['install-button-container']} role={'button'} title={copy.retrySources}
                                    onClick={() => window.location.reload()} onKeyDown={(event) => {
                                        if (event.key === ' ') { event.preventDefault(); window.location.reload(); }
                                    }}>
                                    <div className={styles['label']}>{copy.retrySources}</div>
                                </Button>}
                            </React.Fragment>}
                    </div>
                    : props.streams.length === 0 ?
                        <div className={styles['message-container']}>
                            {
                                supportsEpisodeRecovery ?
                                    <SeasonEpisodePicker className={styles['search']} onSubmit={handleEpisodePicker} />
                                    : null
                            }
                            <Image className={styles['image']} src={require('/assets/images/empty.png')} alt={' '} />
                            <div className={styles['label']}>{t('ERR_NO_ADDONS_FOR_STREAMS')}</div>
                        </div>
                        :
                        props.streams.every((streams) => streams.content.type === 'Err') ?
                            <div className={styles['message-container']}>
                                {
                                    supportsEpisodeRecovery ?
                                        <SeasonEpisodePicker className={styles['search']} onSubmit={handleEpisodePicker} />
                                        : null
                                }
                                {
                                    video?.upcoming ?
                                        <div className={styles['label']}>{t('UPCOMING')}...</div>
                                        : null
                                }
                                <Image className={styles['image']} src={require('/assets/images/empty.png')} alt={' '} />
                                <div className={styles['label']}>{t('NO_STREAM')}</div>
                                {
                                    showInstallAddonsButton ?
                                        <Button className={styles['install-button-container']} title={t('ADDON_CATALOGUE_MORE')} href={'#/addons'}>
                                            <Icon className={styles['icon']} name={'addons'} />
                                            <div className={styles['label']}>{t('ADDON_CATALOGUE_MORE')}</div>
                                        </Button>
                                        :
                                        null
                                }
                            </div>
                            :
                            filteredStreams.length === 0 ?
                                <div className={styles['streams-container']}>
                                    {countLoadingAddons > 0 ? <React.Fragment><Stream.Placeholder /><Stream.Placeholder /></React.Fragment>
                                        : <p className={styles['quality-empty']}>{compactSources && playableStreams.length > 0 ? sourceText('filterEmpty') : localizeUiMessage(listState.message, i18n.language)}</p>}
                                </div>
                                :
                                <React.Fragment>
                                    <div className={styles['streams-container']} ref={streamsContainerRef}>
                                        {sourceChoices.hiddenCount > 0 && <button type={'button'} className={styles['more-sources']}
                                            aria-expanded={expandedKey === viewKey} onClick={() => setExpandedKey(expandedKey === viewKey ? null : viewKey)}>
                                            {expandedKey === viewKey ? sourceText('showBest') : sourceText('showMore', { count: sourceChoices.hiddenCount })}
                                        </button>}
                                        {filteredStreams.map((stream, index) => {
                                            const metadata = getSourceMetadata(stream);
                                            return <div key={index} className={styles['source-result']}>
                                                <Stream
                                                    sourceResolution={getSourceFormat(stream).resolution || 0}
                                                    sourceCodec={getSourceFormat(stream).video || ''}
                                                    videoId={video?.id}
                                                    videoReleased={video?.released}
                                                    addonName={stream.addonName}
                                                    name={stream.name}
                                                    description={stream.description}
                                                    thumbnail={stream.thumbnail}
                                                    progress={stream.progress}
                                                    deepLinks={stream.deepLinks}
                                                    internalPlayerState={subtitleSwitch}
                                                    externalPlayerCallbackCanMarkWatched={externalPlayerCallbackCanMarkWatched}
                                                    onClick={stream.onClick}
                                                />
                                                {compactSources && <div className={styles['source-metadata']} aria-label={sourceText('metadataLabel')}>
                                                    <span className={styles['resolution-tag']}>{getSourceResolutionLabel(metadata) || sourceText('qualityUnknown')}</span>
                                                    <span className={styles['delivery-tag']}>{sourceText(getSourceDelivery(stream))}</span>
                                                    {metadata.video && <span>{metadata.video}</span>}
                                                    {metadata.range && <span>{metadata.range}</span>}
                                                    <span>{sourceText('audioMetadata', { value: metadata.audio || sourceText('notListed') })}</span>
                                                    <span>{sourceText('subtitleMetadata', { value: metadata.subtitles.length ? metadata.subtitles.map(languageName).join(', ') : sourceText('notListed') })}</span>
                                                </div>}
                                            </div>;
                                        })}
                                        {
                                            showInstallAddonsButton ?
                                                <Button className={styles['install-button-container']} title={t('ADDON_CATALOGUE_MORE')} href={'#/addons'}>
                                                    <Icon className={styles['icon']} name={'addons'} />
                                                    <div className={styles['label']}>{t('ADDON_CATALOGUE_MORE')}</div>
                                                </Button>
                                                :
                                                null
                                        }
                                    </div>
                                    {
                                        countLoadingAddons > 0 ?
                                            <div className={styles['addons-loading-container']}>
                                                <div className={styles['addons-loading']}>
                                                    {countLoadingAddons} {t('MOBILE_ADDONS_LOADING')}
                                                </div>
                                                <span className={styles['addons-loading-bar']}></span>
                                            </div>
                                            :
                                            null
                                    }
                                </React.Fragment>
            }
        </div>
    );
};

StreamsList.propTypes = {
    className: PropTypes.string,
    streams: PropTypes.arrayOf(PropTypes.object).isRequired,
    video: PropTypes.object,
    sourceVideoId: PropTypes.string,
    sourceRequestReady: PropTypes.bool,
    type: PropTypes.string,
    externalPlayerCallbackCanMarkWatched: PropTypes.bool,
    onEpisodeSearch: PropTypes.func
};

module.exports = StreamsList;
