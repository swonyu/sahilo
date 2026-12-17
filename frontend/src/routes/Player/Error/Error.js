// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const { workspaceUiCopy, localizeUiMessage } = require('stremio/common/workspaceUiCopy');
const { useTranslation } = require('react-i18next');
const PropTypes = require('prop-types');
const classNames = require('classnames');
const { default: Icon } = require('@stremio/stremio-icons/react');
const { Button } = require('stremio/components');
const styles = require('./styles');

const Error = React.forwardRef(({ className, code, message, stream, recovery }, ref) => {
    const { t, i18n } = useTranslation();
    const copy = workspaceUiCopy(i18n.language);

    const [playlist, fileName] = React.useMemo(() => {
        return [
            stream?.deepLinks?.externalPlayer?.playlist,
            stream?.deepLinks?.externalPlayer?.fileName,
        ];
    }, [stream]);

    return (
        <div ref={ref} dir={copy.direction} className={classNames(className, styles['error'])}>
            <div className={styles['error-label']} role={recovery ? 'alert' : undefined} title={recovery ? undefined : message}>{recovery ? localizeUiMessage(recovery.message, i18n.language) : message}</div>
            {recovery ? <React.Fragment>
                <p className={styles['error-sub']}>{copy.recoveryHint}</p>
                <div className={styles['recovery-actions']}>
                    <button type={'button'} onClick={recovery.onChooseSource}>{copy.chooseSource}</button>
                    {recovery.lowerQuality ? <button type={'button'} onClick={recovery.onLowerQuality}>{copy.findLowerQuality(recovery.lowerQuality)}</button> : null}
                </div>
            </React.Fragment> : null}
            {
                !recovery && code === 2 ?
                    <div className={styles['error-sub']} title={t('EXTERNAL_PLAYER_HINT')}>{t('EXTERNAL_PLAYER_HINT')}</div>
                    :
                    null
            }
            {
                !recovery && playlist && fileName ?
                    <Button
                        className={styles['playlist-button']}
                        title={t('PLAYER_OPEN_IN_EXTERNAL')}
                        href={playlist}
                        download={fileName}
                        target={'_blank'}
                    >
                        <Icon className={styles['icon']} name={'ic_downloads'} />
                        <div className={styles['label']}>{t('PLAYER_OPEN_IN_EXTERNAL')}</div>
                    </Button>
                    :
                    null
            }
        </div>
    );
});

Error.propTypes = {
    className: PropTypes.string,
    code: PropTypes.number,
    message: PropTypes.string,
    stream: PropTypes.object,
    recovery: PropTypes.shape({
        message: PropTypes.string.isRequired,
        lowerQuality: PropTypes.number,
        onChooseSource: PropTypes.func.isRequired,
        onLowerQuality: PropTypes.func.isRequired,
    }),
};

module.exports = Error;
