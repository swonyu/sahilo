import React, { useEffect, useRef, useState } from 'react';
import CoreContext from './CoreContext';
import createTransport, { dispatchLocal, stopCoreForPrivateMigration } from './createTransport';
import Error from './Error';
import { accountStorage, isWebsiteAccount } from './accountStorage';
import { createSiteDefaults, SETUP_ERROR, CinemaSetupError } from './siteDefaults';

const transport = createTransport();

const bootstrapGuest = createSiteDefaults({
    transport,
    dispatchLocal,
    storage: {
        getItem: (key: string) => window.localStorage.getItem(key),
        setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
        removeItem: accountStorage.removeItem,
    },
    origin: window.location.origin,
    isManaged: isWebsiteAccount,
    onPrivateMigrationRequired: () => { window.dispatchEvent(new Event('streamio:private-addon-migration-required')); },
});

type Props = {
    appInfo: object,
    children: React.ReactNode,
};

const Core = (props: Props) => {
    // The shared transport is initialized once for this provider's lifetime.
    const initialAppInfo = useRef(props.appInfo);
    const initialized = useRef(false);
    const newGuest = useRef(false);
    const hasBeenReady = useRef(false);
    const retrySetup = useRef<(() => void) | null>(null);
    const [coreReady, setCoreReady] = useState(false);
    const [ready, setReady] = useState(false);
    const [setupPending, setSetupPending] = useState(true);
    const [setupError, setSetupError] = useState(false);
    const [privateMigrationReloadRequired, setPrivateMigrationReloadRequired] = useState(false);
    const [error, setError] = useState<Error | null>();
    useEffect(() => {
        if (!coreReady) return;
        let active = true;
        if (!isWebsiteAccount()) {
            hasBeenReady.current = true;
            setReady(true);
        }
        const refresh = async (propagate = false, forceAfterPending = false) => {
            if (!hasBeenReady.current) setSetupPending(true);
            try {
                await bootstrapGuest(newGuest.current, forceAfterPending);
                if (!active) {
                    if (propagate) throw new globalThis.Error(SETUP_ERROR);
                    return;
                }
                newGuest.current = false;
                hasBeenReady.current = true;
                setReady(true);
                setSetupError(false);
            } catch (failure) {
                if (active && failure instanceof CinemaSetupError) {
                    setReady(false);
                    setError(failure);
                    stopCoreForPrivateMigration();
                } else if (active && !hasBeenReady.current) setSetupError(true);
                if (propagate) throw new globalThis.Error(SETUP_ERROR);
            } finally {
                if (active) setSetupPending(false);
            }
        };
        const refreshWhenVisible = () => { if (!document.hidden) void refresh(); };
        const refreshSharedAddons = (event: Event) => {
            const finish = (event as CustomEvent<{ finish?: (error?: Error) => void }>).detail?.finish;
            if (typeof finish !== 'function') return;
            void refresh(true, true).then(() => finish(), (error) => finish(error instanceof globalThis.Error ? error : new globalThis.Error(SETUP_ERROR)));
        };
        const requirePrivateMigrationReload = () => {
            setPrivateMigrationReloadRequired(true);
            setReady(false);
            stopCoreForPrivateMigration();
            window.location.reload();
        };
        retrySetup.current = () => { void refresh(); };
        void refresh();
        const timer = window.setInterval(refreshWhenVisible, 30000);
        window.addEventListener('focus', refreshWhenVisible);
        window.addEventListener('online', refreshWhenVisible);
        window.addEventListener('streamio:shared-addons-updated', refreshWhenVisible);
        window.addEventListener('streamio:shared-addons-refresh-request', refreshSharedAddons);
        window.addEventListener('streamio:private-addon-migration-required', requirePrivateMigrationReload);
        document.addEventListener('visibilitychange', refreshWhenVisible);
        return () => {
            active = false;
            window.clearInterval(timer);
            window.removeEventListener('focus', refreshWhenVisible);
            window.removeEventListener('online', refreshWhenVisible);
            window.removeEventListener('streamio:shared-addons-updated', refreshWhenVisible);
            window.removeEventListener('streamio:shared-addons-refresh-request', refreshSharedAddons);
            window.removeEventListener('streamio:private-addon-migration-required', requirePrivateMigrationReload);
            document.removeEventListener('visibilitychange', refreshWhenVisible);
        };
    }, [coreReady]);

    const stateListeners = useRef<CoreStateListener[]>([]);
    const eventListeners = useRef<CoreEventListener[]>([]);
    const errorListeners = useRef<CoreErrorListener[]>([]);

    const on = React.useCallback((name: CoreListenerType, listener: CoreListener) => {
        if (name === 'state') stateListeners.current = [...stateListeners.current, listener as CoreStateListener];
        if (name === 'event') eventListeners.current = [...eventListeners.current, listener as CoreEventListener];
        if (name === 'error') errorListeners.current = [...errorListeners.current, listener as CoreErrorListener];
    }, []);

    const off = React.useCallback((name: CoreListenerType, listener: CoreListener) => {
        if (name === 'state') stateListeners.current = stateListeners.current.filter((l) => l !== listener);
        if (name === 'event') eventListeners.current = eventListeners.current.filter((l) => l !== listener);
        if (name === 'error') errorListeners.current = errorListeners.current.filter((l) => l !== listener);
    }, []);

    const core = React.useMemo(() => ({ transport, on, off }), [on, off]);

    useEffect(() => {
        if (initialized.current) return;
        initialized.current = true;

        try {
            newGuest.current = window.localStorage.getItem('profile') === null;
        } catch {
            // Leave profile handling to Stremio when browser storage is unavailable.
        }

        const onCoreEvent = ({ name, args }: NewStateEvent | CoreEventEvent) => {
            switch (name) {
                case 'NewState':
                    stateListeners.current.forEach((listener) => listener(args));
                    break;

                case 'CoreEvent': {
                    switch (args.event) {
                        case 'Error': {
                            const { source, error } = args.args;
                            errorListeners.current.forEach((listener) => listener(
                                source,
                                error,
                            ));
                            break;
                        }
                        default:
                            eventListeners.current.forEach((listener) => listener(
                                args.event,
                                args.args,
                            ));
                            break;
                    }
                    break;
                }

                default:
                    break;
            }
        };

        transport
            .init(initialAppInfo.current)
            .then(() => {
                window.core = transport;
                window.onCoreEvent = onCoreEvent;
                setCoreReady(true);
                setError(null);
            })
            .catch((e: Error) => {
                console.error('Failed to initialize core:', e);
                setReady(false);
                setError(e);
            });

        return () => {
            stateListeners.current = [];
            eventListeners.current = [];
            errorListeners.current = [];
        };
    }, []);

    return (
        <CoreContext.Provider value={core}>
            { privateMigrationReloadRequired && <Error
                message="Private add-on transport changed. Reload to finish the safe profile migration."
                onRetry={() => window.location.reload()}
            /> }
            { error && !ready && !privateMigrationReloadRequired && <Error
                message={error.message}
                onRetry={error instanceof CinemaSetupError || (isWebsiteAccount() && error.message === SETUP_ERROR)
                    ? () => window.location.reload() : undefined}
            /> }
            { coreReady && !ready && !error && !privateMigrationReloadRequired && <Error
                message={setupError ? SETUP_ERROR : 'Loading your configured add-ons…'}
                onRetry={() => retrySetup.current?.()}
                retrying={setupPending}
            /> }
            { ready && !error && !privateMigrationReloadRequired && props.children }
        </CoreContext.Provider>
    );
};

export default Core;
