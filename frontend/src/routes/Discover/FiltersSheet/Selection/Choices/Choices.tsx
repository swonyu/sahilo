// Copyright (C) 2017-2026 Smart code 203358507

import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Input, Option } from '../../types';
import styles from './Choices.less';

type Props = {
    filter: Input;
    query: string;
    onSelect: (value: string) => void;
};

const Choices = ({ filter, query, onSelect }: Props) => {
    const { t } = useTranslation();
    const groupName = useId();
    const optionLabel = (option: Option) => option.default ? t('ALL') : option.label;
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const options = filter.options.filter((option) => {
        return `${optionLabel(option)} ${option.description ?? ''}`.toLocaleLowerCase().includes(normalizedQuery);
    });

    return (
        <div className={styles['choices']} role={'radiogroup'} aria-label={filter.label}>
            {options.map((option) => (
                <label key={option.value} className={styles['choice']}>
                    <span className={styles['choice-copy']}>
                        <span>{optionLabel(option)}</span>
                        {
                            option.description ?
                                <span className={styles['description']}>{option.description}</span>
                                :
                                null
                        }
                    </span>
                    <input
                        type={'radio'}
                        className={styles['radio']}
                        name={groupName}
                        value={option.value}
                        checked={option.value === filter.value}
                        aria-label={[optionLabel(option), option.description].filter(Boolean).join(' ')}
                        onChange={(event) => { if (event.currentTarget.checked) onSelect(option.value); }}
                        onClick={option.value === filter.value ? () => onSelect(option.value) : undefined}
                        onKeyDown={(event) => {
                            // Keep native radio selection ahead of the page-wide spatial navigator.
                            if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
                                event.stopPropagation();
                            }
                            if (event.key === 'Enter') {
                                event.preventDefault();
                                onSelect(option.value);
                            }
                        }}
                    />
                </label>
            ))}
            {
                options.length === 0 ?
                    <div className={styles['empty']} role={'status'}>
                        {t('SEARCH_NO_RESULTS')}
                    </div>
                    :
                    null
            }
        </div>
    );
};

export default Choices;
