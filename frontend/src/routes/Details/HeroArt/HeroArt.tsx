// Copyright (C) 2017-2026 Smart code 203358507

import React from 'react';
import classNames from 'classnames';
import Image from 'stremio/components/Image';
import Logo from 'stremio/components/Logo';
import styles from './HeroArt.less';
import { illustrationFor, artworkCopy } from '../../../common/artworkFallback';

type Props = {
    className?: string,
    art: string | null,
    poster?: string | null,
    still?: string | null,
    logo: string | null,
    name: string,
    label?: string | null,
    title?: string | null,
    blurred?: boolean,
};

const renderStillFallback = () => null;

const HeroArt = ({ className, art, poster = null, still = null, logo, name, label = null, title = null, blurred = false }: Props) => (
    <React.Fragment>
        <div className={styles['bar']} aria-hidden={'true'}>
            <div className={styles['bar-content']}>
                <div className={styles['bar-title']}>
                    {
                        typeof title === 'string' ?
                            <div className={styles['bar-text']}>{title}</div>
                            :
                            null
                    }
                    <Logo className={classNames({ [styles['hidden']]: typeof title === 'string' })} logo={logo} name={name} small={true} />
                </div>
            </div>
        </div>
        <header className={classNames(className, styles['hero-art'])} aria-hidden={'true'}>
            <div className={styles['pin']}>
                <div className={styles['art']}>
                    <Image className={styles['image']} src={art ?? undefined} fallbackSrc={poster ?? undefined}
                        alt={''} loading={'eager'} renderFallback={() => <div className={styles['art-placeholder']} style={{ backgroundImage: `url("${illustrationFor(name, 'movie')}")` }}><span className={styles['fallback-label']}>{artworkCopy.illustratedPlaceholder}</span></div>} />
                    {
                        typeof still === 'string' && still.length > 0 ?
                            <Image className={classNames(styles['image'], styles['still'], { [styles['blurred']]: blurred })} src={still} alt={''} loading={'eager'} renderFallback={renderStillFallback} />
                            :
                            null
                    }
                    <div className={styles['scrim']} />
                </div>
            </div>
        </header>
        <div className={styles['copy']}>
            {
                typeof title === 'string' ?
                    <React.Fragment>
                        {
                            typeof label === 'string' && label.length > 0 ?
                                <div className={styles['label']}>{label}</div>
                                :
                                null
                        }
                        <h1 className={styles['title']}>{title}</h1>
                    </React.Fragment>
                    :
                    null
            }
            <Logo className={classNames({ [styles['hidden']]: typeof title === 'string' })} logo={logo} name={name} />
        </div>
    </React.Fragment>
);

export default HeroArt;
