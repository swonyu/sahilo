// Copyright (C) 2017-2025 Smart code 203358507

import Icon from '@stremio/stremio-icons/react';
import React, { ChangeEvent, forwardRef, memo, useCallback, useId, useState } from 'react';
import { type KeyboardEvent, type InputHTMLAttributes } from 'react';
import classnames from 'classnames';
import styles from './NumberInput.less';
import Button from '../Button';

type Props = InputHTMLAttributes<HTMLInputElement> & {
    containerClassName?: string;
    className?: string;
    disabled?: boolean;
    showButtons?: boolean;
    defaultValue?: number;
    label?: string;
    min?: number;
    max?: number;
    value?: number;
    onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
    onSubmit?: (event: KeyboardEvent<HTMLInputElement>) => void;
    onChange?: (event: ChangeEvent<HTMLInputElement>) => void;
};

const NumberInput = forwardRef<HTMLInputElement, Props>(({ defaultValue = 0, showButtons, onKeyDown, onSubmit, min, max, onChange, label, id, ...props }, ref) => {
    const generatedId = useId();
    const inputId = id ?? generatedId;
    const valueLabel = props['aria-label'] || label || 'value';
    const [value, setValue] = useState(defaultValue);
    const displayValue = props.value ?? value;

    const handleKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
        onKeyDown?.(event);

        if (event.key === 'Enter') {
            onSubmit?.(event);
        }
    }, [onKeyDown, onSubmit]);

    const handleValueChange = (newValue: number) => {
        if (props.value === undefined) {
            setValue(newValue);
        }
        onChange?.({ target: { value: newValue.toString() }} as ChangeEvent<HTMLInputElement>);
    };

    const handleIncrement = () => {
        handleValueChange(clampValueToRange((displayValue || 0) + 1));
    };

    const handleDecrement = () => {
        handleValueChange(clampValueToRange((displayValue || 0) - 1));
    };

    const clampValueToRange = (value: number): number => {
        const minValue = min ?? 0;

        if (value < minValue) {
            return minValue;
        }

        if (max !== undefined && value > max) {
            return max;
        }

        return value;
    };

    const handleInputChange = ({ target: { valueAsNumber }}: ChangeEvent<HTMLInputElement>) => {
        handleValueChange(clampValueToRange(valueAsNumber || 0));
    };

    return (
        <div className={classnames(props.containerClassName, styles['number-input'])}>
            {
                showButtons ?
                    <Button
                        className={styles['button']}
                        onClick={handleDecrement}
                        aria-label={`Decrease ${valueLabel}`}
                        disabled={props.disabled || (min !== undefined ? displayValue <= min : false)}>
                        <Icon className={styles['icon']} name={'remove'} />
                    </Button>
                    : null
            }
            <div className={classnames(styles['number-display'], { [styles['buttons-container']]: showButtons })}>
                {
                    label ?
                        <label className={styles['label']} htmlFor={inputId}>{label}</label>
                        : null
                }
                <input
                    ref={ref}
                    type={'number'}
                    tabIndex={0}
                    value={displayValue}
                    {...props}
                    id={inputId}
                    min={min}
                    max={max}
                    className={classnames(props.className, styles['value'], { [styles.disabled]: props.disabled })}
                    onChange={handleInputChange}
                    onKeyDown={handleKeyDown}
                />
            </div>
            {
                showButtons ?
                    <Button
                        className={styles['button']} aria-label={`Increase ${valueLabel}`} onClick={handleIncrement} disabled={props.disabled || (max !== undefined ? displayValue >= max : false)}>
                        <Icon className={styles['icon']} name={'add'} />
                    </Button>
                    : null
            }
        </div>
    );
});

NumberInput.displayName = 'NumberInput';

export default memo(NumberInput);
