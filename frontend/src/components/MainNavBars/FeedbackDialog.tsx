import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { sourceLanguage } from 'stremio/translations/sourceLanguage';
import styles from './FeedbackDialog.less';

type Props = { onClose: () => void };

export default function FeedbackDialog({ onClose }: Props) {
    const { t } = useTranslation('streamioSources', { lng: sourceLanguage() });
    const dialog = useRef<HTMLDialogElement>(null);
    const frame = useRef<HTMLIFrameElement>(null);
    useEffect(() => {
        const element = dialog.current;
        const previousFocus = document.activeElement as HTMLElement | null;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        element?.showModal();
        const onMessage = (event: MessageEvent) => {
            if (event.origin === window.location.origin && event.source === frame.current?.contentWindow &&
                event.data?.type === 'streamio:feedback-close') onClose();
        };
        window.addEventListener('message', onMessage);
        return () => {
            window.removeEventListener('message', onMessage);
            document.body.style.overflow = previousOverflow;
            element?.close();
            previousFocus?.focus();
        };
    }, [onClose]);
    const requestClose = (event: React.SyntheticEvent) => {
        event.preventDefault();
        if (!frame.current?.contentDocument?.querySelector('#feedback-form')) { onClose(); return; }
        frame.current?.contentWindow?.postMessage({ type: 'streamio:feedback-request-close' }, window.location.origin);
    };
    return createPortal(
        <dialog ref={dialog} className={styles['feedback-dialog']} aria-label={t('feedback.send')} onCancel={requestClose}>
            <button type={'button'} className={styles['close-button']} aria-label={t('feedback.close')} onClick={requestClose}>×</button>
            <iframe ref={frame} title={t('feedback.send')} src={'/feedback?embed=1'} allow={'microphone'} />
        </dialog>, document.body
    );
}
