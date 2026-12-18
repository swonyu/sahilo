// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const { workspaceUiCopy } = require('stremio/common/workspaceUiCopy');
const { useNavigate } = require('react-router');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { useTranslation } = require('react-i18next');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { useCore } = require('stremio/core');
const { Button } = require('stremio/components');
const { useFullscreen } = require('stremio/common/Fullscreen');
const useProfile = require('stremio/common/useProfile');
const usePWA = require('stremio/common/usePWA');
const { default: useInstallPrompt } = require('stremio/common/useInstallPrompt');
const { default: usePlayUrl } = require('stremio/common/usePlayUrl');
const useToast = require('stremio/common/Toast/useToast');
const { withCoreSuspender } = require('stremio/common/CoreSuspender');
const useStreamingServer = require('stremio/common/useStreamingServer');
const styles = require('./styles');
const { servicesCopy } = require('stremio/routes/StreamingServices/servicesCopy');
const { default: useWorkspaceAccess } = require('stremio/common/useWorkspaceAccess');
const websiteAvatar = require('stremio/common/websiteAvatar');
const { cinemaActive } = require('stremio/common/remoteSources');
const { isWebsiteAccount } = require('stremio/core/accountStorage');
const { canAccessAddons } = require('stremio/common/addonsAccess');

