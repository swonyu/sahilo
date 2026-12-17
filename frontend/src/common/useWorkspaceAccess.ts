import { useEffect, useState } from 'react';
const { getWorkspaceAccess, peekWorkspaceAccess, clearWorkspaceAccess } = require('./workspaceAccessRequest');

type WorkspaceAccess = { username: string, atlas: boolean, accountId: string, avatar: string,
    release?: { version: string, channel: string, releasedOn: string, label: string } };

const useWorkspaceAccess = () => {
    const [access, setAccess] = useState<WorkspaceAccess | null>(() => peekWorkspaceAccess() || null);
    useEffect(() => {
        let active = true;
        let attempts = 0;
        let timer: ReturnType<typeof setTimeout>;
        const refresh = () => {
            clearTimeout(timer);
            getWorkspaceAccess().then((value: WorkspaceAccess | null) => {
                if (!active) return;
                setAccess(value);
                if (!value && ++attempts < 3) timer = setTimeout(refresh, 5000 * attempts);
            });
        };
        refresh();
        const changed = () => { clearWorkspaceAccess(); refresh(); };
        const visible = () => { if (!document.hidden) changed(); };
        const poll = setInterval(() => { if (!document.hidden) refresh(); }, 15000);
        window.addEventListener('streamio:avatar-updated', changed);
        window.addEventListener('online', changed);
        window.addEventListener('focus', changed);
        document.addEventListener('visibilitychange', visible);
        return () => {
            active = false; clearTimeout(timer); clearInterval(poll);
            window.removeEventListener('online', changed);
            window.removeEventListener('focus', changed);
            document.removeEventListener('visibilitychange', visible);
            window.removeEventListener('streamio:avatar-updated', changed);
        };
    }, []);
    return access;
};

export default useWorkspaceAccess;
