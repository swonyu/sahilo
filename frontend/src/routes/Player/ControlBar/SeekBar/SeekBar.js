// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const ReactDOM = require('react-dom');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const debounce = require('lodash.debounce');
const { useTranslation } = require('react-i18next');
const { default: useRouteFocused } = require('stremio/common/useRouteFocused');
const { useBinaryState } = require('stremio/common');
const { getInterfaceScale } = require('stremio/common/interfaceScale');
const { Slider } = require('stremio/components');
const ControlButton = require('../ControlButton');
const formatTime = require('./formatTime');
const styles = require('./styles');

const formatSpokenTime = (milliseconds) => {
    const seconds = Math.floor(milliseconds / 1000);
    const parts = [
        [Math.floor(seconds / 3600), 'hour'],
        [Math.floor(seconds / 60) % 60, 'minute'],
        [seconds % 60, 'second'],
    ];
    return parts.filter(([amount]) => amount > 0)
        .map(([amount, unit]) => `${amount} ${unit}${amount === 1 ? '' : 's'}`).join(', ') || '0 seconds';
};

const formatLiveDelay = (delay) => `−${formatTime(Math.max(0, delay)).replace(/^00:/, '').replace(/^0(?=\d:)/, '')}`;

// Preserve the complete timestamp while allowing the compact cells to wrap at hours.
const formatVisibleTime = (value, prefix = '') => {
    const label = `${prefix}${formatTime(value)}`;
    const separator = label.indexOf(':');
    return separator < 0 ? label : <>{label.slice(0, separator + 1)}<wbr />{label.slice(separator + 1)}</>;
};

