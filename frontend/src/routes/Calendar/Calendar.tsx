// Calendar keeps the app shell mounted while either view loads.
import React from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { MainNavBars } from 'stremio/components';
import LibraryCalendar from './LibraryCalendar';
import ReleasesCalendar from './ReleasesCalendar';
import { releaseCopy } from './releaseCopy';
import styles from './Calendar.less';

const Calendar = () => {
    const { i18n } = useTranslation();
    const copy = releaseCopy(i18n.language);
    const location = useLocation();
    const navigate = useNavigate();
    const { year, month } = useParams();
    const params = new URLSearchParams(location.search);
    const view = params.get('view') === 'library' ? 'library' : 'releases';
    const tabRefs = React.useRef<(HTMLButtonElement | null)[]>([]);
    const selectView = (next: string) => {
        const query = new URLSearchParams(location.search);
        if (next === 'library') query.set('view', 'library');
        else query.delete('view');
        navigate({ pathname: location.pathname, search: query.toString() ? `?${query}` : '' }, { replace: true });
    };
    const onTabKey = (event: React.KeyboardEvent, index: number) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - index;
        selectView(next ? 'library' : 'releases');
        tabRefs.current[next]?.focus();
    };
    return <MainNavBars className={styles['calendar']} route={'calendar'}>
        <div className={styles['workspace']} dir={copy.direction}>
            <div role={'tablist'} aria-label={copy.views} className={styles['tabs']}>
                {(['releases', 'library'] as const).map((name, index) => <button key={name} ref={(node) => { tabRefs.current[index] = node; }}
                    id={`calendar-tab-${name}`} role={'tab'} type={'button'} aria-selected={view === name} aria-controls={`calendar-panel-${name}`}
                    tabIndex={view === name ? 0 : -1} onClick={() => selectView(name)} onKeyDown={(event) => onTabKey(event, index)}>{copy[name]}</button>)}
            </div>
            <div className={styles['panel']} role={'tabpanel'} id={`calendar-panel-${view}`} aria-labelledby={`calendar-tab-${view}`}>
                {view === 'library' ? <LibraryCalendar /> : <ReleasesCalendar initialMonth={year && month ? `${year}-${month.padStart(2, '0')}` : undefined} initialRegion={params.get('region') || 'SA'} />}
            </div>
        </div>
    </MainNavBars>;
};
export default Calendar;
