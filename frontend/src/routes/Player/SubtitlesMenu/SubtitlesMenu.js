// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { languages } = require('stremio/common');
const { SUBTITLES_SIZES, DEFAULT_SUBTITLES_LANGUAGE, LOCAL_SUBTITLES_LANGUAGE } = require('stremio/common/CONSTANTS');
const { Button } = require('stremio/components');
const styles = require('./styles');
const SubtitlePreview = require('../SubtitleLinePreview');
const { t } = require('i18next');
const { default: Stepper } = require('./Stepper');
const { default: SubtitleVariant } = require('./SubtitleVariant');
const { snapSubtitleDelay, SUBTITLES_DELAY_STEP_MS } = require('../subtitleDelay');

const { normalizeSubtitleLanguage, normalizeSubtitleTracks, sortSubtitleVariants } = require('../subtitleLanguage');
const normalizeLanguage = (language) => normalizeSubtitleLanguage(language, languages.find);
const normalizeTracksLang = (tracks) => normalizeSubtitleTracks(tracks, languages.find);

const sortByValues = (items, values) => items.sort((a, b) => {
    const left = values.indexOf(a);
    const right = values.indexOf(b);
    if (left === -1 && right === -1) return 0;
    if (left === -1) return 1;
    if (right === -1) return -1;
    return left - right;
});

