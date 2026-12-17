// Copyright (C) 2017-2026 Smart code 203358507

import React, { useCallback, useRef } from 'react';
import classNames from 'classnames';
import Icon from '@stremio/stremio-icons/react';
import TextInput from 'stremio/components/TextInput';
import styles from './Search.less';

type Props = {
    className?: string,
    value: string,
    placeholder: string,
    clearLabel: string,
    onChange: (value: string) => void,
};

const Search = ({ className, value, placeholder, clearLabel, onChange }: Props) => {
    const inputRef = useRef<HTMLInputElement>(null);
    const handleChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
        onChange(event.currentTarget.value);
    }, [onChange]);
    const handleClear = useCallback(() => {
        onChange('');
        inputRef.current?.focus({ preventScroll: true });
    }, [onChange]);

    return (
        <div className={classNames(className, styles['search'])}>
            <TextInput
                ref={inputRef}
                className={styles['input']}
                type={'search'}
                value={value}
                placeholder={placeholder}
                aria-label={placeholder}
                onChange={handleChange}
            />
            <div className={styles['action']}>
                {value.length > 0 ?
                    <button type={'button'} className={styles['clear']} aria-label={clearLabel} onClick={handleClear}>
                        <Icon className={styles['icon']} name={'close'} aria-hidden={true} />
                    </button> :
                    <Icon className={styles['icon']} name={'search'} aria-hidden={true} />}
            </div>
        </div>
    );
};

export default Search;
