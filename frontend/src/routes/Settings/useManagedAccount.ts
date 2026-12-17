// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.

import { useSyncExternalStore } from 'react';
import useWorkspaceAccess from 'stremio/common/useWorkspaceAccess';
import { isWebsiteAccount } from 'stremio/core/accountStorage';

type ManagedAccount = {
    workspace: ReturnType<typeof useWorkspaceAccess>,
    managed: boolean,
};

const subscribe = (listener: () => void) => {
    window.addEventListener('streamio:account-updated', listener);
    return () => window.removeEventListener('streamio:account-updated', listener);
};

const readWebsiteAccount = () => {
    try { return isWebsiteAccount() === true; } catch { return true; }
};

// Managed (gateway) accounts fail closed: a website session counts as managed
// even while the workspace identity request is still resolving.
const useManagedAccount = (): ManagedAccount => {
    const workspace = useWorkspaceAccess();
    const websiteAccount = useSyncExternalStore(subscribe, readWebsiteAccount, () => true);
    return { workspace, managed: workspace !== null || websiteAccount };
};

export type { ManagedAccount };

export default useManagedAccount;
