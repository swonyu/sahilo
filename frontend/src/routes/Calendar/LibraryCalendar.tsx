// Copyright (C) 2017-2024 Smart code 203358507

import { useTranslation } from 'react-i18next';
import React, { useMemo, useState } from 'react';
import { useParams } from 'react-router';
import { useMediaQuery, useProfile, withCoreSuspender } from 'stremio/common';
import screenSizes from 'stremio/common/screen-sizes.less';
import { BottomSheet } from 'stremio/components';
import Selector from './Selector';
import Table from './Table';
import List from './List';
import Details from './Details';
import Placeholder from './Placeholder';
import useCalendar from './useCalendar';
import useCalendarDate from './useCalendarDate';
import styles from './Calendar.less';
import classNames from 'classnames';
import useWorkspaceAccess from 'stremio/common/useWorkspaceAccess';

const LibraryCalendar = () => {
    const { i18n } = useTranslation();
    const arabic = i18n.language?.startsWith('ar');
    const { year, month } = useParams();
    const urlParams = React.useMemo(() => ({
        year,
        month
    }), [year, month]);
    const calendar = useCalendar(urlParams);
    const profile = useProfile();
    const workspace = useWorkspaceAccess();

    const { toDayMonth } = useCalendarDate(profile);

    const [selected, setSelected] = useState<CalendarDate | null>(null);
    const detailsInSheet = useMediaQuery(`(max-width: ${screenSizes.small}) and (orientation: portrait), (max-width: ${screenSizes.xsmall}) and (orientation: landscape)`);

    const detailsTitle = useMemo(() => toDayMonth(selected), [selected, toDayMonth]);

    const loading = calendar.metaItems.some(({ type }) => type === 'Loading');
    const failed = calendar.metaItems.some(({ type }) => type === 'Err');

    const onReload = () => window.location.reload();

    const onDetailsClose = () => {
        setSelected(null);
    };

    return (
        <>
            {
                profile.auth !== null || workspace ?
                    <div className={classNames(styles['content'], 'animation-fade-in')}>
                        <div className={styles['main']}>
                            <Selector
                                selected={calendar.selected}
                                selectable={calendar.selectable}
                                profile={profile}
                            />
                            {failed && <div className={styles['metadata-error']}>
                                <p role={'status'}>{arabic ? 'تعذّر تحميل بعض تفاصيل الحلقات. أعد تحميل الصفحة للمحاولة مجددًا.' : 'Some episode details could not load. Reload this page to try again.'}</p>
                                <button type={'button'} onClick={onReload}>{arabic ? 'إعادة تحميل التقويم' : 'Reload calendar'}</button>
                            </div>}
                            <Table
                                items={calendar.items}
                                selected={selected}
                                monthInfo={calendar.monthInfo}
                                onChange={setSelected}
                            />
                        </div>
                        <List
                            items={calendar.items}
                            loading={loading}
                            failed={failed}
                            selected={selected}
                            monthInfo={calendar.monthInfo}
                            profile={profile}
                            onChange={setSelected}
                        />
                        <BottomSheet title={detailsTitle} show={detailsInSheet && !!selected} onCloseRequest={onDetailsClose}>
                            <Details
                                selected={selected}
                                items={calendar.items}
                                hideSpoilers={profile.settings.hideSpoilers}
                                loading={loading}
                                failed={failed}
                                onReload={onReload}
                            />
                        </BottomSheet>
                    </div>
                    :
                    <Placeholder />
            }
        </>
    );
};

const CalendarFallback = () => {
    const { i18n } = useTranslation();
    return <p role={'status'}>{i18n.language?.startsWith('ar') ? 'جارٍ تحميل تقويم مكتبتك…' : 'Loading your library calendar…'}</p>;
};

export default withCoreSuspender(LibraryCalendar, CalendarFallback);
