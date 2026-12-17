// Copyright (C) 2017-2024 Smart code 203358507

import React from 'react';
import classnames from 'classnames';
import styles from './AddonPlaceholder.less';

type Props = {
    className?: string;
};

// Decorative skeleton that mirrors the real add-on card: logo tile, name, meta
// line, capability chips, description lines and an action row.
export const AddonPlaceholder = ({ className }: Props) => {
    return (
        <div className={classnames(className, styles['addon-container'])} aria-hidden={'true'}>
            <div className={styles['logo']} />
            <div className={styles['info-container']}>
                <div className={styles['name']} />
                <div className={styles['meta']} />
                <div className={styles['chips']}>
                    <div className={styles['chip']} />
                    <div className={styles['chip']} />
                    <div className={styles['chip']} />
                </div>
                <div className={styles['line']} />
                <div className={styles['line']} />
                <div className={styles['line']} />
            </div>
            <div className={styles['buttons-container']}>
                <div className={styles['action']} />
                <div className={styles['share']} />
            </div>
        </div>
    );
};
