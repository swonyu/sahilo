import Bridge from '@stremio/stremio-core-web/bridge';
import { accountStorage, prepareAccountStorage, isWebsiteAccount } from './accountStorage';
import { createAddonDispatch } from './addonDispatch';
import { invalidateSettingsUpdates } from './settingsUpdates';
import { preparePrivateAddonProfile, SETUP_ERROR, CinemaSetupError } from './siteDefaults';

const worker = new Worker(new URL('@stremio/stremio-core-web/worker.js', import.meta.url));
let stoppedForPrivateMigration = false;
let activeTransport: CoreTransport | null = null;
const ensureRunning = () => {
    if (stoppedForPrivateMigration) throw new Error(SETUP_ERROR);
};
export const stopCoreForPrivateMigration = (): void => {
    if (stoppedForPrivateMigration) return;
    stoppedForPrivateMigration = true;
    if (activeTransport) invalidateSettingsUpdates(activeTransport);
    worker.terminate();
};
const workerStorage = {
    getItem: (key: string): string | null => { ensureRunning(); return accountStorage.getItem(key); },
    setItem: (key: string, value: string): void => { ensureRunning(); accountStorage.setItem(key, value); },
    removeItem: (key: string): void => { ensureRunning(); accountStorage.removeItem(key); },
};
const scope = new Proxy(window, { get(target, key) {
    if (key === 'localStorage') return workerStorage;
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
} });
const bridge = new Bridge(scope, worker);
export const dispatchLocal = (action: DispatchAction, model?: string): Promise<void> =>
    stoppedForPrivateMigration ? Promise.reject(new Error(SETUP_ERROR)) : bridge.call(['dispatch'], [action, model, location.hash]);

const createTransport = (): CoreTransport => {
    const init = async (args: object): Promise<void> => {
        ensureRunning();
        const cinema = await prepareAccountStorage();
        if (!cinema) await preparePrivateAddonProfile({ storage: accountStorage, origin: location.origin, isManaged: isWebsiteAccount });
        ensureRunning();
        try {
            return await bridge.call(['init'], [args]);
        } catch (error) {
            if (cinema) throw new CinemaSetupError();
            throw error;
        }
    };

    const getState = (model: string): Promise<object> => {
        ensureRunning();
        return bridge.call(['getState'], [model]);
    };

    const dispatchAddon = createAddonDispatch({
        isManaged: isWebsiteAccount,
        dispatchLocal,
        notify: (message: string) => window.dispatchEvent(new CustomEvent('streamio:notice', { detail: message })),
        onSharedChange: () => new Promise<void>((resolve, reject) => {
            let settled = false;
            const finish = (error?: Error) => {
                if (settled) return;
                settled = true;
                window.clearTimeout(timeout);
                if (error) reject(error);
                else resolve();
            };
            const timeout = window.setTimeout(() => finish(Error('Shared add-on refresh timed out.')), 10000);
            window.dispatchEvent(new Event('streamio:shared-addons-updated'));
            window.dispatchEvent(new CustomEvent('streamio:shared-addons-refresh-request', { detail: { finish } }));
        }),
    });

    const encodeStream = (stream: Stream): Promise<string> => {
        ensureRunning();
        return bridge.call(['encodeStream'], [stream]);
    };

    const decodeStream = (stream: string): Promise<Stream> => {
        ensureRunning();
        return bridge.call(['decodeStream'], [stream]);
    };

    const analytics = (event: object): Promise<void> => {
        if (isWebsiteAccount()) return Promise.resolve();
        ensureRunning();
        return bridge.call(['analytics'], [event, location.hash]);
    };

    const transport: CoreTransport = {
        init,
        getState,
        dispatch: (action, model) => {
            ensureRunning();
            if (action.action === 'Ctx' && ['Authenticate', 'Logout'].includes(action.args?.action ?? '')) {
                invalidateSettingsUpdates(transport);
            }
            return dispatchAddon(action, model);
        },
        encodeStream,
        decodeStream,
        analytics,
    };
    activeTransport = transport;
    return transport;
};

export default createTransport;
