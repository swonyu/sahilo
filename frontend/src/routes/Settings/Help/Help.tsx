// Copyright (C) 2017-2026 Smart code 203358507

import React, { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { usePlatform, useToast } from 'stremio/common';
import { Group, LinkRow, Row, RowButton } from '../components';
import type { ManagedAccount } from '../useManagedAccount';
import styles from './Help.less';

type Props = {
    streamingServer: StreamingServer,
    account: ManagedAccount,
};

type VersionRow = {
    id: string,
    label: string,
    value: string,
    display: string,
};

// Streamio: build-time constants only. The live gateway release is never used
// here, so this page reports exactly what this bundle was built from.
const STREAMIO_VERSION = process.env.STREAMIO_VERSION || '';
const STREAMIO_CHANNEL = process.env.STREAMIO_CHANNEL || '';
const UPSTREAM_VERSION = process.env.VERSION || '';
const COMMIT_HASH = process.env.COMMIT_HASH || '';
const UPSTREAM_COMMIT = process.env.UPSTREAM_COMMIT || '';

const Help = ({ streamingServer, account }: Props) => {
    const { t } = useTranslation();
    const { shell } = usePlatform();
    const toast = useToast();

    const versions = useMemo<VersionRow[]>(() => {
        const settings = streamingServer?.settings?.type === 'Ready' ?
            streamingServer.settings.content as StreamingServerSettings : null;
        const release = [STREAMIO_CHANNEL, STREAMIO_VERSION].filter(Boolean).join(' ');

        const rows: (VersionRow | null)[] = [
            STREAMIO_VERSION ? { id: 'vRelease', label: 'Sahilo release', value: release, display: release } : null,
            UPSTREAM_VERSION ? { id: 'vApp', label: 'Stremio Web base version', value: UPSTREAM_VERSION, display: UPSTREAM_VERSION } : null,
            COMMIT_HASH ? { id: 'vBuild', label: 'Sahilo build (Git)', value: COMMIT_HASH, display: COMMIT_HASH.slice(0, 13) } : null,
            UPSTREAM_COMMIT ? { id: 'vUpstream', label: 'Stremio Web upstream commit', value: UPSTREAM_COMMIT, display: UPSTREAM_COMMIT.slice(0, 13) } : null,
            settings?.serverVersion ? { id: 'vServer', label: t('SETTINGS_SERVER_VERSION'), value: settings.serverVersion, display: settings.serverVersion } : null,
            typeof shell.state.version === 'string' ? { id: 'vShell', label: t('SETTINGS_SHELL_VERSION'), value: shell.state.version, display: shell.state.version } : null,
        ];

        return rows.filter((row): row is VersionRow => row !== null);
    }, [t, streamingServer?.settings, shell.state.version]);

    const onCopyDetails = useCallback(() => {
        const text = versions.map(({ label, value }) => `${label}: ${value}`).join('\n');
        const copy = navigator.clipboard?.writeText ?
            navigator.clipboard.writeText(text)
            :
            Promise.reject(new Error('Clipboard unavailable'));

        copy.then(() => {
            toast.show({
                type: 'success',
                title: t('SETTINGS_VERSIONS_COPIED'),
                timeout: 2500,
            });
        }).catch(() => {
            toast.show({
                type: 'error',
                title: 'Could not copy to the clipboard',
                timeout: 4000,
            });
        });
    }, [versions, t, toast]);

    return (
        <React.Fragment>
            <Group title={t('SETTINGS_GROUP_HELP')}>
                {
                    account.managed ?
                        <Row rowId={'support'} label={t('SETTINGS_SUPPORT')} description={'Send feedback or report a problem to the Sahilo team.'} stackOnPhone={true}>
                            <RowButton label={'Send feedback'} href={'/feedback'} />
                        </Row>
                        :
                        <LinkRow label={t('SETTINGS_SUPPORT')} href={'https://stremio.zendesk.com/hc/en-us'} />
                }
            </Group>
            <Group title={'About Sahilo'}>
                {
                    versions.map(({ id, label, value, display }) => (
                        <Row key={id} rowId={id} label={label} variant={'thin'}>
                            <div className={styles['value']} title={value}>{display}</div>
                        </Row>
                    ))
                }
                <Row rowId={'copyDetails'} variant={'end'}>
                    <RowButton label={t('SETTINGS_COPY_DETAILS')} onClick={onCopyDetails} />
                </Row>
            </Group>
            <Group title={t('SETTINGS_GROUP_LEGAL')}>
                <LinkRow label={'Stremio terms of service'} href={'https://www.stremio.com/tos'} />
                <LinkRow label={'Stremio privacy policy'} href={'https://www.stremio.com/privacy'} />
                {
                    COMMIT_HASH &&
                        <LinkRow label={t('SETTINGS_SOURCE_CODE')} href={'https://github.com/swonyu/sahilo'} />
                }
                {
                    UPSTREAM_COMMIT &&
                        <LinkRow label={'Stremio Web upstream source'} href={`https://github.com/Stremio/stremio-web/tree/${UPSTREAM_COMMIT}`} />
                }
                <LinkRow label={'Big Buck Bunny © 2008 Blender Foundation · CC BY 3.0'} href={'https://peach.blender.org/about/'} />
            </Group>
        </React.Fragment>
    );
};

export default Help;
