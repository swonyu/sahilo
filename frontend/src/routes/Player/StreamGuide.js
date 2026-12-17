// Streamio Player additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const { workspaceUiCopy } = require('stremio/common/workspaceUiCopy');
const PropTypes = require('prop-types');
const { useTranslation } = require('react-i18next');
const Modal = require('stremio/router/Modal');
const { QUALITY_CHOICES, getSourceResolutionLabel } = require('./playbackPolicy');
const { readSourceQualityHint } = require('../MetaDetails/StreamsList/streamListState');
const styles = require('./StreamGuide.less');

const Flow = ({ label, steps }) => <section className={styles['flow']} aria-label={label}>
    <h3>{label}</h3><ol>{steps.map(([title, detail]) => <li key={title}><strong>{title}</strong><span>{detail}</span></li>)}</ol>
</section>;
Flow.propTypes = { label: PropTypes.string.isRequired, steps: PropTypes.array.isRequired };

const StreamGuide = ({ quality, format, pathKind, warning, videoId, preferenceKey = null, audioTrack, sound, soundHelpRequested = false, onRestoreSound, onChooseAudio, onChooseSource, onContinue, onClose, onChoose }) => {
    const { t, i18n } = useTranslation('streamioSources');
    const copy = workspaceUiCopy(i18n.language);
    const blocked = quality.level === 'above4k';
    const torbox = pathKind === 'torbox';
    const [decoded, setDecoded] = React.useState(null);
    React.useEffect(() => {
        const media = document.querySelector('video');
        const read = () => setDecoded(media?.videoWidth ? media.videoWidth + ' × ' + media.videoHeight : null);
        read(); media?.addEventListener('resize', read);
        return () => media?.removeEventListener('resize', read);
    }, []);
    const available = readSourceQualityHint({ getItem: (key) => sessionStorage.getItem(key) }, preferenceKey, videoId);
    const chips = [format.video, quality.dolbyVision && 'Dolby Vision', quality.hdr && 'HDR', format.audio, quality.size].filter(Boolean);
    return <Modal dir={copy.direction} className={styles['backdrop']} autoFocus returnFocus role={'dialog'} aria-modal={'true'} aria-labelledby={'stream-guide-title'}
        onKeyDown={(event) => { event.stopPropagation(); if (event.key === 'Escape') onClose(); }}>
        <div className={styles['panel']}>
            <header><div><p className={styles['eyebrow']}>SAHILO</p><h2 id={'stream-guide-title'}>{blocked ? copy.chooseUpTo4K : warning ? copy.play4KQuestion : copy.nowPlaying}</h2></div>
                <button type={'button'} className={styles['close']} aria-label={warning ? copy.chooseStream : copy.closeDetails} onClick={onClose}>×</button></header>
            <div className={styles['source']}><strong>{blocked ? copy.above4K : getSourceResolutionLabel(format) || copy.qualityUnknown}</strong>
                <span>{format.resolution === 2160 ? `${getSourceResolutionLabel(format, false)} · ` : ''}{copy.sourceLabel}{decoded ? ' · ' + copy.decoded(decoded) : ''}</span></div>
            {chips.length ? <div className={styles['chips']}>{chips.map((chip) => <span key={chip}>{chip}</span>)}</div> : null}
            {audioTrack ? <p className={styles['note']}>{copy.audioTrack(audioTrack)}</p> : null}
            {sound ? <details className={styles['sound-help']} open={soundHelpRequested || undefined}>
                <summary>{t('soundTitle')}</summary>
                <p>{t('soundCheckOutput')}</p>
                {sound.canRestoreVolume ? <p>{sound.muted ? t('soundMuted') : t('soundZero')}</p> : null}
                <div className={styles['sound-actions']}>
                    {sound.canRestoreVolume ? <button type={'button'} onClick={onRestoreSound}>{sound.zeroVolume ? t('soundRestore') : t('soundUnmute')}</button> : null}
                    {sound.trackCount > 1 ? <button type={'button'} onClick={onChooseAudio}>{t('soundChooseTrack')}</button> : null}
                    <button type={'button'} onClick={onChooseSource}>{t('soundChooseSource')}</button>
                </div>
                <p className={styles['note']}>{sound.trackCount === 0 ? t('soundNoTracks') + ' ' : ''}{t('soundAdvice')}</p>
            </details> : null}
            {quality.level !== 'standard' ? <p className={styles['warning']}>{blocked ? copy.above4KWarning : copy.data4KWarning}</p> : null}
            <section className={styles['quality-section']}><div className={styles['quality-heading']}><h3>{copy.chooseQuality}</h3><span>{copy.qualityOrder}</span></div>
                <div className={styles['quality-grid']}>{QUALITY_CHOICES.map(([resolution, label]) => <button type={'button'} key={resolution}
                    className={resolution === format.resolution ? styles['current-quality'] : ''}
                    aria-label={copy.findQuality(resolution)} onClick={() => onChoose(resolution)}>
                    <strong>{label}</strong><span>{resolution === format.resolution ? getSourceResolutionLabel(format, false) : `${resolution}p`}</span><small>{resolution === format.resolution ? copy.currentSource : available.includes(resolution) ? copy.found : copy.checkSources}</small>
                </button>)}</div>
                <p className={styles['note']}>{copy.qualityNote}</p>
            </section>
            <details className={styles['site-path']}><summary>{copy.pathSupport}</summary>
                <Flow label={copy.findSource} steps={torbox ? [[copy.player, copy.selectSource], ['Torrentio', copy.resolveLink], ['TorBox', copy.checkAvailability]]
                    : [[copy.player, copy.selectSource], [copy.addon, copy.findLink], [copy.provider, copy.serveFile]]} />
                <Flow label={copy.videoDelivery} steps={torbox ? [[copy.peers, copy.uncached], ['TorBox CDN', copy.httpsVideo], [copy.device, copy.decodeScreen]]
                    : [[copy.httpsProvider, copy.readyVideo], [copy.device, copy.decodeMedia], [copy.screen, copy.display]]} />
                <p className={styles['note']}>{copy.routeNote}</p>
                <Flow label={copy.websiteLogin} steps={[[copy.device, copy.display], [copy.gateway, copy.accountsApp]]} />
                <p className={styles['note']}>{copy.hostNote}</p>
            </details>
            {warning ? <footer><button type={'button'} onClick={() => onChoose(1080)}>{copy.choose1080}</button>{!blocked ? <button type={'button'} className={styles['primary']} onClick={onContinue}>{copy.play4K}</button> : null}</footer> : null}
        </div>
    </Modal>;
};
StreamGuide.propTypes = { quality: PropTypes.object.isRequired, format: PropTypes.object.isRequired, pathKind: PropTypes.string.isRequired,
    warning: PropTypes.bool.isRequired, videoId: PropTypes.string, preferenceKey: PropTypes.string, audioTrack: PropTypes.string,
    sound: PropTypes.shape({ muted: PropTypes.bool, zeroVolume: PropTypes.bool, canRestoreVolume: PropTypes.bool, trackCount: PropTypes.number }),
    soundHelpRequested: PropTypes.bool,
    onRestoreSound: PropTypes.func, onChooseAudio: PropTypes.func, onChooseSource: PropTypes.func,
    onContinue: PropTypes.func.isRequired, onClose: PropTypes.func.isRequired, onChoose: PropTypes.func.isRequired };
module.exports = StreamGuide;
