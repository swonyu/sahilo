// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { useTranslation } = require('react-i18next');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { Image } = require('stremio/components');
const { addonCapabilities } = require('../addonCapabilities');
const styles = require('./styles');

const Addon = ({ className, id, name, version, logo, description, types, resources, behaviorHints = {}, installed, readOnly, serverAddons, onInstall, onUninstall, onConfigure, onOpen, onShare, dataset }) => {
    const { t } = useTranslation();
    const displayName = typeof name === 'string' && name.length > 0 ? name : id;
    const capabilities = addonCapabilities(resources, id);
    const [descriptionExpanded, setDescriptionExpanded] = React.useState(false);
    const descriptionId = React.useId();
    const longDescription = typeof description === 'string' && description.length > 220;
    const changeLabel = serverAddons && !behaviorHints.configurationRequired
        ? installed ? 'Remove for everyone' : 'Install for everyone'
        : installed ? t('ADDON_UNINSTALL') : behaviorHints.configurationRequired ? t('ADDON_CONFIGURE') : t('ADDON_INSTALL');
    const onInstallClick = React.useCallback((event) => {
        event.stopPropagation();
        if (typeof onInstall === 'function') {
            onInstall({
                type: 'install',
                nativeEvent: event.nativeEvent,
                reactEvent: event,
                dataset: dataset
            });
        }
    }, [onInstall, dataset]);
    const onUninstallClick = React.useCallback((event) => {
        event.stopPropagation();
        if (typeof onUninstall === 'function') {
            onUninstall({
                type: 'uninstall',
                nativeEvent: event.nativeEvent,
                reactEvent: event,
                dataset: dataset
            });
        }
    }, [onUninstall, dataset]);
    const onOpenClick = React.useCallback((event) => {
        event.stopPropagation();
        if (typeof onOpen === 'function') {
            onOpen({
                type: 'open',
                nativeEvent: event.nativeEvent,
                reactEvent: event,
                dataset: dataset
            });
        }
    }, [onOpen, dataset]);
    const configureButtonOnClick = React.useCallback((event) => {
        event.stopPropagation();
        if (typeof onConfigure === 'function') {
            onConfigure({
                type: 'configure',
                nativeEvent: event.nativeEvent,
                reactEvent: event,
                dataset: dataset
            });
        }
    }, [onConfigure, dataset]);
    const shareButtonOnClick = React.useCallback((event) => {
        event.stopPropagation();
        if (typeof onShare === 'function') {
            onShare({
                type: 'share',
                nativeEvent: event.nativeEvent,
                reactEvent: event,
                dataset: dataset
            });
        }
    }, [onShare, dataset]);
    const renderLogoFallback = React.useCallback(() => (
        <Icon className={styles['icon']} name={'addons'} />
    ), []);
    return (
        <article className={classnames(className, styles['addon-container'])} aria-label={displayName}>
            <div className={styles['logo-container']}>
                <Image
                    className={styles['logo']}
                    src={logo}
                    alt={' '}
                    renderFallback={renderLogoFallback}
                />
            </div>
            <div className={styles['info-container']}>
                <button type={'button'} dir={'auto'} className={styles['name-container']} aria-label={`Details for ${displayName}`} onClick={onOpenClick}>
                    {displayName}
                </button>
                {
                    typeof version === 'string' && version.length > 0 ?
                        <div className={styles['version-container']} title={t('ADDON_VERSION_SHORT', {version})}>{t('ADDON_VERSION_SHORT', {version})}</div>
                        :
                        null
                }
                {
                    Array.isArray(types) && types.length > 0 ?
                        <div className={styles['types-container']}>
                            {
                                types.length === 1 ?
                                    types.join('')
                                    :
                                    types.slice(0, -1).join(', ') + ' & ' + types[types.length - 1]
                            }
                        </div>
                        :
                        null
                }
                {capabilities.length > 0 && <ul className={styles['capabilities']} aria-label={'Provider-declared capabilities'}>
                    {capabilities.map(({ id, label }) => <li key={id}>{label}</li>)}
                </ul>}
                {id === 'org.stremio.watchhub' && <p className={styles['description-container']}>
                    External provider links. A rental, purchase or subscription may be required; availability varies by country.
                </p>}
                {typeof description === 'string' && description.length > 0 && <div className={styles['description-block']}>
                    <p id={descriptionId} dir={'auto'} className={classnames(styles['description-container'], {
                        [styles['description-collapsed']]: longDescription && !descriptionExpanded,
                    })}>{description}</p>
                    {longDescription && <button type={'button'} className={styles['description-toggle']}
                        aria-expanded={descriptionExpanded} aria-controls={descriptionId}
                        aria-label={`${descriptionExpanded ? 'Show less' : 'More details'}: ${displayName}`}
                        onClick={() => setDescriptionExpanded((expanded) => !expanded)}>
                        {descriptionExpanded ? 'Show less' : 'More details'}
                    </button>}
                </div>}
            </div>
            <div className={styles['buttons-container']}>
                {!readOnly && <div className={styles['action-buttons-container']}>
                    {
                        !behaviorHints.configurationRequired && behaviorHints.configurable ?
                            <button type={'button'} className={styles['configure-button-container']} title={t('ADDON_CONFIGURE')} aria-label={`${t('ADDON_CONFIGURE')}: ${displayName}`} onClick={configureButtonOnClick}>
                                <Icon className={styles['icon']} name={'settings'} />
                            </button>
                            :
                            null
                    }
                    <button type={'button'}
                        className={installed ? styles['uninstall-button-container'] : styles['install-button-container']}
                        title={changeLabel}
                        aria-label={`${changeLabel}: ${displayName}`}
                        onClick={installed ? onUninstallClick : behaviorHints.configurationRequired ? configureButtonOnClick : onInstallClick}
                    >
                        <div className={styles['label']}>{changeLabel}</div>
                    </button>
                </div>}
                <button type={'button'} className={styles['share-button-container']} title={t('SHARE_ADDON')} aria-label={`${t('SHARE_ADDON')}: ${displayName}`} onClick={shareButtonOnClick}>
                    <Icon className={styles['icon']} name={'share'} />
                    <div className={styles['label']}>{ t('SHARE_ADDON') }</div>
                </button>
            </div>
        </article>
    );
};

Addon.propTypes = {
    className: PropTypes.string,
    id: PropTypes.string,
    name: PropTypes.string,
    version: PropTypes.string,
    logo: PropTypes.string,
    description: PropTypes.string,
    types: PropTypes.arrayOf(PropTypes.string),
    resources: PropTypes.arrayOf(PropTypes.oneOfType([PropTypes.string, PropTypes.shape({ name: PropTypes.string })])),
    behaviorHints: PropTypes.shape({
        adult: PropTypes.bool,
        configurable: PropTypes.bool,
        configurationRequired: PropTypes.bool,
        p2p: PropTypes.bool,
    }),
    installed: PropTypes.bool,
    readOnly: PropTypes.bool,
    serverAddons: PropTypes.bool,
    onToggle: PropTypes.func,
    onInstall: PropTypes.func,
    onUninstall: PropTypes.func,
    onConfigure: PropTypes.func,
    onOpen: PropTypes.func,
    onShare: PropTypes.func,
    dataset: PropTypes.object
};

module.exports = Addon;
