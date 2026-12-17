// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const featureCopy = require('../../translations/readingDiscovery.en.json').subtitleLinePreview;
const React = require('react');
const PropTypes = require('prop-types');
const { subscribe, alignDelay } = require('./subtitlePreviewModel');
const styles = require('./SubtitlesMenu/styles');
const SubtitlePreview = ({ time, trackId, delay, onDelay, session }) => {
    const [cue, setCue] = React.useState(null);
    const [chosen, setChosen] = React.useState(null);
    const [message, setMessage] = React.useState('');
    React.useEffect(() => { setCue(null); setChosen(null); setMessage(''); return subscribe((value) => setCue(value)); }, [trackId, session]);
    return <section className={styles['cue-preview']} aria-label={'Subtitle preview and spoken-line timing'}>
        <h3>{featureCopy.previewMatchASpokenLine}</h3>
        <p dir={'auto'} lang={cue && /[\u0600-\u06ff]/u.test(cue.text) ? 'ar' : undefined}>{cue?.text || 'Play a moment with subtitles to preview the actual text here.'}</p>
        <button type={'button'} disabled={!cue || !Number.isFinite(cue.start)} onClick={() => { setChosen(cue); setMessage('Now play or seek to the moment this line is spoken, then match it below.'); }}>{featureCopy.useThisLine}</button>
        {chosen && <p dir={'auto'}>{chosen.text}</p>}
        <button type={'button'} disabled={!chosen || !trackId || !Number.isFinite(time) || !Number.isFinite(delay)} onClick={() => {
            const value = alignDelay(time, chosen?.start); if (value === null) return;
            onDelay(value); setMessage(`Timing adjusted to ${(value / 1000).toFixed(1)} seconds. Use the delay control to refine it.`);
        }}>{featureCopy.thisLineIsSpokenNow}</button>
        {!trackId && <p>{featureCopy.selectAnExternalSubtitleTrackTo}</p>}
        {message && <p role={'status'}>{message}</p>}
    </section>;
};
SubtitlePreview.propTypes = { session: PropTypes.object, time: PropTypes.number, trackId: PropTypes.string, delay: PropTypes.number, onDelay: PropTypes.func.isRequired };
module.exports = SubtitlePreview;