const NavMenuContent = ({ onClick, onAccountRequested }) => {
    const { t, i18n } = useTranslation();
    const copy = workspaceUiCopy(i18n.language);
    const navigate = useNavigate();
    const core = useCore();
    const profile = useProfile();
    const workspace = useWorkspaceAccess();
    const showReading = workspace && !cinemaActive();
    const showAddons = canAccessAddons({ websiteAccount: isWebsiteAccount(), workspaceAccess: workspace });
    const streamingServer = useStreamingServer();
    const { handlePlayUrl } = usePlayUrl();
    const toast = useToast();
    const [fullscreen, requestFullscreen, exitFullscreen, , supported] = useFullscreen();
    const [, isAndroidPWA] = usePWA();
    const install = useInstallPrompt();
    const streamingServerWarningDismissed = React.useMemo(() => {
        if (isWebsiteAccount()) return true;
        return streamingServer.settings !== null && streamingServer.settings.type === 'Ready' || (
            !isNaN(profile.settings.streamingServerWarningDismissed.getTime()) &&
            profile.settings.streamingServerWarningDismissed.getTime() > Date.now()
        );
    }, [profile.settings, streamingServer.settings]);
    const logoutButtonOnClick = React.useCallback(() => {
        core.transport.dispatch({
            action: 'Ctx',
            args: {
                action: 'Logout'
            }
        });
    }, [core.transport]);
    const onPlayMagnetLinkClick = React.useCallback(async () => {
        try {
            const clipboardText = await navigator.clipboard.readText();
            const handled = await handlePlayUrl(clipboardText);
            if (!handled) {
                toast.show({
                    type: 'error',
                    title: copy.clipboardInvalid,
                    timeout: 5000
                });
            }
        } catch(e) {
            console.error(e);
        }
    }, [handlePlayUrl, toast, copy]);
    const handleAuth = React.useCallback(() => {
        return profile.auth !== null
            ? logoutButtonOnClick()
            : navigate('/intro?cloud=1&form=login');
    }, [profile.auth, logoutButtonOnClick, navigate]);

    return (
        <div dir={copy.direction} className={classnames(styles['nav-menu-container'], 'animation-fade-in', { [styles['with-warning']]: !streamingServerWarningDismissed } )} onClick={onClick}>
            <div className={styles['user-info-container']}>
                <div
                    className={styles['avatar-container']}
                    style={workspace ? websiteAvatar(workspace.avatar) : {
                        backgroundImage: profile.auth === null ?
                            `url('${require('/assets/images/anonymous.png')}')`
                            :
                            profile.auth.user.avatar ?
                                `url('${profile.auth.user.avatar}')`
                                :
                                `url('${require('/assets/images/default_avatar.png')}')`
                    }}
                />
                <div className={styles['user-info-details']}>
                    <div className={styles['email-container']}>
                        <div className={styles['email-label']}>{workspace?.username ?? (profile.auth === null ? t('ANONYMOUS_USER') : profile.auth.user.email)}</div>
                    </div>
                    <Button className={styles['logout-button-container']} href={workspace ? '/logout' : undefined} title={workspace ? copy.signOutWebsite : profile.auth === null ? `${t('LOG_IN')} / ${t('SIGN_UP')}` : t('LOG_OUT')} onClick={workspace ? undefined : handleAuth}>
                        <div className={styles['logout-label']}>{workspace ? copy.signOut : profile.auth === null ? `${t('LOG_IN')} / ${t('SIGN_UP')}` : t('LOG_OUT')}</div>
                    </Button>
                </div>
            </div>
            {
                (supported && !isAndroidPWA) || install !== null ?
                    <div className={styles['nav-menu-section']}>
                        {
                            supported && !isAndroidPWA ?
                                <Button className={styles['nav-menu-option-container']} title={fullscreen ? t('EXIT_FULLSCREEN') : t('ENTER_FULLSCREEN')} onClick={fullscreen ? exitFullscreen : requestFullscreen}>
                                    <Icon className={styles['icon']} name={fullscreen ? 'minimize' : 'maximize'} />
                                    <div className={styles['nav-menu-option-label']}>{fullscreen ? t('EXIT_FULLSCREEN') : t('ENTER_FULLSCREEN')}</div>
                                </Button>
                                :
                                null
                        }
                        {
                            install !== null ?
                                <Button className={styles['nav-menu-option-container']} title={t('INSTALL_APP')} onClick={install}>
                                    <Icon className={styles['icon']} name={'download'} />
                                    <div className={styles['nav-menu-option-label']}>{t('INSTALL_APP')}</div>
                                </Button>
                                :
                                null
                        }
                    </div>
                    :
                    null
            }
            <div className={styles['nav-menu-section']}>
                <Button className={styles['nav-menu-option-container']} href={'#/services'} title={servicesCopy(i18n.language).title}>
                    <div className={styles['nav-menu-option-label']}>{servicesCopy(i18n.language).title}</div>
                </Button>
                {showReading ? <Button className={styles['nav-menu-option-container']} href={'#/books'} title={copy.books}>
                    <div className={styles['nav-menu-option-label']}>{copy.books}</div>
                </Button> : null}
                {showReading ? <Button className={styles['nav-menu-option-container']} href={'#/manga'} title={copy.manga}>
                    <div className={styles['nav-menu-option-label']}>{copy.manga}</div>
                </Button> : null}
                <Button className={styles['nav-menu-option-container']} href={'#/calendar'} title={t('Calendar')}>
                    <Icon className={styles['icon']} name={'calendar'} />
                    <div className={styles['nav-menu-option-label']}>{t('Calendar')}</div>
                </Button>
                {workspace?.atlas ? <Button className={styles['nav-menu-option-container']} href={'/requests'} title={copy.accessRequests}>
                    <div className={styles['nav-menu-option-label']}>{copy.accessRequests}</div>
                </Button> : null}
                {workspace?.atlas ? <Button className={styles['nav-menu-option-container']} href={'/atlas/'} title={copy.atlasDashboard}>
                    <div className={styles['nav-menu-option-label']}>{copy.atlasDashboard}</div>
                </Button> : null}
                {workspace ? <Button className={styles['nav-menu-option-container']} onClick={onAccountRequested} title={copy.accountPassword}>
                    <div className={styles['nav-menu-option-label']}>{copy.accountPassword}</div>
                </Button> : null}
                <Button className={styles['nav-menu-option-container']} title={ t('SETTINGS') } href={'#/settings'}>
                    <Icon className={styles['icon']} name={'settings'} />
                    <div className={styles['nav-menu-option-label']}>{ t('SETTINGS') }</div>
                </Button>
                {showAddons ? <Button className={styles['nav-menu-option-container']} title={ t('ADDONS') } href={'#/addons'}>
                    <Icon className={styles['icon']} name={'addons-outline'} />
                    <div className={styles['nav-menu-option-label']}>{ t('ADDONS') }</div>
                </Button> : null}
                <Button className={styles['nav-menu-option-container']} title={ t('PLAY_URL_MAGNET_LINK') } onClick={onPlayMagnetLinkClick}>
                    <Icon className={styles['icon']} name={'magnet-link'} />
                    <div className={styles['nav-menu-option-label']}>{ t('PLAY_URL_MAGNET_LINK') }</div>
                </Button>
                <Button className={styles['nav-menu-option-container']} title={ t('HELP_FEEDBACK') } href={workspace ? '/feedback' : 'https://stremio.zendesk.com/'} target={'_blank'} rel={'noopener noreferrer'}>
                    <Icon className={styles['icon']} name={'help'} />
                    <div className={styles['nav-menu-option-label']}>{ t('HELP_FEEDBACK') }</div>
                </Button>
            </div>
            <div className={styles['nav-menu-section']}>
                <Button className={styles['nav-menu-option-container']} title={ t('TERMS_OF_SERVICE') } href={'https://www.stremio.com/tos'} target={'_blank'}>
                    <div className={styles['nav-menu-option-label']}>{ t('TERMS_OF_SERVICE') }</div>
                </Button>
                <Button className={styles['nav-menu-option-container']} title={ t('PRIVACY_POLICY') } href={'https://www.stremio.com/privacy'} target={'_blank'}>
                    <div className={styles['nav-menu-option-label']}>{ t('PRIVACY_POLICY') }</div>
                </Button>
                {
                    profile.auth !== null ?
                        <Button className={styles['nav-menu-option-container']} title={ t('USER_PANEL') } href={'https://www.stremio.com/acc-settings'} target={'_blank'}>
                            <div className={styles['nav-menu-option-label']}>{ t('USER_PANEL') }</div>
                        </Button>
                        :
                        null
                }
            </div>
        </div>
    );
};

NavMenuContent.propTypes = {
    onAccountRequested: PropTypes.func,
    onClick: PropTypes.func
};

const NavMenuContentFallback = () => (
    <div className={styles['nav-menu-container']} />
);

module.exports = withCoreSuspender(NavMenuContent, NavMenuContentFallback);
