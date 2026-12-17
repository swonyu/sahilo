// Streamio Services additions, 2026. GPL-2.0; see frontend/LICENSE.md.

const React = require('react');
const PropTypes = require('prop-types');
const { useTranslation } = require('react-i18next');
const { Link, useSearchParams } = require('react-router-dom');
const useProfile = require('stremio/common/useProfile');
const { withCoreSuspender } = require('stremio/common/CoreSuspender');
const { MainNavBars } = require('stremio/components');
const { getService, getServiceCatalogs, getServiceCatalogIndex, normalizeType } = require('./servicesPolicy');
const { US_INTEREST_Q3_2026, RANKING_SOURCE, normalizeOrder } = require('./servicesRanking');
const { servicesCopy } = require('./servicesCopy');
const { getServicesView, getServicesHref } = require('./movieCollections');
const { CollectionIndex, CollectionDetails } = require('./CollectionView');
const styles = require('./styles.less');

const ServicesStatus = ({ loading, onRetry }) => {
    const { i18n } = useTranslation();
    const copy = servicesCopy(i18n.language);
    return <MainNavBars className={styles['services-route']} route={'services'}>
        <div className={styles['services']} dir={copy.direction} aria-busy={loading ? 'true' : undefined}>
            <div className={styles['status-panel']}>
                <span className={styles['status-mark']} aria-hidden={'true'}>{loading ? '…' : '!'}</span>
                <p role={loading ? 'status' : 'alert'}>{loading ? copy.loading : copy.error}</p>
                {!loading && <div className={styles['status-actions']}>
                    {onRetry && <button type={'button'} className={styles['action']} onClick={onRetry}>{copy.retry}</button>}
                    <Link className={styles['action']} to={'/discover'}>{copy.browse}</Link>
                </div>}
            </div>
        </div>
    </MainNavBars>;
};
ServicesStatus.propTypes = { loading: PropTypes.bool, onRetry: PropTypes.func };

