// Website add-on changes must be committed to the server before touching the core's cache.
const createAddonDispatch = ({ isManaged, dispatchLocal, notify, onSharedChange, fetchImpl = fetch }) =>
    async (action, model) => {
        // Upstream experiments and remote promotions are not Streamio account services.
        if (isManaged() && action?.action === 'Ctx' && action.args?.action === 'RemoteConfig') return;
        const addonChange = action?.action === 'Ctx'
            && ['InstallAddon', 'UninstallAddon'].includes(action.args?.action);
        if (!isManaged() || !addonChange) return dispatchLocal(action, model);

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);
        let message;
        let privateTransportConfigured = false;
        try {
            const response = await fetchImpl('/site-config.json', {
                credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
                headers: { Accept: 'application/json' },
            });
            const config = response.ok ? await response.json() : null;
            if (config?.sharedAddons !== true) {
                throw new Error('Server-wide configuration unavailable');
            }
            privateTransportConfigured = config.privateAddonTransport === true;
            const saved = await fetchImpl('/site-addons', {
                method: 'POST', credentials: 'same-origin', signal: controller.signal,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ operation: action.args.action === 'InstallAddon' ? 'install' : 'uninstall', addon: action.args.args }),
            });
            if (!saved.ok) {
                await saved.json().catch(() => null);
                notify(saved.status === 403 ? 'Only the owner can change server add-ons for everyone.'
                    : 'Server add-ons could not be saved. Please retry.');
                return;
            }
            let result;
            try {
                result = await saved.json();
            } catch {
                notify('The server change may have been saved. Refresh add-ons before trying again.');
                return;
            }
            if (privateTransportConfigured && result.privateAddonTransport !== true) {
                notify('The server change may have been saved. Refresh add-ons before trying again.');
                return;
            }
            if (result.privateAddonTransport === true) {
                if (!Array.isArray(result.addonDescriptors)) {
                    notify('The server change may have been saved. Refresh add-ons before trying again.');
                    return;
                }
                try {
                    await onSharedChange();
                    notify(typeof result.message === 'string' ? result.message : 'Server add-ons updated for every account.');
                } catch {
                    // The write succeeded, so never repeat it or dispatch the submitted URL locally.
                    notify('The server change may have been saved. Refresh add-ons before trying again.');
                }
                return;
            }
            message = typeof result.message === 'string' ? result.message : 'Server add-ons updated for every account.';
        } catch {
            notify('Server add-ons could not be saved. Please retry.');
            return;
        } finally {
            clearTimeout(timeout);
        }
        try {
            await dispatchLocal(action, model);
        } catch (error) {
            // Reconcile even if the local cache update fails, without replacing its error.
            try { await onSharedChange(); } catch { /* The caller receives the original core error. */ }
            throw error;
        }
        try {
            // Reconcile against the canonical bundle, including concurrent owner changes.
            await onSharedChange();
        } catch {
            notify('The server change may have been saved. Refresh add-ons before trying again.');
            return;
        }
        notify(message);
    };

module.exports = { createAddonDispatch };
