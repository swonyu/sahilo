// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// The worker exposes the persisted date form; useProfile maps it to a Date for UI.
export type RawSettings = Omit<Settings, 'streamingServerWarningDismissed'> & {
    streamingServerWarningDismissed: string | null;
};

export type SettingsPatch = Partial<Omit<Settings, 'streamingServerWarningDismissed'>> & {
    streamingServerWarningDismissed?: string | Date | null;
};

export type SettingsChange = SettingsPatch |
    ((current: Readonly<RawSettings>) => SettingsPatch | null);

export type SettingsUpdater = (change: SettingsChange) => Promise<boolean>;

export type SettingsUpdates = {
    update(transport: CoreTransport, expectedOwner: string | null, change: SettingsChange): Promise<boolean>;
    invalidate(transport: CoreTransport): void;
};

export function getSettingsOwner(profile: Pick<Profile, 'auth'>): string | null;
export function createSettingsUpdates(scope?: () => string | null): SettingsUpdates;
export function createAccountScopeReader(getAccountId: () => string | null,
    storage: Pick<Storage, 'getItem'>): () => string | null;
/** True acknowledges a core mutation; it does not acknowledge durable storage. */
export function queueSettingsUpdate(transport: CoreTransport, expectedOwner: string | null,
    change: SettingsChange): Promise<boolean>;
/** Cancels queued/read-pending work; already-posted worker messages cannot be withdrawn. */
export function invalidateSettingsUpdates(transport: CoreTransport): void;
