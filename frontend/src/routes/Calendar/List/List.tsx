// Copyright (C) 2017-2024 Smart code 203358507

import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from 'stremio/components';
import { Item, ItemPlaceholder } from './Item';
import styles from './List.less';

type Props = {
    items: CalendarItem[],
    loading: boolean,
    failed: boolean,
    selected: CalendarDate | null,
    monthInfo: CalendarMonthInfo,
    profile: Profile,
    onChange: (date: CalendarDate) => void,
};

const List = ({ items, loading, failed, selected, monthInfo, profile, onChange }: Props) => {
    const { i18n } = useTranslation();
    const arabic = i18n.language?.startsWith('ar');
    const filteredItems = useMemo(() => {
        return items.filter(({ items }) => items.length);
    }, [items]);

    return (
        <div className={styles['list']}>
            {!loading && !failed && items.length > 0 && filteredItems.length === 0 && <div className={styles['empty']}>
                <h2>{arabic ? 'لا توجد حلقات هذا الشهر' : 'No episodes this month'}</h2>
                <p>{arabic ? 'أضف مسلسلات إلى مكتبتك لتظهر حلقاتها القادمة هنا.' : 'Add series to your library to see their upcoming episodes here.'}</p>
                <Button href={'#/discover/https%3A%2F%2Fv3-cinemeta.strem.io%2Fmanifest.json/series/top'} className={styles['discover-link']}>{arabic ? 'اكتشف المسلسلات' : 'Discover series'}</Button>
            </div>}
            {
                (items.length === 0 && !failed) || (loading && filteredItems.length === 0) ?
                    [1, 2, 3].map((index) => (
                        <ItemPlaceholder key={index} />
                    ))
                    :
                    filteredItems.map((item) => (
                        <Item
                            key={item.date.day}
                            {...item}
                            selected={selected}
                            monthInfo={monthInfo}
                            profile={profile}
                            onClick={onChange}
                        />
                    ))
            }
        </div>
    );
};

export default List;
