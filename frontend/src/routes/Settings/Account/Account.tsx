// Copyright (C) 2017-2026 Smart code 203358507

import React, { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useCore } from 'stremio/core';
import websiteAvatar from 'stremio/common/websiteAvatar';
import { Group, Row, RowButton } from '../components';
import getAvatar from '../getAvatar';
import type { ManagedAccount } from '../useManagedAccount';
import styles from './Account.less';
import CommunitySharing from './CommunitySharing';

type Props = {
    profile: Profile,
    account: ManagedAccount,
    dataExport: {
        loading: boolean,
        start: () => void,
    },
};

const openWebsiteAccount = () => {
    window.dispatchEvent(new Event('streamio:account-open'));
};

const Account = ({ profile, account, dataExport }: Props) => {
    const { t } = useTranslation();
    const core = useCore();

    const avatar = useMemo(() => getAvatar(profile.auth), [profile.auth]);

    const onLogout = useCallback(() => {
        core.transport.dispatch({
            action: 'Ctx',
            args: {
                action: 'Logout'
            }
        });
    }, [core.transport]);

    // Streamio: gateway-managed accounts are owned by the website. Never offer
    // Stremio sign up, logout, password reset, data export or deletion here.
    if (account.managed) {
        const name = account.workspace?.username ?? 'Website account';
        return (
            <>
                <Group>
                    <div className={styles['identity']}>
                        <div className={styles['avatar']} style={websiteAvatar(account.workspace?.avatar)} />
                        <div className={styles['text']}>
                            <div className={styles['name']} title={name}>{name}</div>
                            <div className={styles['hint']}>Profile, avatar and sign-in are managed by your Sahilo website account.</div>
                        </div>
                        <RowButton label={'Account'} onClick={openWebsiteAccount} />
                    </div>
                </Group>
                {account.workspace?.accountId ? <CommunitySharing key={account.workspace.accountId} accountId={account.workspace.accountId} /> : null}
            </>
        );
    }

    return (
        <React.Fragment>
            <Group>
                <div className={styles['identity']}>
                    <div className={styles['avatar']} style={{ backgroundImage: avatar }} />
                    <div className={styles['text']}>
                        <div className={styles['name']} title={profile.auth === null ? t('ANONYMOUS_USER') : profile.auth.user.email}>
                            {profile.auth === null ? t('ANONYMOUS_USER') : profile.auth.user.email}
                        </div>
                        {
                            profile.auth === null &&
                                <div className={styles['hint']}>{t('SETTINGS_ACCOUNT_GUEST_HINT')}</div>
                        }
                    </div>
                    {
                        profile.auth !== null ?
                            <RowButton icon={'exit'} label={t('LOG_OUT')} onClick={onLogout} />
                            :
                            <RowButton variant={'primary'} label={`${t('LOG_IN')} / ${t('SIGN_UP')}`} href={'#/intro'} />
                    }
                </div>
            </Group>
            {
                profile?.auth?.user?.email &&
                    <Group title={t('SETTINGS_GROUP_SECURITY')}>
                        <Row rowId={'password'} label={t('PASSWORD')} description={t('SETTINGS_PASSWORD_DESC')} stackOnPhone={true}>
                            <RowButton
                                label={t('SETTINGS_CHANGE_PASSWORD')}
                                href={`https://www.strem.io/reset-password/${profile.auth.user.email}`}
                                external={true}
                            />
                        </Row>
                    </Group>
            }
            {
                profile?.auth?.user &&
                    <Group title={t('SETTINGS_GROUP_YOUR_DATA')}>
                        <Row rowId={'export'} label={t('SETTINGS_DATA_EXPORT')} description={t('WEBSITE_DATA_EXPORT_DESCRIPTION')} stackOnPhone={true}>
                            <RowButton label={t('SETTINGS_DATA_EXPORT_BUTTON')} disabled={dataExport.loading} onClick={dataExport.start} />
                        </Row>
                    </Group>
            }
            {
                profile?.auth?.user &&
                    <Group className={styles['danger']}>
                        <Row rowId={'deletion'} label={t('SETTINGS_ACCOUNT_DELETION')} description={t('SETTINGS_ACCOUNT_DELETION_DESC')} stackOnPhone={true}>
                            <RowButton
                                variant={'danger'}
                                label={t('SETTINGS_DELETE_ACCOUNT')}
                                href={'https://www.stremio.com/acc-settings'}
                                external={true}
                            />
                        </Row>
                    </Group>
            }
        </React.Fragment>
    );
};

export default Account;