const SubtitlesMenu = React.memo(React.forwardRef((props, ref) => {
    const {
        onSubtitlesTrackSelected,
        onExtraSubtitlesTrackSelected,
        onExtraSubtitlesDelayChanged,
        onSubtitlesSizeChanged,
        onExtraSubtitlesSizeChanged,
        onSubtitlesOffsetChanged,
        onExtraSubtitlesOffsetChanged,
    } = props;
    const fileInput = React.useRef(null);
    const openChooserSelection = React.useRef(null);
    const onChooseLocalFile = () => {
        if (typeof props.onLocalSubtitleFileSelected !== 'function') return;
        // Freeze the source/account-bound callback before the OS picker opens.
        openChooserSelection.current = props.onLocalSubtitleFileSelected;
        fileInput.current?.click();
    };
    const onLocalFileChanged = (event) => {
        const file = event.currentTarget.files?.[0];
        const select = openChooserSelection.current;
        openChooserSelection.current = null;
        event.currentTarget.value = '';
        if (file && select) select(file);
    };
    const subtitlesTracks = React.useMemo(() => {
        return normalizeTracksLang(Array.isArray(props.subtitlesTracks) ? props.subtitlesTracks : []);
    }, [props.subtitlesTracks]);

    const extraSubtitlesTracks = React.useMemo(() => {
        return normalizeTracksLang(Array.isArray(props.extraSubtitlesTracks) ? props.extraSubtitlesTracks : []);
    }, [props.extraSubtitlesTracks]);

    const allSubtitles = React.useMemo(() => {
        return subtitlesTracks.concat(extraSubtitlesTracks);
    }, [subtitlesTracks, extraSubtitlesTracks]);

    const subtitlesLanguages = React.useMemo(() => {
        const userLanguage = normalizeLanguage(props.subtitlesLanguage) ?? DEFAULT_SUBTITLES_LANGUAGE;
        const interfaceLanguage = normalizeLanguage(props.interfaceLanguage) ?? DEFAULT_SUBTITLES_LANGUAGE;
        const priorities = [LOCAL_SUBTITLES_LANGUAGE, 'ara', userLanguage, interfaceLanguage];
        const langs = [...new Set(allSubtitles.map(({ lang }) => lang))].sort((a, b) => a.localeCompare(b));
        return sortByValues(langs, priorities);
    }, [allSubtitles, props.subtitlesLanguage, props.interfaceLanguage]);

    const selectedSubtitlesLanguage = React.useMemo(() => {
        return typeof props.selectedSubtitlesTrackId === 'string' ?
            subtitlesTracks
                .reduce((selectedSubtitlesLanguage, { id, lang }) => {
                    if (id === props.selectedSubtitlesTrackId) {
                        return lang;
                    }

                    return selectedSubtitlesLanguage;
                }, null)
            :
            typeof props.selectedExtraSubtitlesTrackId === 'string' ?
                extraSubtitlesTracks
                    .reduce((selectedSubtitlesLanguage, { id, lang }) => {
                        if (id === props.selectedExtraSubtitlesTrackId) {
                            return lang;
                        }

                        return selectedSubtitlesLanguage;
                    }, null)
                :
                null;
    }, [subtitlesTracks, extraSubtitlesTracks, props.selectedSubtitlesTrackId, props.selectedExtraSubtitlesTrackId]);
    const loadState = props.extraSubtitlesLoadState;
    const loadingTrack = loadState && extraSubtitlesTracks.find(({ id }) => id === loadState.id);
    const variantsLanguage = loadingTrack?.lang ?? selectedSubtitlesLanguage;
    const subtitlesTracksForLanguage = React.useMemo(() => {
        const tracks = allSubtitles.filter(({ lang }) => lang === variantsLanguage);
        return sortSubtitleVariants(tracks);
    }, [allSubtitles, variantsLanguage]);
    const onMouseDown = React.useCallback((event) => {
        event.nativeEvent.subtitlesMenuClosePrevented = true;
    }, []);
    const subtitlesLanguageOnClick = React.useCallback((event) => {
        const language = event.currentTarget.dataset.lang;
        if (!language) {
            const disable = onSubtitlesTrackSelected ?? onExtraSubtitlesTrackSelected;
            disable?.(null);
            return;
        }
        if (language === variantsLanguage) return;

        const tracks = allSubtitles.filter(({ lang }) => lang === language);
        // Returning to the currently playing language cancels a pending switch
        // without discarding the variant the viewer already picked.
        const activeTrack = language === selectedSubtitlesLanguage && tracks.find((track) => track.embedded ?
            track.id === props.selectedSubtitlesTrackId : track.id === props.selectedExtraSubtitlesTrackId);
        const track = activeTrack || sortSubtitleVariants(tracks)[0];
        if (track?.embedded) onSubtitlesTrackSelected?.(track);
        else if (track) onExtraSubtitlesTrackSelected?.(track);
    }, [allSubtitles, variantsLanguage, selectedSubtitlesLanguage, props.selectedSubtitlesTrackId, props.selectedExtraSubtitlesTrackId, onSubtitlesTrackSelected, onExtraSubtitlesTrackSelected]);
    const subtitlesTrackOnSelect = React.useCallback((track) => {
        if (track.embedded) {
            if (typeof onSubtitlesTrackSelected === 'function') {
                onSubtitlesTrackSelected(track);
            }
        } else {
            if (typeof onExtraSubtitlesTrackSelected === 'function') {
                onExtraSubtitlesTrackSelected(track);
            }
        }
    }, [onSubtitlesTrackSelected, onExtraSubtitlesTrackSelected]);
    const onSubtitlesDelayChanged = React.useCallback((value) => {
        if (typeof props.selectedExtraSubtitlesTrackId === 'string') {
            if (props.extraSubtitlesDelay !== null && !isNaN(props.extraSubtitlesDelay)) {
                if (typeof onExtraSubtitlesDelayChanged === 'function') {
                    const delay = Math.round(value * 1000);
                    onExtraSubtitlesDelayChanged(snapSubtitleDelay(delay, delay - props.extraSubtitlesDelay));
                }
            }
        }
    }, [props.selectedExtraSubtitlesTrackId, props.extraSubtitlesDelay, onExtraSubtitlesDelayChanged]);
    const changeSubtitlesSize = React.useCallback((value) => {
        if (typeof props.selectedSubtitlesTrackId === 'string') {
            if (props.subtitlesSize !== null && !isNaN(props.subtitlesSize)) {
                if (typeof onSubtitlesSizeChanged === 'function') {
                    onSubtitlesSizeChanged(value);
                }
            }
        } else if (typeof props.selectedExtraSubtitlesTrackId === 'string') {
            if (props.extraSubtitlesSize !== null && !isNaN(props.extraSubtitlesSize)) {
                if (typeof onExtraSubtitlesSizeChanged === 'function') {
                    onExtraSubtitlesSizeChanged(value);
                }
            }
        }
    }, [props.selectedSubtitlesTrackId, props.selectedExtraSubtitlesTrackId, props.subtitlesSize, props.extraSubtitlesSize, onSubtitlesSizeChanged, onExtraSubtitlesSizeChanged]);
    const changeSubtitlesOffset = React.useCallback((value) => {
        if (typeof props.selectedSubtitlesTrackId === 'string') {
            if (props.subtitlesOffset !== null && !isNaN(props.subtitlesOffset)) {
                if (typeof onSubtitlesOffsetChanged === 'function') {
                    onSubtitlesOffsetChanged(value);
                }
            }
        } else if (typeof props.selectedExtraSubtitlesTrackId === 'string') {
            if (props.extraSubtitlesOffset !== null && !isNaN(props.extraSubtitlesOffset)) {
                if (typeof onExtraSubtitlesOffsetChanged === 'function') {
                    onExtraSubtitlesOffsetChanged(value);
                }
            }
        }
    }, [props.selectedSubtitlesTrackId, props.selectedExtraSubtitlesTrackId, props.subtitlesOffset, props.extraSubtitlesOffset, onSubtitlesOffsetChanged, onExtraSubtitlesOffsetChanged]);
    const reason = loadState?.reason;
    const loadMessage = loadState?.status === 'loading' ?
        ('Loading subtitles…') :
        reason === 'timeout' ? ('Subtitle loading timed out.') :
            reason === 'too-large' ? ('Subtitle file exceeds the 2 MiB limit.') :
                reason === 'unsupported' ? ('This browser cannot load subtitles safely.') :
                    ('Could not load subtitles.');
    return (
        <div ref={ref} className={classnames(props.className, styles['subtitles-menu-container'])} onMouseDown={onMouseDown} dir={'ltr'}>
            <div className={styles['languages-container']}>
                {loadState && <div className={styles['load-status']} role={'status'} aria-live={'polite'}>
                    <span>{loadMessage} {loadState.previousActive ? ('Previous subtitles remain active.') : ''}</span>
                    {loadState.status === 'failed' && <button type={'button'} className={styles['retry-button']} onClick={props.onRetryExtraSubtitles}
                        aria-label={'Retry loading subtitles'}>
                        {t('REMOTE_RETRY')}
                    </button>}
                </div>}
                <div className={styles['languages-header']}>{ t('PLAYER_SUBTITLES_LANGUAGES') }</div>
                {props.onLocalSubtitleFileSelected && <div className={styles['local-file']}>
                    <input ref={fileInput} type={'file'} accept={'.srt,.vtt,application/x-subrip,text/vtt'}
                        aria-label={t('PLAYER_CHOOSE_SUBTITLE_FILE', { defaultValue: 'Choose subtitle file' })} tabIndex={-1} hidden onChange={onLocalFileChanged} />
                    <button type={'button'} onClick={onChooseLocalFile}>{t('PLAYER_CHOOSE_SUBTITLE_FILE', { defaultValue: 'Choose subtitle file' })}</button>
                    <p>{t('PLAYER_LOCAL_SUBTITLE_FILE_HELP', { defaultValue: 'SRT or WebVTT · up to 2 MiB. The file stays on this device.' })}</p>
                    {allSubtitles.length === 0 && <p>{t('PLAYER_NO_SUPPLIED_SUBTITLE_TRACKS', { defaultValue: 'No subtitle tracks were supplied with this source.' })}</p>}
                </div>}
                <div className={styles['languages-list']}>
                    <Button role={'button'} aria-pressed={selectedSubtitlesLanguage === null} title={t('OFF')} className={classnames(styles['language-option'], { 'selected': selectedSubtitlesLanguage === null })} onClick={subtitlesLanguageOnClick}>
                        <div className={styles['language-label']}>{ t('OFF') }</div>
                        {
                            selectedSubtitlesLanguage === null ?
                                <div className={styles['icon']} />
                                :
                                null
                        }
                    </Button>
                    {subtitlesLanguages.map((lang, index) => (
                        <Button role={'button'} key={index} title={languages.label(lang)} className={classnames(styles['language-option'], { 'selected': selectedSubtitlesLanguage === lang })} data-lang={lang} aria-pressed={selectedSubtitlesLanguage === lang} onClick={subtitlesLanguageOnClick}>
                            <div className={styles['language-label']} dir={'auto'}>
                                {
                                    lang === 'local' ? t('LOCAL') : languages.label(lang)
                                }
                            </div>
                            {
                                selectedSubtitlesLanguage === lang ?
                                    <div className={styles['icon']} />
                                    :
                                    null
                            }
                        </Button>
                    ))}
                </div>
            </div>
            <div className={styles['variants-container']}>
                <div className={styles['variants-header']}>{ t('PLAYER_SUBTITLES_VARIANTS') }</div>
                {
                    subtitlesTracksForLanguage.length > 0 ?
                        <div className={styles['variants-list']}>
                            {subtitlesTracksForLanguage.map((track) => (
                                <SubtitleVariant
                                    key={`${track.embedded ? 'embedded' : 'external'}:${track.id}`}
                                    track={track}
                                    selected={(track.embedded ? props.selectedSubtitlesTrackId : props.selectedExtraSubtitlesTrackId) === track.id}
                                    onSelect={subtitlesTrackOnSelect}
                                />
                            ))}
                        </div>
                        :
                        <div className={styles['no-variants-container']}>
                            <div className={styles['no-variants-label']}>
                                { t('PLAYER_SUBTITLES_DISABLED') }
                            </div>
                        </div>
                }
            </div>
            <div className={styles['subtitles-settings-container']}>
                <div className={styles['settings-header']}>{t('PLAYER_SUBTITLES_SETTINGS')}</div>
                <SubtitlePreview session={props.playbackSession} time={props.playbackTime} trackId={props.selectedExtraSubtitlesTrackId} delay={props.extraSubtitlesDelay} onDelay={onExtraSubtitlesDelayChanged || (() => undefined)} />
                <div className={styles['settings-list']}>
                    <Stepper
                        accelerate
                        className={styles['stepper']}
                        label={'DELAY'}
                        value={props.extraSubtitlesDelay / 1000}
                        unit={'s'}
                        step={SUBTITLES_DELAY_STEP_MS / 1000}
                        disabled={props.extraSubtitlesDelay === null}
                        onChange={onSubtitlesDelayChanged}
                    />
                    <Stepper
                        className={styles['stepper']}
                        label={'SIZE'}
                        value={props.selectedSubtitlesTrackId ? props.subtitlesSize : props.selectedExtraSubtitlesTrackId ? props.extraSubtitlesSize : null}
                        unit={'%'}
                        step={25}
                        min={SUBTITLES_SIZES[0]}
                        max={SUBTITLES_SIZES[SUBTITLES_SIZES.length - 1]}
                        disabled={props.assSubtitlesStylingActive || (props.selectedSubtitlesTrackId && props.subtitlesSize === null) || (props.selectedExtraSubtitlesTrackId && props.extraSubtitlesSize === null)}
                        onChange={changeSubtitlesSize}
                    />
                    <Stepper
                        className={styles['stepper']}
                        label={'PLAYER_SUBTITLES_VERTICAL_POSITION'}
                        value={props.selectedSubtitlesTrackId ? props.subtitlesOffset : props.selectedExtraSubtitlesTrackId ? props.extraSubtitlesOffset : null}
                        unit={'%'}
                        step={1}
                        min={0}
                        max={100}
                        disabled={props.assSubtitlesStylingActive || (props.selectedSubtitlesTrackId && props.subtitlesOffset === null) || (props.selectedExtraSubtitlesTrackId && props.extraSubtitlesOffset === null)}
                        onChange={changeSubtitlesOffset}
                    />
                </div>
            </div>
        </div>
    );
}));

