// Copyright (C) 2017-2026 Smart code 203358507

import React, { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { workspaceUiCopy } from 'stremio/common/workspaceUiCopy';
import Icon from '@stremio/stremio-icons/react';
import { Button, Image } from 'stremio/components';
import styles from './Episode.less';

type Props = CalendarContentItem & {
    hideSpoilers: boolean,
    watched?: boolean,
    onClick?: (event: React.MouseEvent<HTMLDivElement>, target: string) => void,
};

const renderPlaceholder = () => (
    <Icon className={styles['placeholder']} name={'symbol'} />
);

const Episode = ({ name, title, season, episode, poster, background, thumbnail, deepLinks, hideSpoilers, watched = false, onClick }: Props) => {
    const { i18n } = useTranslation();
    const copy = workspaceUiCopy(i18n.language);
    const hidden = hideSpoilers && !watched;
    const onEpisodeClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
        if (onClick) onClick(event, deepLinks.metaDetailsStreams);
    }, [onClick, deepLinks.metaDetailsStreams]);

    const renderPoster = useCallback(() => (
        <Image className={styles['artwork']} src={poster} alt={' '} renderFallback={renderPlaceholder} />
    ), [poster]);

    const renderBackground = useCallback(() => (
        <Image className={styles['artwork']} src={background} alt={' '} renderFallback={renderPoster} />
    ), [background, renderPoster]);

    return (
        <Button className={styles['episode']} href={deepLinks.metaDetailsStreams} onClick={onEpisodeClick}>
            <div className={styles['artwork-container']}>
                <Image
                    className={styles['artwork']}
                    src={hidden ? poster : thumbnail}
                    alt={' '}
                    renderFallback={hidden ? renderPlaceholder : renderBackground}
                />
            </div>
            <div className={styles['info']}>
                <div dir={copy.direction} className={styles['label']}>
                    {copy.episodeLabel(season, episode)}
                </div>
                <div className={styles['name']}>
                    {name}
                </div>
                {
                    title && !hidden ?
                        <div className={styles['title']}>
                            {title}
                        </div>
                        :
                        null
                }
            </div>
        </Button>
    );
};

export default Episode;
