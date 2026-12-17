// Copyright (C) 2017-2026 Smart code 203358507

import React from 'react';
import classNames from 'classnames';
import Image from 'stremio/components/Image';
import styles from './Background.less';

type Props = {
    className?: string,
    src: string | null | undefined,
    fallbackSrc?: string | null,
};

const renderFallback = () => <div className={styles['image-fallback']} />;

const Background = ({ className, src, fallbackSrc }: Props) => (
    <div className={classNames(className, styles['background'])} aria-hidden={'true'}>
        <Image className={styles['image']} src={src ?? undefined} fallbackSrc={fallbackSrc ?? undefined}
            alt={''} loading={'eager'} renderFallback={renderFallback} />
        <div className={styles['tint']} />
    </div>
);

export default Background;
