// Copyright (C) 2017-2026 Smart code 203358507

import React from 'react';
import classNames from 'classnames';
import Icon from '@stremio/stremio-icons/react';
import Button from 'stremio/components/Button';
import { Tooltip } from 'stremio/common/Tooltips';
import styles from './ToggleButton.less';

type Props = {
    className?: string,
    variant: 'library' | 'watched',
    on: boolean,
    disabled?: boolean,
    label: string,
    onClick: () => void,
};

const ICONS = {
    library: { base: 'library-outline', fill: 'library', ring: 'add' },
    watched: { base: 'eye', fill: null, ring: 'checkmark' },
};

const ToggleButton = ({ className, variant, on, disabled = false, label, onClick }: Props) => {
    const icons = ICONS[variant];
    const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        const nativeEvent = event.nativeEvent as KeyboardEvent & { buttonClickPrevented?: boolean };
        // Button already activates Enter; retain its cancellation contract.
        if (disabled && event.key === 'Enter') nativeEvent.buttonClickPrevented = true;
        if (event.key === ' ') {
            event.preventDefault();
            if (!disabled && !event.repeat && !nativeEvent.buttonClickPrevented) event.currentTarget.click();
        }
    };

    return (
        <Button
            className={classNames(className, styles['toggle-button'], { [styles['on']]: on })}
            role={'button'}
            aria-pressed={on}
            aria-label={label}
            aria-disabled={disabled}
            disabled={disabled}
            tabIndex={disabled ? -1 : 0}
            onKeyDown={onKeyDown}
            onClick={disabled ? undefined : onClick}
        >
            <Tooltip label={label} position={'top'} />
            <div className={styles['glyph']}>
                <div className={styles['art']}>
                    <Icon className={styles['icon']} name={icons.base} />
                    {
                        icons.fill !== null ?
                            <Icon className={classNames(styles['icon'], styles['fill'])} name={icons.fill} />
                            :
                            null
                    }
                </div>
                <div className={styles['ring']} aria-hidden={'true'}>
                    <Icon className={styles['ring-icon']} name={icons.ring} />
                </div>
                <div className={styles['disc']} aria-hidden={'true'}>
                    <Icon className={styles['disc-icon']} name={'checkmark'} />
                </div>
            </div>
        </Button>
    );
};

export default ToggleButton;
