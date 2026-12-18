const React = require('react');
const PropTypes = require('prop-types');
const { validShelfId } = require('../Books/booksRecent');
const ReadingTorrents = require('../ReadingTorrents/ReadingTorrents');
const { CatalogEditionDownload } = ReadingTorrents;
const { useTranslation } = require('react-i18next');
const { useLocation, useNavigate } = require('react-router');
const { Link } = require('react-router-dom');
const { MainNavBars } = require('stremio/components');
const { default: useWorkspaceAccess } = require('stremio/common/useWorkspaceAccess');
const { getWorkspaceAccess } = require('../../common/workspaceAccessRequest');
const styles = require('./Manga.less');
const {
    canonicalizeReaderRoute,
    getInitialReaderRoute,
    parseChildMessage,
    createParentMessage,
} = require('./frameBridge');

const { probeMangaSession } = require('./sessionBoundary');

const READINESS_TIMEOUT_MS = 12000;
const seriesEditions = new Map([['/title/mu-55099564912', 'one-piece'], ['/title/mu-23801312094', 'jujutsu-kaisen']]);

const COPY = {
    loading: ['Opening the Manga reader…', 'جارٍ فتح قارئ المانغا…'],
    timeout: ['The Manga reader did not respond. Try again.', 'لم يستجب قارئ المانغا. حاول مرة أخرى.'],
    failed: ['The Manga reader could not be opened. Try again.', 'تعذّر فتح قارئ المانغا. حاول مرة أخرى.'],
    authRequired: ['Sign in to continue to the Manga reader.', 'سجّل الدخول لمتابعة القراءة.'],
    accountChanged: ['The reader account changed. Retry to continue with the current account.', 'تغيّر الحساب. أعد المحاولة للمتابعة بالحساب الحالي.'],
    retry: ['Retry', 'إعادة المحاولة'],
    signIn: ['Sign in', 'تسجيل الدخول'],
    account: ['Account', 'الحساب'],
    frameTitle: ['Manga reader', 'قارئ المانغا'],
};

const SavedManga = ({ file }) => {
    const { i18n } = useTranslation();
    const language = i18n.language?.startsWith('ar') ? 1 : 0;
    const { search } = useLocation();
    const navigate = useNavigate();
    const workspace = useWorkspaceAccess();
    const identity = workspace?.accountId;
    const [checked, setChecked] = React.useState(false);
    React.useEffect(() => {
        let active = true;
        getWorkspaceAccess().then(() => { if (active) setChecked(true); });
        return () => { active = false; };
    }, []);
    const close = () => navigate({ pathname: '/manga', search: '?reader=' + encodeURIComponent(getInitialReaderRoute(search)) }, { replace: true });
    return <MainNavBars className={styles['manga-route']} route="manga">
        {/^[a-f0-9]{64}$/.test(identity) ?
            <ReadingTorrents key={JSON.stringify([identity, file])} identity={identity} kind="manga" savedFile={file} initiallyOpen={true} onClose={close} /> :
            <div role="status" className={styles['reader-message']}>
                <p>{(checked ? COPY.authRequired : COPY.loading)[language]}</p>
                {checked && <a className={styles['reader-action']} href="/login">{COPY.signIn[language]}</a>}
            </div>}
    </MainNavBars>;
};
SavedManga.propTypes = { file: PropTypes.string.isRequired };

