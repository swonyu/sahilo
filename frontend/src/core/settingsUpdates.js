// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Profile preferences are whole-object replacements in the core. Serialize
// partial updates against fresh worker state, independently of React feedback.
const { getActiveAccountId } = require('./accountStorage');

const getSettingsOwner = (profile) => profile.auth?.user?._id ?? null;

const createSettingsUpdates = (scope = () => 'local') => {
    const queues = new WeakMap();
    const stateFor = (transport) => {
        if (!queues.has(transport)) queues.set(transport, { tail: Promise.resolve(), generation: 0 });
        return queues.get(transport);
    };
    const readScope = () => { try { return scope(); } catch { return null; } };
    const update = (transport, expectedOwner, change) => {
        const state = stateFor(transport);
        const generation = state.generation;
        const capturedScope = readScope();
        const input = typeof change === 'function' ? change : { ...change };
        const valid = () => capturedScope !== null && state.generation === generation && readScope() === capturedScope;
        const result = state.tail.then(async () => {
            if (!valid()) return false;
            const { profile } = await transport.getState('ctx');
            if (!valid() || getSettingsOwner(profile) !== expectedOwner) return false;
            const current = profile.settings;
            const patch = typeof input === 'function' ? input(Object.freeze({ ...current })) : input;
            if (patch === null || patch === undefined) return false;
            if (typeof patch !== 'object' || Array.isArray(patch) || typeof patch.then === 'function') {
                throw TypeError('Settings updater must return a synchronous partial settings object or null.');
            }
            if (!valid()) return false;
            await transport.dispatch({ action: 'Ctx', args: {
                action: 'UpdateSettings', args: { ...current, ...patch },
            } });
            // This acknowledges the core mutation, not durable storage. A worker
            // message already posted cannot be withdrawn by later invalidation.
            return true;
        });
        state.tail = result.then(() => undefined, () => undefined);
        return result;
    };
    return { update, invalidate: (transport) => { stateFor(transport).generation += 1; } };
};

const createAccountScopeReader = (getAccountId, storage) => () => {
    const account = getAccountId();
    return account === null ? 'local'
        : storage.getItem('streamio-account') === account ? `website:${account}` : null;
};

let accountGeneration = 0;
if (typeof window !== 'undefined') {
    window.addEventListener('streamio:account-updated', () => { accountGeneration += 1; });
    window.addEventListener('storage', (event) => {
        if (event.key === null || event.key === 'streamio-account') accountGeneration += 1;
    });
}
const accountScope = createAccountScopeReader(getActiveAccountId, {
    getItem: (key) => window.localStorage.getItem(key),
});
const sharedUpdates = createSettingsUpdates(() => {
    const scope = accountScope();
    return scope === null ? null : `${accountGeneration}:${scope}`;
});

module.exports = {
    createSettingsUpdates, createAccountScopeReader, getSettingsOwner,
    queueSettingsUpdate: sharedUpdates.update,
    invalidateSettingsUpdates: sharedUpdates.invalidate,
};
