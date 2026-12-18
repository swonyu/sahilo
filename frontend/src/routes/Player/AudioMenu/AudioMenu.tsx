import React, { forwardRef, memo, MouseEvent, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import classNames from 'classnames';
import { languages } from 'stremio/common';
import { Button } from 'stremio/components';
import styles from './AudioMenu.less';

type Props = {
    className: string,
    selectedAudioTrackId: string | null,
    audioTracks: AudioTrack[],
    onAudioTrackSelected: (id: string) => void,
};

// Match display language with the supported regional/script forms used for selection.
// Missing metadata must not reach languages.find(undefined), which can match absent aliases.
const audioLanguageLabel = (value?: string | null) => {
    if (typeof value !== 'string') return null;
    const code = value.trim().replace(/_/g, '-');
    if (!code || code.toLowerCase() === 'und') return null;
    const exact = languages.find(code) ?? languages.find(code.toLowerCase());
    if (exact) return exact.label;
    try {
        const locale = new Intl.Locale(code);
        const candidates = [locale.baseName,
            locale.script ? `${locale.language}-${locale.script}` : null,
            locale.region ? `${locale.language}-${locale.region}` : null,
            locale.language];
        for (const candidate of candidates) {
            const language = candidate ? languages.find(candidate) : undefined;
            if (language) return language.label;
        }
    } catch { /* An undeclared or malformed tag has no readable language name. */ }
    return null;
};

const AudioMenu = memo(forwardRef<HTMLDivElement, Props>(({ className, selectedAudioTrackId, audioTracks, onAudioTrackSelected }: Props, ref) => {
    const { t } = useTranslation();

    const onAudioTrackClick = useCallback(({ currentTarget }: MouseEvent) => {
        const id = currentTarget.getAttribute('data-id')!;
        if (onAudioTrackSelected) onAudioTrackSelected(id);
    }, [onAudioTrackSelected]);

    const onMouseDown = (event: MouseEvent) => {
        // @ts-expect-error: Property 'audioMenuClosePrevented' does not exist on type 'MouseEvent'.
        event.nativeEvent.audioMenuClosePrevented = true;
    };

    return (
        <div ref={ref} className={classNames(className, styles['audio-menu'])} onMouseDown={onMouseDown}>
            <div className={styles['container']}>
                <div className={styles['header']}>
                    { t('AUDIO_TRACKS') }
                </div>
                <div className={styles['list']}>
                    {
                        audioTracks.map(({ id, label, lang }, index) => {
                            const language = audioLanguageLabel(lang);
                            const name = typeof label === 'string' && label.trim() ? label.trim()
                                : t('PLAYER_AUDIO_TRACK_NUMBER', { number: index + 1, defaultValue: 'Audio track {{number}}' });
                            const accessibleName = language ? `${language}: ${name}` : name;
                            return <Button
                                key={id}
                                title={accessibleName}
                                aria-label={accessibleName}
                                aria-pressed={selectedAudioTrackId === id}
                                className={classNames(styles['option'], { 'selected': selectedAudioTrackId === id })}
                                data-id={id}
                                onClick={onAudioTrackClick}
                            >
                                <div className={styles['info']}>
                                    <div className={styles['lang']} dir={'auto'}>
                                        {language ?? name}
                                    </div>
                                    {language && <div className={styles['label']} dir={'auto'}>
                                        {name}
                                    </div>}
                                </div>
                                {
                                    selectedAudioTrackId === id ?
                                        <div className={styles['icon']} aria-hidden={true} />
                                        :
                                        null
                                }
                            </Button>;
                        })
                    }
                </div>
            </div>
        </div>
    );
}));

export default AudioMenu;
