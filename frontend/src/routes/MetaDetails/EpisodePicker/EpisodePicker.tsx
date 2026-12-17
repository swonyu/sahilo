// Copyright (C) 2017-2026 Smart code 203358507

import React, { useCallback, ChangeEvent, KeyboardEvent } from 'react';
import { useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Button, NumberInput } from 'stremio/components';
import useEpisodeSelection from 'stremio/common/episodeSelection';
import styles from './EpisodePicker.less';

type Props = {
    className?: string;
    seriesId: string;
    onSubmit: (season: number, episode: number) => void;
};

const EpisodePicker = ({ className, onSubmit }: Props) => {
    const { t } = useTranslation();
    const { id, videoId } = useParams();
    const { season, episode, setSeason, setEpisode, disabled } = useEpisodeSelection(id, videoId);
    const handleSeasonChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
        setSeason(Number(event.target.value));
    }, [setSeason]);
    const handleEpisodeChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
        setEpisode(Number(event.target.value));
    }, [setEpisode]);
    const handleSubmit = useCallback(() => {
        if (!disabled) onSubmit(season, episode);
    }, [disabled, onSubmit, season, episode]);
    const handleKeyboardSubmit = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
        if (event.defaultPrevented || event.repeat || event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229) return;
        event.preventDefault();
        handleSubmit();
    }, [handleSubmit]);

    return (
        <div className={className}>
            <NumberInput
                min={0}
                step={1}
                inputMode={'numeric'}
                label={t('SEASON')}
                value={season}
                onChange={handleSeasonChange}
                onSubmit={handleKeyboardSubmit}
                showButtons
            />
            <NumberInput
                min={0}
                step={1}
                inputMode={'numeric'}
                label={t('EPISODE')}
                value={episode}
                onChange={handleEpisodeChange}
                onSubmit={handleKeyboardSubmit}
                showButtons
            />
            <Button className={styles['button-container']} onClick={handleSubmit} disabled={disabled}>
                <div className={styles['label']}>{t('SIDEBAR_SHOW_STREAMS')}</div>
            </Button>
        </div>
    );
};

export default EpisodePicker;
