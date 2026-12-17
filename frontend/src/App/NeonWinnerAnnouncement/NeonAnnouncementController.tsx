import React from 'react';
import { useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import useWorkspaceAccess from 'stremio/common/useWorkspaceAccess';
import NeonWinnerAnnouncement from './NeonWinnerAnnouncement';
const { createPoller } = require('./neonAnnouncementClient');
const copy = {
    en: { title: 'Neon Chaos winner', close: 'Close', listen: 'Listen on Spotify',
        listeners: 'Selected by listener votes.', simulated: 'Selected by a simulated editorial panel, not real judges.' },
    ar: { title: 'الفائز في Neon Chaos', close: 'إغلاق', listen: 'استمع على Spotify',
        listeners: 'اختير بتصويت المستمعين.', simulated: 'اختارته لجنة تحريرية مُحاكاة، وليست لجنة تحكيم حقيقية.' }
};
type Props = { enabled?: boolean; blocked?: boolean; isCasting?: () => boolean };
export default function NeonAnnouncementController({ enabled = false, blocked = false, isCasting = () => false }: Props) {
    const location = useLocation();
    const workspace = useWorkspaceAccess();
    const { i18n } = useTranslation();
    const [safe, setSafe] = React.useState(false);
    const [result, setResult] = React.useState<any>();
    const casting = React.useRef(isCasting); casting.current = isCasting;
    const home = location.pathname === '/' || location.pathname === '/discover' || location.pathname.startsWith('/discover/');
    React.useEffect(() => {
        if (!enabled || !workspace || !home || blocked) { setSafe(false); setResult(undefined); return; }
        let stopped = false;
        const eligible = () => !stopped && document.visibilityState === 'visible' && !document.fullscreenElement &&
            !casting.current() && !Array.from(document.querySelectorAll('video')).some((video) => !video.paused && !video.ended);
        const poller = createPoller({ enabled: true, eligible, publish: setResult });
        let previous = eligible(); setSafe(previous);
        const refresh = () => queueMicrotask(() => { if (!stopped) { setSafe(eligible()); void poller.refresh(); } });
        refresh();
        const poll = window.setInterval(refresh, 30000);
        const activity = window.setInterval(() => {
            const next = eligible();
            if (next !== previous) { previous = next; setSafe(next); refresh(); }
        }, 500);
        const events = ['pageshow', 'focus', 'online'];
        for (const name of events) window.addEventListener(name, refresh);
        document.addEventListener('visibilitychange', refresh);
        document.addEventListener('fullscreenchange', refresh);
        return () => {
            stopped = true; poller.stop(); clearInterval(poll); clearInterval(activity);
            for (const name of events) window.removeEventListener(name, refresh);
            document.removeEventListener('visibilitychange', refresh);
            document.removeEventListener('fullscreenchange', refresh);
        };
    }, [enabled, workspace?.accountId, home, blocked]);
    return <NeonWinnerAnnouncement enabled={enabled && Boolean(workspace)}
        safeToPresent={safe && home && !blocked} snapshot={result?.snapshot}
        receivedAt={result?.receivedAt} requestStartedAt={result?.requestStartedAt}
        copy={i18n.language?.startsWith('ar') ? copy.ar : copy.en} />;
}