const SeekBar = ({ className, time, duration, buffered, onSeekRequested, onScrub, onPlayRequested, playbackSpeed, live, liveTiming, seekable, paused, buffering }) => {
    const { t } = useTranslation();
    const minimum = live && seekable ? liveTiming?.start : 0;
    const maximum = live ? seekable ? liveTiming?.end : 100 : duration;
    const disabled = !seekable || !Number.isFinite(time) || !Number.isFinite(minimum) ||
        !Number.isFinite(maximum - minimum) || maximum <= minimum;
    const tolerance = Number.isFinite(liveTiming?.tolerance) ? liveTiming.tolerance : 0;
    const routeFocused = useRouteFocused();
    const sliderRef = React.useRef(null);
    const [seekTime, setSeekTime] = React.useState(null);
    const [hover, setHover] = React.useState(null);
    const displayedTime = seekTime !== null ? seekTime : time;
    const behindLive = live && !disabled && maximum - displayedTime > tolerance;
    const currentTime = live && !behindLive ? maximum : displayedTime;

    const [remainingTimeMode,,, toggleRemainingTimeMode] = useBinaryState(false);
    const canShowRemainingTime = Number.isFinite(duration) && duration > 0 && Number.isFinite(currentTime);
    const timeLeft = canShowRemainingTime ? Math.max(0, duration - currentTime) : null;
    const scaledTimeLeft = timeLeft !== null && playbackSpeed > 0 ? timeLeft / playbackSpeed : timeLeft;
    const remainingTime = Number.isFinite(scaledTimeLeft) && Number.isFinite(playbackSpeed) ? scaledTimeLeft : timeLeft;
    const showRemaining = remainingTimeMode && canShowRemainingTime;
    const timeLabel = showRemaining
        ? t('PLAYER_TIME_LEFT', { defaultValue: '{{time}} remaining', time: formatSpokenTime(remainingTime) })
        : Number.isFinite(duration) ? t('PLAYER_TOTAL_TIME', { defaultValue: '{{time}} total', time: formatSpokenTime(duration) }) : undefined;
    const formatSeekValue = (value) => {
        if (disabled) return t('PLAYER_SEEK_UNAVAILABLE', { defaultValue: 'Seeking unavailable' });
        if (!live) return formatSpokenTime(value);

        const delay = maximum - value;
        return delay <= tolerance
            ? t('PLAYER_LIVE')
            : t('PLAYER_SEEK_BEHIND_LIVE', { defaultValue: '{{time}} behind live', time: formatSpokenTime(delay) });
    };
    const resetTimeDebounced = React.useMemo(() => debounce(() => {
        setSeekTime(null);
    }, 1500), []);
    const onSlide = React.useCallback((time) => {
        onScrub?.();
        resetTimeDebounced.cancel();
        setHover(null);
        setSeekTime(time);
    }, [onScrub, resetTimeDebounced]);
    const onMouseMove = React.useCallback((event) => {
        if (disabled || sliderRef.current === null) {
            return;
        }

        const { x, y, width } = sliderRef.current.getBoundingClientRect();
        if (!Number.isFinite(width) || width <= 0) return;
        const position = Math.min(Math.max((event.clientX - x) / width, 0), 1);
        const scale = getInterfaceScale();
        setHover({ time: minimum + position * (maximum - minimum), x: (x + position * width) / scale, y: y / scale });
    }, [disabled, minimum, maximum]);
    const onMouseLeave = React.useCallback(() => {
        setHover(null);
    }, []);
    const onComplete = React.useCallback((time) => {
        resetTimeDebounced();
        setSeekTime(time);
        if (typeof onSeekRequested === 'function') {
            onSeekRequested(time);
        }
    }, [onSeekRequested, resetTimeDebounced]);
    const goLive = () => {
        if (disabled) return;
        onComplete(maximum);
        if (typeof onPlayRequested === 'function') onPlayRequested();
    };
    React.useLayoutEffect(() => {
        if (!routeFocused || disabled) {
            resetTimeDebounced.cancel();
            setSeekTime(null);
            setHover(null);
        }
    }, [routeFocused, disabled, resetTimeDebounced]);
    React.useEffect(() => {
        return () => {
            resetTimeDebounced.cancel();
        };
    }, [resetTimeDebounced]);
    return (
        <div className={classnames(className, styles['seek-bar-container'], { 'active': seekTime !== null })}>
            <div className={styles['label']}>
                {
                    live ?
                        behindLive ? <span className={styles['live-delay']}>{formatLiveDelay(maximum - displayedTime)}</span> :
                            <div className={classnames(styles['live-badge-layer'], { [styles['at-live']]: paused === false && !buffering })}>
                                <div className={styles['live-badge-label']}>{t('PLAYER_LIVE')}</div>
                            </div>
                        :
                        formatVisibleTime(currentTime)
                }
            </div>
            <div ref={sliderRef} className={styles['slider-wrapper']} onMouseMove={onMouseMove} onMouseLeave={onMouseLeave}>
                <Slider
                    className={classnames(styles['slider'], { 'active': seekTime !== null, [styles['live-slider']]: live })}
                    value={disabled ? live ? maximum : 0 : displayedTime}
                    ariaLabel={t('PLAYER_SEEK', { defaultValue: 'Seek' })}
                    formatValueText={formatSeekValue}
                    keyboardStep={5000}
                    buffered={
                        live ?
                            null
                            :
                            buffered
                    }
                    minimumValue={minimum}
                    maximumValue={maximum}
                    disabled={disabled}
                    onSlide={onSlide}
                    onComplete={onComplete}
                />
                {
                    hover !== null && seekTime === null && !disabled ?
                        ReactDOM.createPortal(
                            <div className={styles['seek-tooltip']} style={{ left: `${hover.x}px`, top: `${hover.y}px` }}>
                                {live ? maximum - hover.time <= tolerance ? t('PLAYER_LIVE') : formatLiveDelay(maximum - hover.time) : formatTime(hover.time)}
                            </div>,
                            document.body
                        )
                        :
                        null
                }
            </div>
            {live ?
                <div className={styles['live-action']}>
                    {!disabled && (behindLive || paused) && (
                        <ControlButton className={styles['go-live']} label={t('PLAYER_GO_LIVE', { defaultValue: 'Go live' })} onClick={goLive}>
                            {t('PLAYER_GO_LIVE', { defaultValue: 'Go live' })}
                        </ControlButton>
                    )}
                </div>
                : <ControlButton className={styles['time-mode']}
                    label={t('PLAYER_REMAINING_TIME', { defaultValue: 'Remaining time' })}
                    aria-pressed={showRemaining} aria-description={timeLabel}
                    disabled={!canShowRemainingTime} onClick={toggleRemainingTimeMode}>
                    <span className={styles['label']}>
                        {formatVisibleTime(showRemaining ? remainingTime : duration, showRemaining ? '−' : '')}
                    </span>
                </ControlButton>}
        </div>
    );
};

SeekBar.propTypes = {
    className: PropTypes.string,
    time: PropTypes.number,
    duration: PropTypes.number,
    buffered: PropTypes.number,
    onSeekRequested: PropTypes.func,
    onScrub: PropTypes.func,
    onPlayRequested: PropTypes.func,
    playbackSpeed: PropTypes.number,
    live: PropTypes.bool,
    liveTiming: PropTypes.shape({ start: PropTypes.number, end: PropTypes.number, tolerance: PropTypes.number }),
    seekable: PropTypes.bool,
    paused: PropTypes.bool,
    buffering: PropTypes.bool
};

module.exports = SeekBar;
