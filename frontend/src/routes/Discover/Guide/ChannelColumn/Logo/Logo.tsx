// Copyright (C) 2017-2026 Smart code 203358507

import React, { useCallback, useEffect, useRef, useState } from 'react';
import classNames from 'classnames';
import styles from './Logo.less';

type Props = {
    src: string | null;
    name: string;
};

const Logo = ({ src, name }: Props) => {
    const imageRef = useRef<HTMLImageElement>(null);
    const [imageState, setImageState] = useState({ src, loaded: false, failed: false });
    const loaded = imageState.src === src && imageState.loaded;
    const failed = imageState.src === src && imageState.failed;
    if (imageState.src !== src) {
        setImageState({ src, loaded: false, failed: false });
    }

    const onLoad = useCallback((event: React.SyntheticEvent<HTMLImageElement>) => {
        if (imageRef.current !== event.currentTarget) return;
        setImageState({ src, loaded: event.currentTarget.naturalWidth > 0, failed: false });
    }, [src]);
    const onError = useCallback((event: React.SyntheticEvent<HTMLImageElement>) => {
        if (imageRef.current !== event.currentTarget) return;
        setImageState({ src, loaded: false, failed: true });
    }, [src]);

    useEffect(() => {
        const image = imageRef.current;
        if (image !== null && image.complete && image.naturalWidth > 0) {
            setImageState({ src, loaded: true, failed: false });
        }
    }, [src]);

    return (
        <React.Fragment>
            {
                loaded ?
                    null
                    :
                    <div className={styles['name']}>{name}</div>
            }
            {
                src !== null && !failed ?
                    <img
                        key={src}
                        ref={imageRef}
                        className={classNames(styles['logo'], { [styles['loading']]: !loaded })}
                        src={src}
                        alt={''}
                        onLoad={onLoad}
                        onError={onError}
                    />
                    :
                    null
            }
        </React.Fragment>
    );
};

export default Logo;
