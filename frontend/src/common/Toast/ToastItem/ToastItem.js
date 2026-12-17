// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const { useTranslation } = require('react-i18next');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: Icon } = require('@stremio/stremio-icons/react');
const styles = require('./styles');

// Native notification buttons must not also activate the player's global shortcuts.
const isolateActivation = (event) => {
    if (event.key === ' ' || event.key === 'Spacebar' || event.key === 'Enter') event.stopPropagation();
};
const isolatePointer = (event) => event.stopPropagation();

const ToastItem = ({ title, message, dataset, onSelect, onClose, ...props }) => {
    const { t } = useTranslation();
    const type = React.useMemo(() => {
        return ['success', 'alert', 'info', 'error'].includes(props.type) ?
            props.type
            :
            'success';
    }, [props.type]);
    const icon = React.useMemo(() => {
        return typeof props.icon === 'string' ? props.icon :
            type === 'success' ? 'checkmark' :
                type === 'error' ? 'close' :
                    type === 'info' ? 'about' :
                        null;
    }, [type, props.icon]);
    const toastOnClick = React.useCallback((event) => {
        if (!event.nativeEvent.selectToastPrevented && typeof onSelect === 'function') {
            onSelect({
                type: 'select',
                dataset: dataset,
                reactEvent: event,
                nativeEvent: event.nativeEvent
            });
        }
        if (!event.nativeEvent.closeToastPrevented && typeof onClose === 'function') {
            onClose({
                type: 'close',
                dataset: dataset,
                reactEvent: event,
                nativeEvent: event.nativeEvent
            });
        }
    }, [dataset, onSelect, onClose]);
    const closeButtonOnClick = React.useCallback((event) => {
        event.stopPropagation();
        event.nativeEvent.selectToastPrevented = true;
        if (typeof onClose === 'function') {
            onClose({
                type: 'close',
                dataset: dataset,
                reactEvent: event,
                nativeEvent: event.nativeEvent
            });
        }
    }, [dataset, onClose]);
    return (
        <div className={classnames(styles['toast-item-container'], styles[type])}
            onWheel={isolatePointer} onMouseDown={isolatePointer}
            role={type === 'error' || type === 'alert' ? 'alert' : 'status'} aria-atomic={'true'}>
            <button type={'button'} className={styles['content-button']}
                tabIndex={typeof onSelect === 'function' ? 0 : -1} onClick={toastOnClick}
                onMouseDown={isolatePointer} onKeyDown={isolateActivation} onKeyUp={isolateActivation}>
                {
                    typeof icon === 'string' && icon.length > 0 ?
                        <span className={styles['icon-container']} aria-hidden={'true'}>
                            <Icon className={styles['icon']} name={icon} />
                        </span>
                        :
                        null
                }
                <span className={styles['info-container']}>
                    {
                        typeof title === 'string' && title.length > 0 ?
                            <span className={styles['title-container']}>{title}</span>
                            :
                            null
                    }
                    {
                        typeof message === 'string' && message.length > 0 ?
                            <span className={styles['message-container']}>{message}</span>
                            :
                            null
                    }
                </span>
            </button>
            <button type={'button'} className={styles['close-button-container']}
                aria-label={t('BUTTON_CLOSE')} title={t('BUTTON_CLOSE')} onClick={closeButtonOnClick}
                onMouseDown={isolatePointer} onKeyDown={isolateActivation} onKeyUp={isolateActivation}>
                <Icon className={styles['icon']} name={'close'} />
            </button>
        </div>
    );
};

ToastItem.propTypes = {
    type: PropTypes.oneOf(['success', 'alert', 'info', 'error']),
    title: PropTypes.string,
    message: PropTypes.string,
    icon: PropTypes.string,
    dataset: PropTypes.object,
    onSelect: PropTypes.func,
    onClose: PropTypes.func
};

module.exports = ToastItem;
