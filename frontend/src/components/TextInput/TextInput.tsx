// Copyright (C) 2017-2024 Smart code 203358507

import React, { forwardRef, useCallback } from 'react';
import { type KeyboardEvent, type InputHTMLAttributes } from 'react';
import classnames from 'classnames';
import styles from './styles.less';

type Props = InputHTMLAttributes<HTMLInputElement> & {
    className?: string;
    disabled?: boolean;
    onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
    onSubmit?: (event: KeyboardEvent<HTMLInputElement>) => void;
};

const TextInput = forwardRef<HTMLInputElement, Props>((props, ref) => {
    const { onKeyDown: onKeyDownProp, onSubmit } = props;
    const onKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
        if (onKeyDownProp) onKeyDownProp(event);

        if (event.key === 'Enter' && !event.defaultPrevented && !event.repeat &&
            !event.nativeEvent?.isComposing && event.nativeEvent?.keyCode !== 229) {
            if (onSubmit) onSubmit(event);
        }
    }, [onKeyDownProp, onSubmit]);

    return (
        <input
            size={1}
            autoCorrect={'off'}
            autoCapitalize={'off'}
            autoComplete={'off'}
            spellCheck={false}
            tabIndex={0}
            {...props}
            ref={ref}
            className={classnames(props.className, styles['text-input'], { 'disabled': props.disabled })}
            onKeyDown={onKeyDown}
        />
    );
});

TextInput.displayName = 'TextInput';

export default TextInput;