SubtitlesMenu.displayName = 'SubtitlesMenu';

SubtitlesMenu.propTypes = {
    extraSubtitlesLoadState: PropTypes.shape({ id: PropTypes.string, requestId: PropTypes.number, status: PropTypes.string, reason: PropTypes.string, previousActive: PropTypes.bool }),
    onRetryExtraSubtitles: PropTypes.func,
    onLocalSubtitleFileSelected: PropTypes.func,
    playbackSession: PropTypes.object,
    playbackTime: PropTypes.number,
    className: PropTypes.string,
    subtitlesLanguage: PropTypes.string,
    interfaceLanguage: PropTypes.string,
    subtitlesTracks: PropTypes.arrayOf(PropTypes.shape({
        id: PropTypes.string.isRequired,
        lang: PropTypes.string.isRequired,
        origin: PropTypes.string.isRequired,
        ass: PropTypes.bool
    })),
    selectedSubtitlesTrackId: PropTypes.string,
    subtitlesOffset: PropTypes.number,
    subtitlesSize: PropTypes.number,
    extraSubtitlesTracks: PropTypes.arrayOf(PropTypes.shape({
        id: PropTypes.string.isRequired,
        lang: PropTypes.string.isRequired,
        origin: PropTypes.string.isRequired,
        label: PropTypes.string,
        url: PropTypes.string,
        embedded: PropTypes.bool,
        local: PropTypes.bool,
        exclusive: PropTypes.bool,
        ass: PropTypes.bool
    })),
    selectedExtraSubtitlesTrackId: PropTypes.string,
    extraSubtitlesOffset: PropTypes.number,
    extraSubtitlesDelay: PropTypes.number,
    extraSubtitlesSize: PropTypes.number,
    assSubtitlesStylingActive: PropTypes.bool,
    onSubtitlesTrackSelected: PropTypes.func,
    onExtraSubtitlesTrackSelected: PropTypes.func,
    onSubtitlesOffsetChanged: PropTypes.func,
    onSubtitlesSizeChanged: PropTypes.func,
    onExtraSubtitlesOffsetChanged: PropTypes.func,
    onExtraSubtitlesDelayChanged: PropTypes.func,
    onExtraSubtitlesSizeChanged: PropTypes.func
};

module.exports = SubtitlesMenu;
