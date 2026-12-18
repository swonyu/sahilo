import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import classNames from 'classnames';
import Icon from '@stremio/stremio-icons/react';
import { useInterval, useTimeout } from 'stremio/common';
import {
    getSubtitleDelayStepMultiplier,
    SUBTITLES_DELAY_REPEAT_DELAY_MS,
    SUBTITLES_DELAY_REPEAT_INTERVAL_MS,
} from '../../subtitleDelay';
import styles from './Stepper.less';

const clamp = (value: number, min?: number, max?: number) => {
    const minClamped = typeof min === 'number' ? Math.max(value, min) : value;
    const maxClamped = typeof max === 'number' ? Math.min(minClamped, max) : minClamped;
    return maxClamped;
};

type Props = {
    className: string,
    label: string,
    value: number,
    unit?: string,
    step: number,
    min?: number,
    max?: number,
    disabled?: boolean,
    accelerate?: boolean,
    onChange: (value: number) => void,
};

const Stepper = ({ className, label, value, unit, step, min, max, disabled, accelerate = false, onChange }: Props) => {
    const { t } = useTranslation();

    const localValue = useRef(value);
    const holdStartedAt = useRef(0);
    const hasRepeated = useRef(false);

    const interval = useInterval(SUBTITLES_DELAY_REPEAT_INTERVAL_MS);
    const timeout = useTimeout(SUBTITLES_DELAY_REPEAT_DELAY_MS);

    const cancel = useCallback(() => {
        interval.cancel();
        timeout.cancel();
    }, [interval, timeout]);

    const decreaseDisabled = useMemo(() => {
        return disabled || typeof value !== 'number' || (typeof min === 'number' && value <= min);
    }, [disabled, min, value]);

    const increaseDisabled = useMemo(() => {
        return disabled || typeof value !== 'number' || (typeof max === 'number' && value >= max);
    }, [disabled, max, value]);

    const valueLabel = useMemo(() => {
        return (disabled || typeof value !== 'number') ? '--' : `${value}${unit}`;
    }, [disabled, value, unit]);

    const updateValue = useCallback((delta: number) => {
        onChange(clamp(localValue.current + delta, min, max));
    }, [max, min, onChange]);

    const startRepeating = useCallback((direction: number) => {
        cancel();
        holdStartedAt.current = performance.now();
        hasRepeated.current = false;
        let repeatValue = localValue.current;

        timeout.start(() => interval.start(() => {
            hasRepeated.current = true;
            if (!accelerate) {
                updateValue(direction * step);
                return;
            }

            const heldFor = performance.now() - holdStartedAt.current;
            const multiplier = getSubtitleDelayStepMultiplier(heldFor);
            repeatValue = clamp(repeatValue + direction * step * multiplier, min, max);
            onChange(repeatValue);
        }));
    }, [accelerate, max, min, onChange, step, updateValue, cancel, interval, timeout]);

    const onDecrementMouseDown = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
        if (event.button !== 0 || event.isPrimary === false) return;
        if (!decreaseDisabled) startRepeating(-1);
    }, [decreaseDisabled, startRepeating]);

    const onDecrementMouseUp = useCallback(() => {
        cancel();
        if (!decreaseDisabled && !hasRepeated.current) updateValue(-step);
    }, [decreaseDisabled, step, updateValue, cancel]);

    const onIncrementMouseDown = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
        if (event.button !== 0 || event.isPrimary === false) return;
        if (!increaseDisabled) startRepeating(1);
    }, [increaseDisabled, startRepeating]);

    const onIncrementMouseUp = useCallback(() => {
        cancel();
        if (!increaseDisabled && !hasRepeated.current) updateValue(step);
    }, [increaseDisabled, step, updateValue, cancel]);

    useEffect(() => {
        localValue.current = value;
    }, [value]);

    return (
        <div className={classNames(styles['stepper'], className)}>
            <div className={styles['header']}>
                { t(label) }
            </div>
            <div className={styles['content']}>
                <button
                    type={'button'}
                    disabled={decreaseDisabled}
                    aria-label={`${t(label)} −`}
                    className={classNames(styles['button'], { 'disabled': decreaseDisabled })}
                    onPointerDown={onDecrementMouseDown}
                    onClick={onDecrementMouseUp}
                    onPointerUp={cancel}
                    onPointerCancel={cancel}
                    onBlur={cancel}
                    onKeyDown={() => { hasRepeated.current = false; }}
                    onPointerLeave={cancel}
                >
                    <Icon className={styles['icon']} name={'remove'} />
                </button>
                <div className={styles['value']}>
                    { valueLabel }
                </div>
                <button
                    type={'button'}
                    disabled={increaseDisabled}
                    aria-label={`${t(label)} +`}
                    className={classNames(styles['button'], { 'disabled': increaseDisabled })}
                    onPointerDown={onIncrementMouseDown}
                    onClick={onIncrementMouseUp}
                    onPointerUp={cancel}
                    onPointerCancel={cancel}
                    onBlur={cancel}
                    onKeyDown={() => { hasRepeated.current = false; }}
                    onPointerLeave={cancel}
                >
                    <Icon className={styles['icon']} name={'add'} />
                </button>
            </div>
        </div>
    );
};

export default Stepper;
