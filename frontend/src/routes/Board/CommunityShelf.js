// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const { useTranslation } = require('react-i18next');
const { discoveryCopy } = require('./discoveryCopy');
const { useNavigateWithOrigin } = require('stremio-router');
const { default: Image } = require('stremio/components/Image');
const { getActiveAccountId } = require('stremio/core/accountStorage');
const { loadCommunity } = require('./communityClient');
const { ratingOf, yearOf, keyOf, detailsHref, isAnime } = require('./discoveryPolicy');
const cards = require('./DiscoveryShelves.less');
const styles = require('./CommunityShelf.less');
const { illustrationFor } = require('../../common/artworkFallback');

const currentAccount = () => {
    try {
        const owner = getActiveAccountId();
        return owner && window.localStorage.getItem('streamio-account') === owner ? owner : null;
    } catch (_) { return null; }
};
const empty = (owner, loading = false) => ({ owner, items: [], loading, failures: 0, total: 0, error: false });

const CommunityShelf = () => {
    const { i18n } = useTranslation();
    const copy = discoveryCopy(i18n.language);
    const { navigateWithOrigin } = useNavigateWithOrigin();
    const [state, setState] = React.useState(() => empty(currentAccount(), true));
    const retry = React.useRef(() => undefined);
    React.useEffect(() => {
        let controller, generation = 0, disposed = false;
        const refresh = () => {
            controller?.abort();
            const attempt = ++generation, owner = currentAccount();
            setState(empty(owner, Boolean(owner)));
            if (!owner) return;
            controller = new AbortController();
            const isCurrent = () => !disposed && attempt === generation && currentAccount() === owner;
            loadCommunity({ signal: controller.signal }).then((result) => {
                if (isCurrent()) setState({ ...result, owner, loading: false, error: false });
            }, () => {
                if (isCurrent()) setState({ ...empty(owner), error: true });
            });
        };
        const visible = () => { if (!document.hidden) refresh(); };
        const storage = (event) => { if (event.key === null || event.key === 'streamio-account') refresh(); };
        retry.current = refresh;
        window.addEventListener('streamio:account-updated', refresh);
        window.addEventListener('streamio:community-sharing-updated', refresh);
        window.addEventListener('storage', storage);
        window.addEventListener('focus', visible);
        document.addEventListener('visibilitychange', visible);
        refresh();
        return () => {
            disposed = true;
            controller?.abort();
            retry.current = () => undefined;
            window.removeEventListener('streamio:account-updated', refresh);
            window.removeEventListener('streamio:community-sharing-updated', refresh);
            window.removeEventListener('storage', storage);
            window.removeEventListener('focus', visible);
            document.removeEventListener('visibilitychange', visible);
        };
    }, []);
    const owner = currentAccount();
    const visible = state.owner === owner ? state : empty(owner, Boolean(owner));
    const navigate = (event, href) => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        event.preventDefault();
        navigateWithOrigin(href);
    };
    const problem = visible.error ? copy.communityError : visible.failures > 0
        ? (visible.items.length ? copy.communityPartial : copy.communityUnavailable) : null;
    const status = !owner ? copy.communitySignIn : visible.loading ? copy.communityLoading
        : !visible.total ? copy.communityEmpty : !visible.items.length ? copy.communityOffline : null;
    return <section className={`${cards['discovery']} ${styles['community']}`} aria-labelledby={'community-heading'} dir={copy.direction}>
        <div className={styles['header']}>
            <div className={cards['heading']}><h2 id={'community-heading'}>{copy.communityTitle}</h2></div>
            <a className={styles['sharing']} href={'#/settings/account'} tabIndex={0} onClick={(event) => navigate(event, '#/settings/account')}>{copy.communitySharing}</a>
        </div>
        <p className={styles['provenance']}>{copy.communityInfo}</p>
        {problem ? <div className={cards['notice']} role={'status'}>
            <span>{problem}</span><button type={'button'} tabIndex={0} onClick={() => retry.current()}>{copy.retry}</button>
        </div> : status ? <p className={styles['status']} role={'status'}>{status}</p> : null}
        {visible.items.length ? <div className={cards['cards']}>
            {visible.items.map((item) => {
                const rating = ratingOf(item), kind = isAnime(item) ? copy.anime : item.type === 'series' ? copy.communitySeries : copy.movie;
                return <a key={keyOf(item)} href={detailsHref(item)} className={cards['card']} tabIndex={0}
                    aria-label={`${item.name}, ${kind}${rating !== null ? `, IMDb ${rating.toFixed(1)}` : ''}`}
                    onClick={(event) => navigate(event, detailsHref(item))}>
                    <div className={cards['artwork']}>
                        <Image src={item.poster} fallbackSrc={item.background} alt={''} loading={'lazy'} decoding={'async'}
                            renderFallback={() => <div className={cards['illustrated-cover']} aria-hidden={'true'} style={{ backgroundImage: `linear-gradient(0deg, #12121ce6, transparent 65%), url("${illustrationFor(item.name, isAnime(item) ? 'anime' : item.type)}")` }}><span>{copy.communityPlaceholder}</span></div>} />
                        {rating !== null ? <span className={cards['rating']}>IMDb {rating.toFixed(1)}</span> : null}
                    </div>
                    <h3 dir={'auto'}>{item.name}</h3>
                    <p>{kind}{yearOf(item) ? ` · ${yearOf(item)}` : ''}</p>
                </a>;
            })}
        </div> : null}
        {visible.items.length ? <p className={styles['metadata']}>{copy.communitySource}</p> : null}
    </section>;
};
module.exports = CommunityShelf;
