// Copyright (C) 2017-2024 Smart code 203358507

import React, { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import classnames from 'classnames';
import { Button } from 'stremio/components';
import useProfile from 'stremio/common/useProfile';
import useSettingsUpdater from 'stremio/common/useSettingsUpdater';
import { withCoreSuspender } from 'stremio/common/CoreSuspender';
import { workspaceUiCopy } from 'stremio/common/workspaceUiCopy';
import styles from './StreamingServerWarning.less';

type Props = {
    className?: string;
};

const StreamingServerWarning = ({ className }: Props) => {
    const { t, i18n } = useTranslation();
    const copy = workspaceUiCopy(i18n.language);
    const profile = useProfile();
    const updateSettings = useSettingsUpdater(profile);

    const createDismissalDate = (months: number, years = 0): Date => {
        const dismissalDate = new Date();

        if (months) {
            dismissalDate.setMonth(dismissalDate.getMonth() + months);
        }
        if (years) {
            dismissalDate.setFullYear(dismissalDate.getFullYear() + years);
        }

        return dismissalDate;
    };

    const onLater = useCallback(() => {
        return updateSettings({ streamingServerWarningDismissed: createDismissalDate(1) });
    }, [updateSettings]);

    const onDismiss = useCallback(() => {
        return updateSettings({ streamingServerWarningDismissed: createDismissalDate(0, 50) });
    }, [updateSettings]);

    if (window.localStorage.getItem('streamio-direct-playback') === '1') {
        return (
            <div dir={copy.direction} className={classnames(className, styles['warning-container'], styles['direct-notice'])}>
                <div className={styles['warning-statement']}>
                    {copy.directPlayback}
                </div>
                <div className={styles['actions']}>
                    <Button className={styles['action']} onClick={onDismiss} tabIndex={-1}>
                        <div className={styles['label']}>{copy.gotIt}</div>
                    </Button>
                </div>
            </div>
        );
    }

    return (
        <div dir={copy.direction} className={classnames(className, styles['warning-container'])}>
            <div className={styles['warning-statement']}>
                {t('SETTINGS_SERVER_UNAVAILABLE')}
            </div>
            <div className={styles['actions']}>
                <a
                    href='https://www.stremio.com/download-service'
                    target='_blank'
                    rel='noreferrer'
                >
                    <Button
                        className={styles['action']}
                        title={t('SERVICE_INSTALL')}
                        tabIndex={-1}
                    >
                        <div className={styles['label']}>
                            {t('SERVICE_INSTALL')}
                        </div>
                    </Button>
                </a>
                <Button
                    className={styles['action']}
                    title={t('WARNING_STREAMING_SERVER_LATER')}
                    onClick={onLater}
                    tabIndex={-1}
                >
                    <div className={styles['label']}>
                        {t('WARNING_STREAMING_SERVER_LATER')}
                    </div>
                </Button>
                <Button
                    className={styles['action']}
                    title={t('DONT_SHOW_AGAIN')}
                    onClick={onDismiss}
                    tabIndex={-1}
                >
                    <div className={styles['label']}>
                        {t('DONT_SHOW_AGAIN')}
                    </div>
                </Button>
            </div>
        </div>
    );
};

export default withCoreSuspender(StreamingServerWarning);
