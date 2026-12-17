// Copyright (C) 2017-2024 Smart code 203358507

import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import Episode from '../Episode';
import styles from './Details.less';

type Props = {
    selected: CalendarDate | null,
    items: CalendarItem[],
    hideSpoilers: boolean,
    loading: boolean,
    failed: boolean,
    onReload: () => void,
};

const Details = ({ selected, items, hideSpoilers, loading, failed, onReload }: Props) => {
    const { t, i18n } = useTranslation();
    const arabic = i18n.language?.startsWith('ar');
    const videos = useMemo(() => {
        return items.find(({ date }) => date.day === selected?.day)?.items ?? [];
    }, [selected, items]);

    return (
        <div className={styles['details']}>
            {(failed || loading) && <div className={styles['notice']} role={'status'}>
                <p>{failed ?
                    (arabic ? 'تعذّر تحميل بعض تفاصيل الحلقات. أعد تحميل التقويم للمحاولة مجددًا.' : 'Some episode details could not load. Reload the calendar to try again.') :
                    (arabic ? 'جارٍ تحميل تفاصيل الحلقات…' : 'Loading episode details…')
                }</p>
                {failed && <button type={'button'} onClick={onReload}>{arabic ? 'إعادة تحميل التقويم' : 'Reload calendar'}</button>}
            </div>}
            {
                videos.map((video) => (
                    <Episode key={video.id} {...video} hideSpoilers={hideSpoilers} />
                ))
            }
            {
                !videos.length && !loading && !failed ?
                    <div className={styles['placeholder']}>
                        {t('CALENDAR_NO_NEW_EPISODES')}
                    </div>
                    :
                    null
            }
        </div>
    );
};

export default Details;
