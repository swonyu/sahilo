import React, { useCallback, useContext, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '@stremio/stremio-icons/react';
import { MultiselectMenu } from 'stremio/components';
import { usePlatform, useToast } from 'stremio/common';
import { Group, Row, RowButton } from '../components';
import SearchHitContext from '../SearchHitContext';
import type { ManagedAccount } from '../useManagedAccount';
import URLsManager from './URLsManager';
import useStreamingOptions from './useStreamingOptions';
import styles from './Streaming.less';

type Props = {
    profile: Profile,
    streamingServer: StreamingServer,
    account: ManagedAccount,
};

const Streaming = ({ profile, streamingServer, account }: Props) => {
    const { t } = useTranslation();
    const toast = useToast();
    const platform = usePlatform();
    const hit = useContext(SearchHitContext);
    // Streamio: managed web accounts play compatible sources in the browser, so a
    // disconnected local server is optional and its address sits behind Advanced.
    const browserPlayback = account.managed && !platform.shell.active;
    const [advancedOpen, setAdvancedOpen] = useState(false);

    const {
        streamingServerRemoteUrlInput,
        remoteEndpointSelect,
        cacheSizeSelect,
        cacheLocationSelect,
        cacheLocationError,
        settingsDisabled,
        torrentProfileSelect,
        transcodingProfileSelect,
    } = useStreamingOptions(streamingServer);

    useEffect(() => {
        if (hit === 'urls') setAdvancedOpen(true);
    }, [hit]);

    const onAdvancedToggle = useCallback((event: React.SyntheticEvent<HTMLDetailsElement>) => {
        setAdvancedOpen(event.currentTarget.open);
    }, []);

    const onCopyRemoteUrl = useCallback(() => {
        const remoteUrl = streamingServer.remoteUrl;
        if (!remoteUrl) return;

        const copy = navigator.clipboard?.writeText ?
            navigator.clipboard.writeText(remoteUrl)
            :
            Promise.reject(new Error('Clipboard unavailable'));

        copy.then(() => {
            toast.show({
                type: 'success',
                title: t('SETTINGS_REMOTE_URL_COPIED'),
                timeout: 2500,
            });
        }).catch(() => {
            toast.show({
                type: 'error',
                title: 'Could not copy to the clipboard',
                timeout: 4000,
            });
        });
    }, [streamingServer.remoteUrl, t, toast]);

    const urlsManager = (
        <URLsManager selectedUrl={profile.settings.streamingServerUrl} settings={streamingServer.settings} />
    );

    return (
        <React.Fragment>
            {
                browserPlayback ?
                    <Group rowId={'urls'} title={t('SETTINGS_GROUP_STREAMING_SERVER')} padded={true}>
                        <div className={styles['browser-connection']}>
                            <p>Compatible video sources play in your browser. A disconnected local server does not mean browser sources are unavailable.</p>
                            <details open={advancedOpen} onToggle={onAdvancedToggle}>
                                <summary>Advanced server settings</summary>
                                {urlsManager}
                            </details>
                        </div>
                    </Group>
                    :
                    <Group rowId={'urls'} title={t('SETTINGS_GROUP_STREAMING_SERVER')} padded={true}>
                        {urlsManager}
                    </Group>
            }
            {
                streamingServerRemoteUrlInput.value !== null &&
                    <Group>
                        <Row rowId={'remoteUrl'} label={t('SETTINGS_REMOTE_URL')} description={streamingServerRemoteUrlInput.value} stackOnPhone={true}>
                            <RowButton label={t('COPY')} onClick={onCopyRemoteUrl} />
                        </Row>
                    </Group>
            }
            {
                streamingServer.settings?.type === 'Ready' &&
                    <Group
                        title={t('SETTINGS_GROUP_SERVER_OPTIONS')}
                        description={streamingServerRemoteUrlInput.value !== null ? t('SETTINGS_SERVER_OPTIONS_REMOTE_DESC') : undefined}
                    >
                        {
                            profile.auth !== null && profile.auth.user !== null && remoteEndpointSelect !== null &&
                                <Row rowId={'https'} label={t('SETTINGS_STREAMING_HTTPS_ENDPOINT')} control={'wide'}>
                                    <MultiselectMenu className={'multiselect'} portal={true} {...remoteEndpointSelect} disabled={settingsDisabled} />
                                </Row>
                        }
                        {
                            cacheSizeSelect !== null &&
                                <Row rowId={'cache'} label={t('SETTINGS_SERVER_CACHE_SIZE')} control={'wide'}>
                                    <MultiselectMenu className={'multiselect'} portal={true} {...cacheSizeSelect} disabled={settingsDisabled} />
                                </Row>
                        }
                        {
                            cacheLocationSelect !== null &&
                                <Row rowId={'drive'} label={t('SETTINGS_CACHING_DRIVE')} control={'wide'}>
                                    <div className={styles['cache-location-control']} title={cacheLocationSelect.title}>
                                        <MultiselectMenu className={'multiselect'} portal={true} {...cacheLocationSelect} />
                                        {cacheLocationError && <div className={styles['cache-location-error']} role={'alert'}>{cacheLocationError}</div>}
                                    </div>
                                </Row>
                        }
                        {
                            torrentProfileSelect !== null &&
                                <Row rowId={'torrent'} label={t('SETTINGS_SERVER_TORRENT_PROFILE')} control={'wide'}>
                                    <MultiselectMenu className={'multiselect'} portal={true} {...torrentProfileSelect} disabled={settingsDisabled} />
                                </Row>
                        }
                        {
                            transcodingProfileSelect !== null &&
                                <Row rowId={'transcode'} label={t('SETTINGS_TRANSCODE_PROFILE')} control={'wide'}>
                                    <MultiselectMenu className={'multiselect'} portal={true} {...transcodingProfileSelect} disabled={settingsDisabled} />
                                </Row>
                        }
                    </Group>
            }
            {
                streamingServer.settings?.type === 'Err' && !browserPlayback &&
                    <Group>
                        <div className={styles['notice']} role={'status'}>
                            <Icon className={styles['icon']} name={'warning'} />
                            <div className={styles['text']}>
                                <div className={styles['title']}>{t('SETTINGS_SERVER_OFFLINE_TITLE')}</div>
                                <p className={styles['description']}>{t('SETTINGS_SERVER_OFFLINE_DESC')}</p>
                            </div>
                        </div>
                    </Group>
            }
        </React.Fragment>
    );
};

export default Streaming;
