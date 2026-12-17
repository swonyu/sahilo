import React, { useEffect, useMemo, useRef, useState } from 'react';
import classNames from 'classnames';
import { t } from 'i18next';
import { Transition } from 'stremio/components';
import { useBinaryState } from 'stremio/common';
import styles from './Indicator.less';

type VideoState = {
    playbackSpeed?: number | null,
    extraSubtitlesDelay?: number | null,
    videoScale?: string | null,
};

type Property = keyof VideoState;

const VIDEO_SCALE_KEYS: Record<string, string> = {
    'contain': 'PLAYER_SCALE_FIT',
    'cover': 'PLAYER_SCALE_CROP',
    'fill': 'PLAYER_SCALE_STRETCH',
};

const LABELS: Record<Property, string> = {
    playbackSpeed: 'PLAYBACK_SPEED',
    extraSubtitlesDelay: 'SUBTITLES_DELAY',
    videoScale: 'VIDEO_SCALE',
};
const PROPERTIES: Property[] = ['playbackSpeed', 'extraSubtitlesDelay', 'videoScale'];

const formatValue = (property: Property, state: VideoState): string | null => {
    switch (property) {
        case 'playbackSpeed':
            return typeof state.playbackSpeed === 'number' && Number.isFinite(state.playbackSpeed) ? `${state.playbackSpeed}x` : null;
        case 'extraSubtitlesDelay':
            return typeof state.extraSubtitlesDelay === 'number' && Number.isFinite(state.extraSubtitlesDelay) ? `${(state.extraSubtitlesDelay / 1000).toFixed(2)}s` : null;
        case 'videoScale':
            return typeof state.videoScale === 'string' && state.videoScale.length > 0 ? t(VIDEO_SCALE_KEYS[state.videoScale] || state.videoScale) : null;
    }
};

type Props = {
    className: string,
    videoState: VideoState,
    disabled: boolean,
};

const Indicator = ({ className, videoState, disabled }: Props) => {
    const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);
    const prevVideoState = useRef<VideoState>(videoState);
    const initialized = useRef<Set<Property>>(new Set(PROPERTIES.filter((property) => formatValue(property, videoState) !== null)));

    const [shown, show, hide] = useBinaryState(false);
    const [current, setCurrent] = useState<Property | null>(null);

    const label = useMemo(() => current === null ? null : t(LABELS[current]), [current]);
    const value = useMemo(() => current === null ? null : formatValue(current, videoState), [current, videoState]);

    useEffect(() => {
        for (const property of PROPERTIES) {
            const prev = prevVideoState.current[property];
            const next = videoState[property];

            if (formatValue(property, videoState) !== null && next !== prev) {
                if (!initialized.current.has(property)) {
                    initialized.current.add(property);
                } else {
                    setCurrent(property);
                    show();

                    if (timeout.current !== null) clearTimeout(timeout.current);
                    timeout.current = setTimeout(hide, 1000);
                }
            }
        }

        prevVideoState.current = videoState;
    }, [videoState, show, hide]);

    useEffect(() => () => {
        if (timeout.current !== null) clearTimeout(timeout.current);
    }, []);

    return (
        <Transition when={shown && !disabled && value !== null} name={'fade'} duration={300}>
            <div className={classNames(className, styles['indicator-container'])}>
                {value !== null && (
                    <div className={styles['indicator']}>
                        <div>{label} {value}</div>
                    </div>
                )}
            </div>
        </Transition>
    );
};

export default Indicator;