const ServicesContent = ({ addons, profile }) => {
    const { i18n } = useTranslation();
    const copy = servicesCopy(i18n.language);
    const filterId = React.useId();
    const [query, setQuery] = useSearchParams();
    const { isCollections, collection, missing } = getServicesView(query);
    const type = normalizeType(query.get('type'));
    const order = normalizeOrder(query.get('order'));
    const sortId = `${filterId}-order`;
    const allGroups = React.useMemo(() => getServiceCatalogs(addons), [addons]);
    const { groups, hasUnsupportedRoutes } = React.useMemo(() => getServiceCatalogIndex(addons, type, order), [addons, type, order]);
    const setType = (nextType) => {
        if (normalizeType(nextType) === type) return;
        const next = new URLSearchParams(query);
        if (normalizeType(nextType) === 'all') next.delete('type');
        else next.set('type', normalizeType(nextType));
        setQuery(next);
    };
    const setOrder = (nextOrder) => {
        if (normalizeOrder(nextOrder) === order) return;
        const next = new URLSearchParams(query);
        if (normalizeOrder(nextOrder) === 'us-interest') next.delete('order');
        else next.set('order', 'az');
        setQuery(next);
    };
    if (!Array.isArray(addons)) return <ServicesStatus />;
    return <MainNavBars className={styles['services-route']} route={'services'}>
        <div className={styles['services']} dir={copy.direction}>
            <div className={styles['content']}>
                <nav className={styles['services-view-nav']} aria-label={copy.views.label}>
                    <Link to={getServicesHref(query, false)} aria-current={!isCollections ? 'page' : undefined}>{copy.views.catalogs}</Link>
                    <Link to={getServicesHref(query, true)} aria-current={isCollections ? 'page' : undefined}>{copy.views.collections}</Link>
                </nav>
                {isCollections && collection && <CollectionDetails key={collection.id} collection={collection} query={query} profile={profile} />}
                {isCollections && !collection && <CollectionIndex query={query} missing={missing} />}
                {!isCollections && <>
                    <div className={styles['intro-panel']}>
                        <div className={styles['intro-copy']}>
                            <p className={styles['intro-title']}>{copy.lead}</p>
                            <p className={styles['intro-description']}>{copy.leadDescription}</p>
                        </div>
                        <Link className={styles['browse-action']} to={'/discover'}>
                            {copy.browseAll}<span aria-hidden={'true'}>↗</span>
                        </Link>
                    </div>
                    <div className={styles['toolbar']}>
                        <div className={styles['filters']}>
                            <div className={styles['filter-field']}>
                                <label htmlFor={filterId}>{copy.filter}</label>
                                <select id={filterId} value={type} onChange={(event) => setType(event.target.value)}>
                                    {['all', 'movie', 'series'].map((value) => <option key={value} value={value}>{copy[value]}</option>)}
                                </select>
                            </div>
                            <div className={styles['filter-field']}>
                                <label htmlFor={sortId}>{copy.sort}</label>
                                <select id={sortId} value={order} onChange={(event) => setOrder(event.target.value)}>
                                    <option value={'us-interest'}>{copy.interest}</option>
                                    <option value={'az'}>{copy.az}</option>
                                </select>
                            </div>
                        </div>
                        <p className={styles['summary']} role={'status'} aria-live={'polite'} aria-atomic={'true'}>
                            {copy.summary(groups.length, groups.reduce((sum, group) => sum + group.catalogs.length, 0))}
                        </p>
                    </div>
                    {order === 'us-interest' && <p className={styles['ranking-caption']}>{copy.interestBrief}</p>}
                    {hasUnsupportedRoutes && <p className={styles['route-notice']} role={'note'}>{copy.unsupportedRoutes}</p>}
                    {groups.length ? <div className={styles['service-grid']}>
                        {groups.map((group) => {
                            const sources = [...new Set(group.catalogs.map((catalog) => catalog.source || copy.unnamedSource))];
                            const sharedSource = sources.length === 1 ? sources[0] : null;
                            const serviceAliases = getService(group.name)?.aliases || [];
                            const typeCounts = group.catalogs.reduce((counts, catalog) => { counts[catalog.type]++; return counts; }, { movie: 0, series: 0 });
                            return <section className={styles['service-card']} data-service={group.id} key={group.id} aria-labelledby={`${filterId}-${group.id}`}>
                                <header className={styles['service-heading']}>
                                    <div className={styles['service-identity']}>
                                        <h2 className={styles['service-wordmark']} id={`${filterId}-${group.id}`} dir={'ltr'}><bdi>{group.name}</bdi></h2>
                                        <span className={styles['catalog-count']}>{copy.catalogCount(group.catalogs.length)}</span>
                                    </div>
                                </header>
                                <ul className={styles['catalogs']}>
                                    {group.catalogs.map((catalog) => {
                                        const showName = typeCounts[catalog.type] > 1 || !serviceAliases.includes(catalog.name.toLowerCase());
                                        return <li key={catalog.path}>
                                            <Link className={styles['catalog-link']} to={catalog.path} aria-label={copy.open(catalog.name, copy[catalog.type], sharedSource ? null : catalog.source || copy.unnamedSource)}>
                                                <span className={styles['catalog-label']}>
                                                    <span className={styles['catalog-type']}>{copy[catalog.type]}</span>
                                                    {showName && <span className={styles['catalog-name']}><bdi>{catalog.name}</bdi></span>}
                                                    {!sharedSource && <span className={styles['catalog-source']}>{copy.source}: <bdi>{catalog.source || copy.unnamedSource}</bdi></span>}
                                                </span>
                                                <span className={styles['catalog-arrow']} aria-hidden={'true'}>→</span>
                                            </Link>
                                        </li>;
                                    })}
                                </ul>
                                {(sharedSource || order === 'us-interest') && <footer className={styles['service-footer']}>
                                    {sharedSource && <p className={styles['shared-source']}>{copy.source}: <bdi>{sharedSource}</bdi></p>}
                                    {order === 'us-interest' && <p className={styles['interest-score']}>
                                        {US_INTEREST_Q3_2026[group.id] ? copy.score(US_INTEREST_Q3_2026[group.id]) : copy.unranked}
                                    </p>}
                                </footer>}
                            </section>;
                        })}
                    </div> : <div className={styles['empty']}>
                        <p>{allGroups.length ? copy.filteredEmpty : hasUnsupportedRoutes ? copy.unavailableEmpty : copy.empty}</p>
                        {type !== 'all' && <button type={'button'} className={styles['action']} onClick={() => setType('all')}>{copy.reset}</button>}
                    </div>}
                    <footer className={styles['coverage']}>
                        <div className={styles['coverage-summary']}>
                            <p>{copy.accessBrief}</p>
                            <Link className={styles['browse-link']} to={'/discover'}>{copy.browse}<span aria-hidden={'true'}> ↗</span></Link>
                        </div>
                        <details className={styles['ranking-details']}>
                            <summary>{copy.aboutCatalogs}</summary>
                            <div className={styles['details-content']}>
                                <p>{copy.notice}</p>
                                <p>{copy.coverage}</p>
                                <p>{copy.brandNotice}</p>
                                <p>{order === 'az' ? copy.order : copy.interestNote}</p>
                                {order === 'us-interest' && <div className={styles['source-links']}>
                                    <a href={RANKING_SOURCE.url} target={'_blank'} rel={'noopener noreferrer'}>{copy.rankingSource}</a>
                                    <a href={RANKING_SOURCE.attributionUrl} target={'_blank'} rel={'noopener noreferrer'}>{copy.attribution}</a>
                                </div>}
                            </div>
                        </details>
                    </footer>
                </>}
            </div>
        </div>
    </MainNavBars>;
};
ServicesContent.propTypes = { addons: PropTypes.array, profile: PropTypes.object };
const ConfiguredServices = () => {
    const profile = useProfile();
    return <ServicesContent addons={profile.addons} profile={profile} />;
};
const ServicesLoading = () => <ServicesStatus loading={true} />;
const SuspendedServices = withCoreSuspender(ConfiguredServices, ServicesLoading);

class StreamingServices extends React.Component {
    constructor(props) {
        super(props);
        this.state = { failed: false, attempt: 0 };
        this.retry = () => this.setState(({ attempt }) => ({ failed: false, attempt: attempt + 1 }));
    }
    static getDerivedStateFromError() { return { failed: true }; }
    render() {
        return this.state.failed ? <ServicesStatus onRetry={this.retry} /> : <SuspendedServices key={this.state.attempt} />;
    }
}
module.exports = StreamingServices;
module.exports.ServicesContent = ServicesContent;
module.exports.ServicesStatus = ServicesStatus;
