const React = require('react');
const PropTypes = require('prop-types');
const { useTranslation } = require('react-i18next');
const { useNavigateWithOrigin } = require('stremio-router');
const { releaseCopy } = require('./releaseCopy');
const { REGIONS, KINDS, localDate, validMonth, shiftMonth, monthBounds, monthDays, eventDay, eventDateLabel, displayDate, eventDateStatus, marketScope, inCoverage,
    pruneSnapshot, degradeSnapshot, stampLabel, viewerTimeZone } = require('./releasePolicy');
const { loadReleases, TTL } = require('./releaseClient');
const styles = require('./ReleasesCalendar.less');
const LanguageReleases = require('./LanguageReleases');

const CLOCK_INTERVAL = 60 * 1000;
// After a failed or timed-out request, keep a still-valid same-window result (marked stale) and remove an expired one.
const degradeResult = (current, key, now) => {
    if (!current || current.key !== key) return current;
    const data = degradeSnapshot(current.data, now);
    return data ? { key, data } : null;
};

const ReleasesCalendar = ({ initialMonth, initialRegion = 'SA' }) => {
    const { i18n } = useTranslation();
    const language = i18n.language?.toLowerCase().startsWith('ar') ? 'ar' : 'en';
    const copy = releaseCopy(language);
    const { navigateWithOrigin } = useNavigateWithOrigin();
    // Device clock, refreshed once a minute while the page is visible (and on focus/visibility), independent of the network.
    const [clock, setClock] = React.useState(Date.now());
    const today = localDate(new Date(clock));
    const bounds = monthBounds(new Date(clock));
    const startingMonth = validMonth(initialMonth) && initialMonth >= bounds.min && initialMonth <= bounds.max ? initialMonth : today.slice(0, 7);
    // While following Today the window advances with the device date. Choosing a month or day pins it; Today opts back in.
    const [view, setView] = React.useState({ follow: startingMonth === today.slice(0, 7), month: startingMonth, start: startingMonth === today.slice(0, 7) ? today : `${startingMonth}-01` });
    const following = view.follow || view.month < bounds.min || view.month > bounds.max;
    const month = following ? today.slice(0, 7) : view.month;
    const start = following ? today : view.start;
    const [region, setRegion] = React.useState(REGIONS.includes(initialRegion) ? initialRegion : 'SA');
    const [kind, setKind] = React.useState('all');
    const [pagination, setPagination] = React.useState({ key: '', limit: 24 });
    const [refresh, setRefresh] = React.useState(0);
    const [result, setResult] = React.useState(null);
    const [request, setRequest] = React.useState({ key: '', status: 'loading' });
    const forceRef = React.useRef(false);
    const lastRequestRef = React.useRef(0);
    const daysRef = React.useRef(null);
    const zone = viewerTimeZone() || 'UTC';
    const requestKey = `${month}:${region}:${start}:${zone}`;
    // Expired rows disappear on the next render even when no request is made or one never finishes.
    const data = result?.key === requestKey ? pruneSnapshot(result.data, clock) : null;
    const status = request.key === requestKey ? request.status : 'loading';
    React.useEffect(() => {
        let active = true;
        lastRequestRef.current = Date.now();
        const controller = new AbortController();
        const force = forceRef.current;
        forceRef.current = false;
        setRequest({ key: requestKey, status: 'loading' });
        const timer = setTimeout(() => {
            if (!active) return;
            setClock(Date.now());
            setResult((current) => degradeResult(current, requestKey, Date.now()));
            setRequest({ key: requestKey, status: 'failed' });
            controller.abort();
        }, 30000);
        loadReleases({ month, region, start, timeZone: zone, signal: controller.signal, force })
            .then((response) => {
                if (!active || controller.signal.aborted) return;
                setClock(Date.now());
                setResult({ key: requestKey, data: response });
                setRequest({ key: requestKey, status: response.statusOnly ? 'failed' : 'ready' });
            }).catch((error) => {
                if (!active || controller.signal.aborted) return;
                setClock(Date.now());
                setResult((current) => error.cached ? { key: requestKey, data: error.cached } : degradeResult(current, requestKey, Date.now()));
                setRequest({ key: requestKey, status: 'failed' });
            }).finally(() => clearTimeout(timer));
        return () => { active = false; clearTimeout(timer); controller.abort(); };
    }, [month, region, start, zone, refresh, requestKey]);
    React.useEffect(() => {
        let timer;
        const refreshVisible = () => {
            if (document.hidden || Date.now() - lastRequestRef.current < TTL) return;
            forceRef.current = true;
            setRefresh((value) => value + 1);
        };
        const schedule = () => {
            clearTimeout(timer);
            if (!document.hidden) timer = setTimeout(() => { refreshVisible(); schedule(); }, 10 * 60 * 1000);
        };
        const onVisibility = () => { refreshVisible(); schedule(); };
        document.addEventListener('visibilitychange', onVisibility);
        window.addEventListener('focus', refreshVisible);
        schedule();
        return () => {
            clearTimeout(timer);
            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('focus', refreshVisible);
        };
    }, [requestKey]);
    React.useEffect(() => {
        // Visible-only minute clock: labels, retained-row expiry and the Today window follow the device date.
        let timer;
        const sync = () => { if (!document.hidden) setClock(Date.now()); };
        const schedule = () => {
            clearTimeout(timer);
            if (!document.hidden) timer = setTimeout(() => { sync(); schedule(); }, CLOCK_INTERVAL);
        };
        const onVisibility = () => { sync(); schedule(); };
        document.addEventListener('visibilitychange', onVisibility);
        window.addEventListener('focus', sync);
        schedule();
        return () => {
            clearTimeout(timer);
            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('focus', sync);
        };
    }, []);
    const changeMonth = (next) => {
        if (!validMonth(next) || next < bounds.min || next > bounds.max) return;
        setView({ follow: false, month: next, start: next === today.slice(0, 7) ? today : `${next}-01` });
    };
    const retry = () => { forceRef.current = true; setRefresh((value) => value + 1); };
    const allEvents = (data?.events || []).filter((event) => inCoverage(event, data.coverage, month));
    const events = allEvents.filter((event) => kind === 'all' || event.kind === kind);
    const byDay = new Map();
    for (const event of events) {
        const day = eventDay(event);
        byDay.set(day, [...(byDay.get(day) || []), event]);
    }
    const pageKey = `${requestKey}:${kind}`;
    const renderLimit = pagination.key === pageKey ? pagination.limit : 24;
    const shownEvents = [...events].sort((a, b) => eventDay(a).localeCompare(eventDay(b)) || (a.startsAt || '').localeCompare(b.startsAt || '')).slice(0, renderLimit);
    const shownByDay = new Map();
    for (const event of shownEvents) {
        const day = eventDay(event);
        shownByDay.set(day, [...(shownByDay.get(day) || []), event]);
    }
    const groups = [...shownByDay];
    const days = monthDays(month);
    const moveDayFocus = (event, day) => {
        const actualDays = days.filter(Boolean);
        let offset;
        if (event.key === 'ArrowRight') offset = copy.direction === 'rtl' ? -1 : 1;
        if (event.key === 'ArrowLeft') offset = copy.direction === 'rtl' ? 1 : -1;
        if (event.key === 'ArrowDown') offset = 7;
        if (event.key === 'ArrowUp') offset = -7;
        let index = actualDays.indexOf(day);
        if (event.key === 'Home') index = 0;
        else if (event.key === 'End') index = actualDays.length - 1;
        else if (offset !== undefined) index = Math.max(0, Math.min(actualDays.length - 1, index + offset));
        else return;
        event.preventDefault();
        daysRef.current?.querySelector(`[data-date="${actualDays[index]}"]`)?.focus();
    };
    const partial = data?.sources.some((source) => !source.pending && source.status !== 'ok');
    const moviesPending = data?.sources.some((source) => source.id === 'cinemeta' && source.pending);
    const covered = (day) => data?.coverage.from && data?.coverage.to && day >= data.coverage.from && day <= data.coverage.to;
    const retained = data && !data.stale ? events.filter((event) => event.stale).length : 0;
    // Freshness is about when the sources were last asked; it is separate from which market a date belongs to.
    const nextRefreshMs = data?.nextRefreshAt ? Date.parse(data.nextRefreshAt) : NaN;
    const nextRefresh = !data?.nextRefreshAt ? '' : nextRefreshMs > clock ? copy.nextRefresh(stampLabel(data.nextRefreshAt, language)) : copy.refreshDue;
    return <div className={styles['releases']} dir={copy.direction}>
        <div className={styles['intro']}><p>{copy.intro}</p><p>{copy.disclaimer}</p></div>
        <LanguageReleases month={month} />
        <div className={styles['controls']}>
            <div className={styles['month-controls']}>
                <label>{copy.month}<input type={'month'} value={month} min={bounds.min} max={bounds.max} onChange={(event) => changeMonth(event.target.value)} /></label>
                <button type={'button'} onClick={() => changeMonth(shiftMonth(month, -1))} disabled={month <= bounds.min} aria-label={copy.previous}>{copy.previous}</button>
                <button type={'button'} onClick={() => changeMonth(shiftMonth(month, 1))} disabled={month >= bounds.max} aria-label={copy.next}>{copy.next}</button>
                <button type={'button'} onClick={() => setView({ follow: true, month: today.slice(0, 7), start: today })}>{copy.today}</button>
            </div>
            <label>{copy.region}<select value={region} onChange={(event) => setRegion(event.target.value)}>{REGIONS.map((value) => <option key={value} value={value}>{copy.regions[value]}</option>)}</select></label>
            <label>{copy.kind}<select value={kind} onChange={(event) => setKind(event.target.value)}>{['all', ...KINDS].map((value) => <option key={value} value={value}>{copy.kinds[value]}</option>)}</select></label>
            <button type={'button'} onClick={retry} disabled={status === 'loading'}>{copy.refresh}</button>
        </div>
        <div className={styles['status']} role={'status'} aria-live={'polite'} aria-atomic={'true'}>
            {status === 'loading' && <p>{copy.loading}</p>}
            {status === 'failed' && <p>{copy.failed}</p>}
            {result?.key === requestKey && !data && status !== 'loading' && <p>{copy.expired}</p>}
            {data?.stale && <p>{copy.stale}</p>}
            {retained > 0 && <p>{copy.retainedEvents(retained)}</p>}
            {partial && <p>{copy.partial}</p>}
            {status !== 'loading' && data && !data.statusOnly && <p>{copy.count(events.length)}</p>}
        </div>
        {status === 'failed' && <button type={'button'} onClick={retry}>{copy.retry}</button>}
        {data?.fetchedAt && <p className={styles['freshness']}>{copy.fetched(stampLabel(data.fetchedAt, language))}{nextRefresh ? ` · ${nextRefresh}` : ''}</p>}
        <details className={styles['sources']}>
            <summary><span>{copy.sources}</span><span className={styles['coverage-window']}>{data?.coverage.from && data?.coverage.to
                ? `${displayDate(data.coverage.from, language, { month: 'short', day: 'numeric' })} – ${displayDate(data.coverage.to, language, { month: 'short', day: 'numeric' })}` : copy.noCoverage}</span></summary>
            <p>{copy.autoRefresh}</p>
            <p>{copy.coverage}: {data?.coverage.from && data?.coverage.to ? `${displayDate(data.coverage.from, language)} – ${displayDate(data.coverage.to, language)}` : copy.noCoverage}</p>
            {data?.coverage.note && <p dir={'auto'}>{data.coverage.note === 'episode-week-and-movie-month' ? copy.coverageNote : data.coverage.note}</p>}
            {data?.fetchedAt && <p>{copy.updated}: {stampLabel(data.fetchedAt, language)}</p>}
            {!data?.fetchedAt && nextRefresh && <p>{nextRefresh}</p>}
            {data?.checkedAt && <p>{copy.checked}: {stampLabel(data.checkedAt, language)}</p>}
            <ul>{data?.sources.map((source) => <li key={source.id}>
                {source.attributionUrl ? <a href={source.attributionUrl} target={'_blank'} rel={'noopener noreferrer'}>{source.label}</a> : source.label}
                <span data-status={source.pending ? 'pending' : source.status}>{source.pending ? copy.sourceStatus.pending : copy.sourceStatus[source.status]}{source.stale ? ` · ${copy.sourceStale(source.retainedFetchedAt ? stampLabel(source.retainedFetchedAt, language) : '')}` : ''}</span>
            </li>)}</ul>
        </details>
        <div className={styles['layout']}>
            <section className={styles['month-panel']} aria-label={copy.calendar}>
                <h2>{displayDate(`${month}-01`, language, { month: 'long', year: 'numeric' })}</h2>
                <p className={styles['window-help']}>{copy.windowHelp}</p>
                <div className={styles['weekdays']} aria-hidden={'true'}>{Array.from({ length: 7 }, (_, index) => <span key={index}>{displayDate(`2024-01-${String(7 + index).padStart(2, '0')}`, language, { weekday: 'short' })}</span>)}</div>
                <div className={styles['days']} ref={daysRef} role={'group'} aria-label={copy.calendar}>
                    {days.map((day, index) => day ? <button key={day} type={'button'} data-date={day} data-covered={covered(day) ? 'true' : 'false'}
                        className={`${styles['day']} ${day === today ? styles['today'] : ''}`} aria-pressed={day === start} aria-current={day === today ? 'date' : undefined} tabIndex={day === start ? 0 : -1}
                        aria-label={`${displayDate(day, language)}${day === today ? ` · ${copy.dateStatus.today}` : ''} · ${copy.dayWindow}${byDay.has(day) ? ` · ${copy.count(byDay.get(day).length)}` : ''}`}
                        onClick={() => setView({ follow: false, month, start: day })} onKeyDown={(event) => moveDayFocus(event, day)}>
                        <span>{Number(day.slice(-2)).toLocaleString(language)}</span>
                        <span className={styles['markers']} aria-hidden={'true'}>{KINDS.filter((type) => byDay.get(day)?.some((event) => event.kind === type)).map((type) => <i key={type} data-kind={type} />)}</span>
                    </button> : <span key={`space-${index}`} />)}
                </div>
                <div className={styles['legend']}>{KINDS.map((type) => <span key={type}><i data-kind={type} />{copy.kinds[type]}</span>)}</div>
                <p className={styles['window-help']}>{copy.unqueried}</p>
            </section>
            <section className={styles['event-panel']} aria-label={copy.events} aria-busy={status === 'loading'}>
                <div className={styles['list-heading']}><h2>{copy.events}</h2>{data && !data.statusOnly && <span>{copy.showing(shownEvents.length, events.length)}</span>}</div>
                <p className={styles['time-note']}>{copy.timing} {copy.deviceZone(zone)}</p>
                {status !== 'loading' && data && !data.statusOnly && !events.length && <p className={styles['empty']}>{kind === 'movie' ? (moviesPending ? copy.moviesPending : copy.emptyMovies) : copy.empty}</p>}
                {groups.map(([day, items]) => <section key={day} className={styles['date-group']}>
                    <h3>{displayDate(day, language, { weekday: 'long', month: 'short', day: 'numeric' })}{' '}
                        <span className={styles['date-status']} data-date-status={eventDateStatus(items[0], clock)}>{copy.dateStatus[eventDateStatus(items[0], clock)]}</span></h3>
                    {items.map((event) => <article key={event.id} className={styles['event']} data-kind={event.kind} data-stale={event.stale ? 'true' : 'false'}>
                        <div className={styles['event-top']}><span className={styles['kind']} data-kind={event.kind}>{copy.kinds[event.kind]}</span>
                            <span>{copy.releaseKinds[event.releaseKind] || copy.releaseKinds.release}</span></div>
                        <h4 dir={'auto'}>{event.title}</h4>
                        {(event.season !== null || event.episode !== null) && <p>{copy.episode(event.season, event.episode)}</p>}
                        <p className={styles['when']}><time dateTime={event.startsAt || event.date}>{eventDateLabel(event, language)}</time> · {event.precision === 'time' ? copy.localTime : copy.noTime}</p>
                        {event.stale && <p className={styles['stale-flag']}>{copy.eventStale(stampLabel(event.fetchedAt, language))}</p>}
                        <p>{event.provider ? `${copy.scheduledOn}: ${event.provider}` : copy.noProvider}</p>
                        <p className={styles['market']} data-scope={marketScope(event, region)}>{`${copy.marketScopes[marketScope(event, region)]}${event.region ? `: ${copy.regions[event.region] || event.region}` : ''}`}<br />{copy.scheduleNote}</p>
                        <div className={styles['event-links']}>
                            {event.source.url ? <a href={event.source.url} target={'_blank'} rel={'noopener noreferrer'}>{copy.source}: {event.source.name}</a> : <span>{copy.source}: {event.source.name || copy.sourceUnconfirmed}</span>}
                            {event.detailsHref && <a href={event.detailsHref} aria-label={`${copy.details}: ${event.title}`} onClick={(click) => {
                                if (click.button !== 0 || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return;
                                click.preventDefault(); navigateWithOrigin(event.detailsHref);
                            }}>{copy.details}</a>}
                        </div>
                    </article>)}
                </section>)}
                {shownEvents.length < events.length && renderLimit < 280 && <button type={'button'} className={styles['show-more']} onClick={() => setPagination({ key: pageKey, limit: Math.min(280, renderLimit + 24) })}>{copy.showMore}</button>}
            </section>
        </div>

    </div>;
};
ReleasesCalendar.propTypes = { initialMonth: PropTypes.string, initialRegion: PropTypes.string };
module.exports = ReleasesCalendar;
