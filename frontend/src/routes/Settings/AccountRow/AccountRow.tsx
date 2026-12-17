// Copyright (C) 2017-2026 Smart code 203358507

import React, { useMemo } from 'react';
import classNames from 'classnames';
import { useTranslation } from 'react-i18next';
import Icon from '@stremio/stremio-icons/react';
import { Button } from 'stremio/components';
import websiteAvatar from 'stremio/common/websiteAvatar';
import { PAGES } from '../constants';
import getAvatar from '../getAvatar';
import type { ManagedAccount } from '../useManagedAccount';
import styles from './AccountRow.less';

type Props = {
    className?: string,
    profile: Profile,
    account: ManagedAccount,
    card?: boolean,
    selected?: boolean,
    onClick?: (event: React.MouseEvent<HTMLDivElement>) => void,
};

const AccountRow = ({ className, profile, account, card, selected, onClick }: Props) => {
    const { t } = useTranslation();

    const avatar = useMemo(() => getAvatar(profile.auth), [profile.auth]);
    // Streamio: managed accounts always open the Account page, never the Stremio intro/sign up.
    const guest = !account.managed && profile.auth === null;
    const managedName = account.workspace?.username ?? 'Website account';
    const title = account.managed ? t('ACCOUNT') : profile.auth === null ? t('SETTINGS_ACCOUNT_GUEST') : t('ACCOUNT');
    const caption = account.managed ? managedName : profile.auth === null ? t('SETTINGS_ACCOUNT_LOG_IN_SIGN_UP') : profile.auth.user.email;
    const avatarStyle = account.managed ? websiteAvatar(account.workspace?.avatar) : { backgroundImage: avatar };

    return (
        <Button
            className={classNames(className, styles['account-row'], { [styles['card']]: card, [styles['selected']]: selected })}
            href={guest ? '#/intro' : `#/settings/${PAGES.ACCOUNT}`}
            title={guest ? title : caption}
            data-page={guest ? undefined : PAGES.ACCOUNT}
            aria-current={selected ? 'page' : undefined}
            onClick={guest ? undefined : onClick}
        >
            <div className={styles['avatar']} style={avatarStyle} />
            <div className={styles['text']}>
                <div className={styles['title']}>{title}</div>
                <div className={styles['caption']}>{caption}</div>
            </div>
            <Icon className={styles['chevron']} name={'chevron-forward'} />
        </Button>
    );
};

export default AccountRow;
