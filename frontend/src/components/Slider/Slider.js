// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: useRouteFocused } = require('stremio/common/useRouteFocused');
const useAnimationFrame = require('stremio/common/useAnimationFrame');
const useLiveRef = require('stremio/common/useLiveRef');
const styles = require('./styles');

const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));

const keyboardSteps = new Map([
    ['ArrowRight', 1], ['ArrowUp', 1], ['ArrowLeft', -1], ['ArrowDown', -1],
    ['PageUp', 10], ['PageDown', -10],
]);

const Slider = ({
    className, value, buffered, minimumValue = 0, maximumValue = 100, disabled, onSlide, onComplete,
    audioBoost, stepValue, ariaLabel, formatValueText, keyboardStep
}) => {
    const minimum = Number.isFinite(minimumValue) ? minimumValue : 0;
    const maximum = Number.isFinite(maximumValue) ? maximumValue : minimum;
    const range = maximum - minimum;
    const validRange = Number.isFinite(minimumValue) && Number.isFinite(maximumValue) && Number.isFinite(range) && range > 0;
    const sliderDisabled = disabled || !validRange || !Number.isFinite(value);
    const currentValue = validRange && Number.isFinite(value) ? clamp(value, minimum, maximum) : minimum;
    const bufferedValue = validRange && Number.isFinite(buffered) ? clamp(buffered, minimum, maximum) : minimum;
    const minimumValueRef = useLiveRef(minimum);
    const maximumValueRef = useLiveRef(maximum);
    const step = Number.isFinite(stepValue) && stepValue > 0 ? stepValue : null;
    const stepValueRef = useLiveRef(step);
    const valueRef = useLiveRef(currentValue);
    const onSlideRef = useLiveRef(onSlide);
    const onCompleteRef = useLiveRef(onComplete);
    const sliderContainerRef = React.useRef(null);
    const routeFocused = useRouteFocused();
    const [requestThumbAnimation, cancelThumbAnimation] = useAnimationFrame();
    const calculateValueForMouseX = React.useCallback((mouseX) => {
        if (sliderContainerRef.current === null || !Number.isFinite(mouseX)) return null;

        const { x: sliderX, width: sliderWidth } = sliderContainerRef.current.getBoundingClientRect();
        if (!Number.isFinite(sliderX) || !Number.isFinite(sliderWidth) || sliderWidth <= 0) return null;

        const minimum = minimumValueRef.current;
        const maximum = maximumValueRef.current;
        const position = clamp((mouseX - sliderX) / sliderWidth, 0, 1);
        if (position === 0) return minimum;
        if (position === 1) return maximum;

        const rawValue = position * (maximum - minimum) + minimum;
        const step = stepValueRef.current;
        const rounded = step ? Number((Math.round(rawValue / step) * step).toFixed(2)) : rawValue;
        return clamp(Number.isFinite(rounded) ? rounded : rawValue, minimum, maximum);
    }, [minimumValueRef, maximumValueRef, stepValueRef]);
    const onSliderKey = (event) => {
        if (!ariaLabel || sliderDisabled || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;

        const { key } = event;
        const steps = keyboardSteps.get(key);
        if (steps === undefined && key !== 'Home' && key !== 'End') return;

        event.preventDefault();
        event.stopPropagation();
        if (event.type !== 'keydown') return;

        const increment = Number.isFinite(keyboardStep) && keyboardStep > 0 ? keyboardStep : step ?? range / 100;
        const nextValue = key === 'Home' ? minimum : key === 'End' ? maximum :
            clamp(currentValue + steps * increment, minimum, maximum);
        if (nextValue === currentValue) return;

        const commit = onComplete ?? onSlide;
        if (typeof commit === 'function') commit(nextValue);
    };
    // A drag owns the exact listener set that releaseThumb must detach.
    const { retainThumb, releaseThumb } = React.useMemo(() => {
        let dragging = false;
        const retainThumb = () => {
            if (dragging) return;
            dragging = true;
            window.addEventListener('blur', onBlur);
            window.addEventListener('mouseup', onMouseUp);
            window.addEventListener('touchend', onTouchEnd);
            window.addEventListener('touchcancel', onBlur);
            window.addEventListener('mousemove', onMouseMove);
            window.addEventListener('touchmove', onTouchMove, { passive: false });
            document.documentElement.className = classnames(document.documentElement.className, styles['active-slider-within']);
        };
        const releaseThumb = () => {
            if (!dragging) return;
            dragging = false;
            cancelThumbAnimation();
            window.removeEventListener('blur', onBlur);
            window.removeEventListener('mouseup', onMouseUp);
            window.removeEventListener('touchend', onTouchEnd);
            window.removeEventListener('touchcancel', onBlur);
            window.removeEventListener('mousemove', onMouseMove);
            window.removeEventListener('touchmove', onTouchMove);
            const classList = document.documentElement.className.split(' ');
            const classIndex = classList.indexOf(styles['active-slider-within']);
            if (classIndex !== -1) {
                classList.splice(classIndex, 1);
                document.documentElement.className = classnames(classList);
            }
        };
        const onBlur = () => {
            if (typeof onSlideRef.current === 'function') {
                onSlideRef.current(valueRef.current);
            }

            if (typeof onCompleteRef.current === 'function') {
                onCompleteRef.current(valueRef.current);
            }

            releaseThumb();
        };
        const onMouseUp = (event) => {
            const value = calculateValueForMouseX(event.clientX);
            if (value !== null && typeof onCompleteRef.current === 'function') {
                onCompleteRef.current(value);
            }

            releaseThumb();
        };
        const onMouseMove = (event) => {
            requestThumbAnimation(() => {
                const value = calculateValueForMouseX(event.clientX);
                if (value !== null && typeof onSlideRef.current === 'function') {
                    onSlideRef.current(value);
                }
            });
        };
        const onTouchMove = (event) => {
            requestThumbAnimation(() => {
                const value = calculateValueForMouseX(event.touches[0]?.clientX);
                if (value !== null && typeof onSlideRef.current === 'function') {
                    onSlideRef.current(value);
                }
            });

            event.preventDefault();
        };
        const onTouchEnd = (event) => {
            const value = calculateValueForMouseX(event.changedTouches[0]?.clientX);
            if (value !== null && typeof onCompleteRef.current === 'function') {
                onCompleteRef.current(value);
            }

            releaseThumb();
        };
        return { retainThumb, releaseThumb };
    }, [calculateValueForMouseX, requestThumbAnimation, cancelThumbAnimation, onSlideRef, onCompleteRef, valueRef]);
    const onMouseDown = React.useCallback((event) => {
        if (sliderDisabled || event.button !== 0) {
            return;
        }

        const value = calculateValueForMouseX(event.clientX);
        if (value === null) return;
        if (typeof onSlideRef.current === 'function') {
            onSlideRef.current(value);
        }

        retainThumb();
    }, [sliderDisabled, calculateValueForMouseX, onSlideRef, retainThumb]);
    const onTouchStart = React.useCallback((event) => {
        const value = calculateValueForMouseX(event.touches[0]?.clientX);
        if (sliderDisabled || value === null) return;
        if (typeof onSlideRef.current === 'function') {
            onSlideRef.current(value);
        }

        retainThumb();
        event.preventDefault();
    }, [sliderDisabled, calculateValueForMouseX, onSlideRef, retainThumb]);
    React.useLayoutEffect(() => {
        if (!routeFocused || sliderDisabled) {
            releaseThumb();
        }
    }, [routeFocused, sliderDisabled, releaseThumb]);
    React.useLayoutEffect(() => {
        return () => {
            releaseThumb();
        };
    }, [releaseThumb]);
    const thumbPosition = validRange ? (currentValue - minimum) / range : 0;
    const bufferedPosition = validRange ? (bufferedValue - minimum) / range : 0;
    return (
        <div
            ref={sliderContainerRef}
            className={classnames(className, styles['slider-container'], { 'disabled': sliderDisabled })}
            role={ariaLabel ? 'slider' : undefined}
            aria-label={ariaLabel}
            aria-disabled={ariaLabel && sliderDisabled ? true : undefined}
            aria-valuemin={ariaLabel ? minimum : undefined}
            aria-valuemax={ariaLabel ? validRange ? maximum : minimum : undefined}
            aria-valuenow={ariaLabel ? currentValue : undefined}
            aria-valuetext={ariaLabel && typeof formatValueText === 'function' ? formatValueText(currentValue) : undefined}
            tabIndex={ariaLabel ? sliderDisabled ? -1 : 0 : undefined}
            onKeyDown={ariaLabel ? onSliderKey : undefined}
            onKeyUp={ariaLabel ? onSliderKey : undefined}
            onMouseDown={onMouseDown}
            onTouchStart={onTouchStart}
        >
            <div className={styles['layer']}>
                <div className={classnames(styles['track'], { [styles['audio-boost']]: audioBoost })} />
            </div>
            <div className={styles['layer']}>
                <div className={styles['track-before']} style={{ width: `calc(100% * ${bufferedPosition})` }} />
            </div>
            <div className={styles['layer']}>
                <div
                    className={classnames(styles['track-after'], { [styles['audio-boost']]: audioBoost })}
                    style={{ '--mask-width': `calc(${thumbPosition.toFixed(3)} * 100%)` }}
                />
            </div>
            <div className={styles['layer']}>
                <div className={styles['thumb']} style={{ marginLeft: `calc(100% * ${thumbPosition.toFixed(3)})` }} />
            </div>
        </div>
    );
};

Slider.propTypes = {
    className: PropTypes.string,
    value: PropTypes.number,
    buffered: PropTypes.number,
    minimumValue: PropTypes.number,
    maximumValue: PropTypes.number,
    stepValue: PropTypes.number,
    disabled: PropTypes.bool,
    onSlide: PropTypes.func,
    onComplete: PropTypes.func,
    audioBoost: PropTypes.bool,
    ariaLabel: PropTypes.string,
    formatValueText: PropTypes.func,
    keyboardStep: PropTypes.number
};

module.exports = Slider;
