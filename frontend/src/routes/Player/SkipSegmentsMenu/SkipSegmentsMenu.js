// Streamio playback additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const PropTypes = require('prop-types');
const FocusLock = require('react-focus-lock').default;
const { parseSkipTime, formatSkipTime, validateSkipRanges } = require('../skipSegments');
const styles = require('./styles');
const { workspaceUiCopy } = require('stremio/common/workspaceUiCopy');
const copy = workspaceUiCopy('en');
const fields = [['introStart', copy.skipSegmentsIntroStart], ['introEnd', copy.skipSegmentsIntroEnd], ['outroStart', copy.skipSegmentsOutroStart], ['outroEnd', copy.skipSegmentsOutroEnd]];
const SkipSegmentsMenu = ({ saved, providerIntro, duration, currentTime, title, onSave, onClose }) => {
    const initial = saved ?? { intro: null, outro: null };
    const [values, setValues] = React.useState(() => ({ introStart: formatSkipTime(initial.intro?.startMs), introEnd: formatSkipTime(initial.intro?.endMs),
        outroStart: formatSkipTime(initial.outro?.startMs), outroEnd: formatSkipTime(initial.outro?.endMs) }));
    const [status, setStatus] = React.useState('');
    const [error, setError] = React.useState('');
    const titleId = React.useId();
    const helpId = React.useId();
    const validDuration = Number.isFinite(duration) && duration > 0;
    const change = (field, value) => { setValues((previous) => ({ ...previous, [field]: value })); setStatus(''); setError(''); };
    const save = (event) => {
        event.preventDefault();
        const range = (start, end) => values[start].trim() === '' && values[end].trim() === '' ? null
            : { startMs: parseSkipTime(values[start]), endMs: parseSkipTime(values[end]) };
        const ranges = validateSkipRanges({ intro: range('introStart', 'introEnd'), outro: range('outroStart', 'outroEnd') }, duration);
        if (!ranges) { setError(copy.skipSegmentsInvalid); return; }
        if (!onSave(ranges)) { setError(copy.skipSegmentsSaveFailed); return; }
        setError(''); setStatus(copy.skipSegmentsSaved);
    };
    const clear = () => {
        if (!onSave({ intro: null, outro: null })) { setError(copy.skipSegmentsClearFailed); return; }
        setValues({ introStart: '', introEnd: '', outroStart: '', outroEnd: '' });
        setError(''); setStatus(copy.skipSegmentsCleared);
    };
    return <FocusLock className={styles['layer']} autoFocus={true} returnFocus={{ preventScroll: true }}>
        <div className={styles['backdrop']} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
            <section className={styles['panel']} role={'dialog'} aria-modal={true} aria-labelledby={titleId} aria-describedby={helpId}
                onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === 'Escape') { event.preventDefault(); onClose(); }
                }}>
                <div className={styles['header']}>
                    <h2 id={titleId}>{copy.skipSegmentsTitle}</h2>
                    <button type={'button'} aria-label={copy.skipSegmentsCloseLabel} onClick={onClose}>{copy.skipSegmentsClose}</button>
                </div>
                <p className={styles['title']}>{title}</p>
                <p id={helpId}>{copy.skipSegmentsScopeHelp}</p>
                {providerIntro && <p>{copy.skipSegmentsProviderIntro(formatSkipTime(providerIntro.startMs), formatSkipTime(providerIntro.endMs))}</p>}
                <p>{copy.skipSegmentsManualHelp}</p>
                <p>{copy.skipSegmentsFormatHelp}</p>
                {!validDuration ? <p role={'status'}>{copy.skipSegmentsUnavailable}</p> :
                    <p>{copy.skipSegmentsVideoLength} {formatSkipTime(duration)}</p>}
                <form onSubmit={save}>
                    <div className={styles['fields']}>
                        {fields.map(([field, label]) => <div key={field} className={styles['field']}>
                            <label htmlFor={`${titleId}-${field}`}>{label}</label>
                            <div className={styles['input-row']}>
                                <input id={`${titleId}-${field}`} type={'text'} inputMode={'decimal'} value={values[field]} aria-label={label} placeholder={'mm:ss'}
                                    disabled={!validDuration} onChange={(event) => change(field, event.target.value)} />
                                <button type={'button'} disabled={!validDuration || !Number.isFinite(currentTime)}
                                    aria-label={copy.skipSegmentsUseCurrentFor(label)} onClick={() => change(field, formatSkipTime(currentTime))}>{copy.skipSegmentsUseCurrent}</button>
                            </div>
                        </div>)}
                    </div>
                    <button type={'button'} className={styles['video-end']} disabled={!validDuration}
                        onClick={() => change('outroEnd', formatSkipTime(duration))}>{copy.skipSegmentsUseVideoEnd}</button>
                    <p>{copy.skipSegmentsEndpointHelp}</p>
                    {error && <p role={'alert'} className={styles['error']}>{error}</p>}
                    <p role={'status'}>{status}</p>
                    <div className={styles['actions']}>
                        <button type={'submit'} disabled={!validDuration}>{copy.skipSegmentsSave}</button>
                        <button type={'button'} disabled={!validDuration} onClick={clear}>{copy.skipSegmentsClear}</button>
                    </div>
                </form>
            </section>
        </div>
    </FocusLock>;
};
SkipSegmentsMenu.propTypes = { saved: PropTypes.object, providerIntro: PropTypes.object, duration: PropTypes.number,
    currentTime: PropTypes.number, title: PropTypes.string, onSave: PropTypes.func.isRequired, onClose: PropTypes.func.isRequired };
module.exports = SkipSegmentsMenu;