const EmbeddedManga = () => {
    const { i18n } = useTranslation();
    const isArabic = i18n.language?.startsWith('ar');
    const location = useLocation();
    const navigate = useNavigate();
    const workspace = useWorkspaceAccess();
    const iframeRef = React.useRef(null);
    const probeRef = React.useRef(null);
    const workspaceAccountId = workspace?.accountId || null;
    // Subsequent account changes are handled separately below. Never restart
    // the initial probe when the workspace refreshes while the reader is open.
    const initialAccountId = React.useRef(workspaceAccountId);
    const previousAccountIdRef = React.useRef(workspaceAccountId);
    const [status, setStatus] = React.useState('checking');
    const [expectedAccountId, setExpectedAccountId] = React.useState(null);
    const statusRef = React.useRef(status);
    statusRef.current = status;
    const downloadAccountRef = React.useRef(null);
    const downloadAccountMatches = workspaceAccountId === expectedAccountId || (!workspaceAccountId && !previousAccountIdRef.current);
    downloadAccountRef.current = status === 'ready' && downloadAccountMatches ? expectedAccountId : null;
    const [frameGeneration, setFrameGeneration] = React.useState(0);
    const params = new URLSearchParams(location.search);
    const downloadQuery = (params.get('downloads') || '').trim().slice(0, 100);
    const initialRoute = getInitialReaderRoute(location.search);
    const catalogEdition = seriesEditions.get(initialRoute.split('?')[0]);
    const readerRouteRef = React.useRef(initialRoute);
    readerRouteRef.current = initialRoute;
    const frameStartRouteRef = React.useRef(initialRoute);
    const accountId = expectedAccountId || 'checking';
    const iframeKey = `${accountId}:${frameGeneration}`;
    const iframeSrc = `/manga/?embed=1&lang=${isArabic ? 'ar' : 'en'}#${frameStartRouteRef.current}`;

    const restoreRoute = React.useCallback((route) => {
        const message = createParentMessage('restore', route);
        iframeRef.current?.contentWindow?.postMessage(message, window.location.origin);
    }, []);

    const navigateReader = React.useCallback((route, replace = false) => {
        if (route === readerRouteRef.current) { restoreRoute(route); return; }
        navigate({ pathname: '/manga', search: route === '/' ? '' : `?reader=${encodeURIComponent(route)}` }, { replace });
    }, [navigate, restoreRoute]);

    const previousReaderRouteRef = React.useRef(initialRoute);
    React.useEffect(() => {
        if (previousReaderRouteRef.current === initialRoute) return;
        previousReaderRouteRef.current = initialRoute;
        if (status === 'ready') restoreRoute(initialRoute);
    }, [initialRoute, restoreRoute, status]);

    React.useEffect(() => {
        const params = new URLSearchParams(location.search);
        const rawRoute = params.get('reader');
        if (rawRoute !== null && canonicalizeReaderRoute(rawRoute) === null) {
            // Canonical initial-route failures fall back to the Manga root and are removed from the URL.
            navigate('/manga', { replace: true });
        }
    }, [location.search, navigate]);

    React.useEffect(() => {
        const controller = new AbortController();
        let active = true;
        const timer = window.setTimeout(() => controller.abort(), 8000);
        setStatus('checking');
        setExpectedAccountId(null);
        probeMangaSession(window.fetch.bind(window), controller.signal, frameGeneration === 0 ? initialAccountId.current : null).then((result) => {
            if (!active) return;
            if (result.status !== 'valid') { setStatus(result.status); return; }
            setExpectedAccountId(result.accountId);
            setStatus('loading');
        }).catch(() => { if (active) setStatus('failed'); }).finally(() => window.clearTimeout(timer));
        return () => { active = false; controller.abort(); window.clearTimeout(timer); };
    }, [frameGeneration]);

    React.useEffect(() => () => { probeRef.current?.abort(); probeRef.current = null; }, [frameGeneration]);

    const checkSession = React.useCallback(async (fallback) => {
        if (probeRef.current) return;
        const controller = new AbortController();
        probeRef.current = controller;
        const frame = iframeRef.current;
        const timer = window.setTimeout(() => controller.abort(), 8000);
        try {
            const result = await probeMangaSession(window.fetch.bind(window), controller.signal, expectedAccountId);
            if (!frame || frame !== iframeRef.current) return;
            if (result.status !== 'valid') setStatus(result.status);
            else if (fallback && statusRef.current === 'loading') setStatus(fallback);
        } catch {
            if (frame && frame === iframeRef.current) setStatus('failed');
        } finally { window.clearTimeout(timer); if (probeRef.current === controller) probeRef.current = null; }
    }, [expectedAccountId]);

    React.useEffect(() => {
        if (status !== 'loading') return undefined;
        const timeout = window.setTimeout(() => checkSession('timeout'), READINESS_TIMEOUT_MS);
        return () => window.clearTimeout(timeout);
    }, [status, iframeKey, checkSession]);

    React.useEffect(() => {
        if (status !== 'ready') return undefined;
        const visible = () => { if (!document.hidden) checkSession(); };
        const poll = window.setInterval(visible, 15000);
        window.addEventListener('focus', visible);
        document.addEventListener('visibilitychange', visible);
        return () => { window.clearInterval(poll); window.removeEventListener('focus', visible); document.removeEventListener('visibilitychange', visible); };
    }, [status, checkSession]);

    React.useEffect(() => {
        const onMessage = (event) => {
            const message = parseChildMessage(event, window.location.origin, iframeRef.current?.contentWindow, downloadAccountRef.current);
            if (!message) return;
            if (!['ready', 'auth-required', 'account-changed'].includes(message.type) && statusRef.current !== 'ready') return;
            switch (message.type) {
                case 'ready':
                    if (!expectedAccountId || message.accountId !== expectedAccountId) {
                        downloadAccountRef.current = null;
                        setStatus('account-changed');
                        break;
                    }
                    setStatus('ready');
                    restoreRoute(readerRouteRef.current);
                    break;
                case 'navigate':
                    navigateReader(message.route);
                    break;
                case 'replace':
                    navigateReader(message.route, true);
                    break;
                case 'home':
                    navigate('/');
                    break;
                case 'account':
                    window.dispatchEvent(new Event('streamio:account-open'));
                    break;
                case 'download': {
                    const link = document.createElement('a');
                    link.href = message.url;
                    link.download = message.filename;
                    link.hidden = true;
                    document.body.append(link);
                    try { link.click(); } finally { link.remove(); }
                    break;
                }
                case 'auth-required':
                    downloadAccountRef.current = null;
                    setStatus('auth-required');
                    break;
                case 'account-changed':
                    downloadAccountRef.current = null;
                    setStatus('account-changed');
                    break;
            }
        };
        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
    }, [navigate, navigateReader, restoreRoute, expectedAccountId]);

    React.useEffect(() => {
        const previousAccountId = previousAccountIdRef.current;
        if (previousAccountId === workspaceAccountId) return;
        previousAccountIdRef.current = workspaceAccountId;
        if (workspaceAccountId && workspaceAccountId === expectedAccountId) return;
        if (statusRef.current === 'checking') return;
        if (previousAccountId && !workspaceAccountId) {
            setStatus('auth-required');
            return;
        }
        if (previousAccountId && workspaceAccountId && previousAccountId !== workspaceAccountId) {
            setStatus('account-changed');
            return;
        }
        frameStartRouteRef.current = readerRouteRef.current;
        setStatus('checking');
        setFrameGeneration((generation) => generation + 1);
    }, [workspaceAccountId, expectedAccountId]);

    const sendConnect = React.useCallback(() => {
        const message = createParentMessage('connect', undefined, expectedAccountId);
        if (message) iframeRef.current?.contentWindow?.postMessage(message, window.location.origin);
        checkSession();
    }, [expectedAccountId, checkSession]);

    const retry = () => {
        frameStartRouteRef.current = readerRouteRef.current;
        setStatus('checking');
        setFrameGeneration((generation) => generation + 1);
    };

    const messageKey = status === 'checking' ? 'loading' : status === 'auth-required' ? 'authRequired' : status === 'account-changed' ? 'accountChanged' : status;
    const copy = COPY[messageKey] || COPY.failed;

    return (
        <MainNavBars className={styles['manga-route']} route={'manga'}>
            <div className={styles['reader-area']} aria-busy={status === 'loading' || status === 'checking'}>
                {expectedAccountId && downloadAccountMatches && (status === 'loading' || status === 'ready') && <div className={styles['catalog-actions']}>
                    <ReadingTorrents key={JSON.stringify([expectedAccountId, downloadQuery])} identity={expectedAccountId} kind="manga" query={downloadQuery}
                        initiallyOpen={Boolean(downloadQuery)} onClose={downloadQuery ? () => navigate({ pathname: '/manga', search: '?reader=' + encodeURIComponent(initialRoute) }, { replace: true }) : undefined} />
                    {catalogEdition && status === 'ready' && <CatalogEditionDownload key={expectedAccountId + catalogEdition} identity={expectedAccountId} editionKey={catalogEdition} />}
                </div>}
                {status === 'loading' || status === 'ready' ?
                    <iframe
                        key={iframeKey}
                        ref={iframeRef}
                        className={styles['reader-frame']}
                        src={iframeSrc}
                        style={{ visibility: status === 'ready' ? 'visible' : 'hidden' }}
                        title={isArabic ? COPY.frameTitle[1] : COPY.frameTitle[0]}
                        onLoad={sendConnect}
                        onError={() => setStatus('failed')}
                    />
                    :
                    status === 'checking' ? null : <div className={styles['reader-message']} role={'status'}>
                        <p>{isArabic ? copy[1] : copy[0]}</p>
                        <div className={styles['reader-actions']}>
                            <button type={'button'} className={styles['reader-action']} onClick={retry}>{isArabic ? COPY.retry[1] : COPY.retry[0]}</button>
                            {status === 'auth-required' && <a className={styles['reader-action']} href={'/login'}>{isArabic ? COPY.signIn[1] : COPY.signIn[0]}</a>}
                            {status === 'account-changed' && <button type={'button'} className={styles['reader-action']} onClick={() => window.dispatchEvent(new Event('streamio:account-open'))}>{isArabic ? COPY.account[1] : COPY.account[0]}</button>}
                            {status === 'failed' && <Link className={styles['reader-action']} to={'/'}>{isArabic ? 'العودة للرئيسية' : 'Back to Home'}</Link>}
                        </div>
                    </div>
                }
                {(status === 'loading' || status === 'checking') && <div className={styles['reader-loading']} role={'status'} aria-live={'polite'}>{isArabic ? COPY.loading[1] : COPY.loading[0]}</div>}
            </div>
        </MainNavBars>
    );
};

const Manga = () => {
    const { search } = useLocation();
    const file = new URLSearchParams(search).get('file');
    return validShelfId(file) ? <SavedManga file={file} /> : <EmbeddedManga />;
};

module.exports = Manga;
