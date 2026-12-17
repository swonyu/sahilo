// Copyright (C) 2017-2023 Smart code 203358507

import React from 'react';
import { useTranslation } from 'react-i18next';
import Image from 'stremio/components/Image';
import Button from 'stremio/components/Button';
import styles from './styles.less';

type Props = {
    message: string,
    onRetry?: () => void,
    retrying?: boolean,
};

const Error = ({ message, onRetry, retrying = false }: Props) => {
    const { t } = useTranslation();

    const clearData = React.useCallback(() => {
        window.localStorage.clear();
        window.location.reload();
    }, []);

    return (
        <div className={styles['error-container']}>
            <Image
                className={styles['error-image']}
                src={require('/assets/images/empty.png')}
                alt={' '}
            />
            <div className={styles['info']}>
                <div className={styles['title']}>
                    {onRetry ? retrying ? 'Loading your viewing setup' : 'Viewing setup unavailable' : t('GENERIC_ERROR_MESSAGE')}
                </div>
                <div className={styles['message']}>
                    {message}
                </div>
            </div>
            <div className={styles['buttons-container']}>
                <Button
                    className={styles['button-container']}
                    title={onRetry ? 'Retry setup' : t('CLEAR_DATA')}
                    role={onRetry ? 'button' : undefined}
                    aria-disabled={onRetry ? retrying : undefined}
                    aria-busy={onRetry ? retrying : undefined}
                    disabled={retrying}
                    tabIndex={retrying ? -1 : 0}
                    onClick={onRetry ? retrying ? undefined : onRetry : clearData}
                    onKeyDown={(event) => {
                        if (onRetry && event.key === ' ') {
                            event.preventDefault();
                            if (!retrying) onRetry();
                        }
                    }}
                >
                    <div className={styles['label']}>
                        { onRetry ? retrying ? 'Loading…' : 'Retry setup' : t('CLEAR_DATA') }
                    </div>
                </Button>
            </div>
        </div>
    );
};

export default Error;
