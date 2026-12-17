// Copyright (C) 2017-2024 Smart code 203358507

import React from 'react';
import classNames from 'classnames';
import Icon from '@stremio/stremio-icons/react';
import styles from './SideDrawerButton.less';
import ControlButton from '../ControlBar/ControlButton';

type Props = {
    className?: string,
    onClick: () => void,
    hidden?: boolean,
};

const SideDrawerButton = React.forwardRef<HTMLButtonElement, Props>(({ className, onClick, hidden = false }: Props, ref) => {
    return (
        <ControlButton ref={ref} className={classNames(className, styles['side-drawer-button'])} label={'Title details'}
            hidden={hidden} tabIndex={hidden ? -1 : 0} aria-expanded={hidden}
            onMouseDown={(event: React.MouseEvent) => event.stopPropagation()} onClick={onClick}>
            <Icon name={'details'} className={styles['icon']} aria-hidden={true} />
        </ControlButton>
    );
});

export default SideDrawerButton;
