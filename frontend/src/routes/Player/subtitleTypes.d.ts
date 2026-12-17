// Copyright (C) 2017-2026 Smart code 203358507

type SubtitleTrack = {
    id: string,
    lang: string,
    label?: string | null,
    origin?: string,
    url?: string | null,
    fallbackUrl?: string | null,
    embedded?: boolean,
    local?: boolean,
    exclusive?: boolean,
    ass?: boolean,
    buffer?: ArrayBuffer,
};

type ExtraSubtitlesLoadState = { id: string, requestId: number, status: 'loading' | 'failed', reason: string | null, previousActive: boolean } | null;

type SubtitleSource = 'embedded' | 'external';

type VideoSubtitleState = {
    manifest?: { commands?: string[] } | null,
    stream: unknown | null,
    streamSelection: Player['selected'],
    subtitlesTracks: SubtitleTrack[],
    selectedSubtitlesTrackId: string | null,
    subtitlesOffset: number | null,
    subtitlesSize: number | null,
    extraSubtitlesTracks: SubtitleTrack[],
    selectedExtraSubtitlesTrackId: string | null,
    extraSubtitlesLoadState?: ExtraSubtitlesLoadState,
    extraSubtitlesOffset: number | null,
    extraSubtitlesDelay: number | null,
    extraSubtitlesSize: number | null,
    assSubtitlesStylingActive: boolean,
};

type VideoEvents = {
    on: (event: string, listener: (...args: any[]) => void) => void,
    off: (event: string, listener: (...args: any[]) => void) => void,
};

type VideoController = {
    events: VideoEvents,
    state: VideoSubtitleState,
    addExtraSubtitlesTracks: (tracks: SubtitleTrack[]) => void,
    addLocalSubtitles: (filename: string, buffer: ArrayBuffer) => void,
    setSubtitlesTrack: (id: string | null) => void,
    setExtraSubtitlesTrack: (id: string | null) => void,
    retryExtraSubtitlesTrack: (id: string, requestId: number) => void,
    setSubtitlesDelay: (delay: number) => void,
    setSubtitlesSize: (size: number) => void,
    setSubtitlesOffset: (offset: number) => void,
    setSubtitlesTextColor: (color: string) => void,
    setSubtitlesBackgroundColor: (color: string) => void,
    setSubtitlesOutlineColor: (color: string) => void,
};

type SubtitleSwitchPreference = { mode: 'off' } | { mode: 'language', language: string };

type SubtitleSwitch = {
    accountId: string | null,
    titleId?: string,
    videoId?: string,
    type?: string,
    token?: string,
};

type UseSubtitlesArgs = {
    player: Player,
    video: VideoController,
    settings: Settings,
    streamStateChanged: (state: Partial<StreamState>) => void,
    subtitleSwitch?: SubtitleSwitch,
    menusOpen: boolean,
    closeMenus: () => void,
    closeSubtitlesMenu: () => void,
    toggleSubtitlesMenu: () => void,
};

type SubtitlesMenuProps = {
    onLocalSubtitleFileSelected?: (file: File) => Promise<void>,
    subtitlesLanguage: string | null,
    interfaceLanguage: string,
    subtitlesTracks: SubtitleTrack[],
    selectedSubtitlesTrackId: string | null,
    subtitlesOffset: number | null,
    subtitlesSize: number | null,
    extraSubtitlesTracks: SubtitleTrack[],
    selectedExtraSubtitlesTrackId: string | null,
    extraSubtitlesLoadState?: ExtraSubtitlesLoadState,
    extraSubtitlesOffset: number | null,
    extraSubtitlesDelay: number | null,
    extraSubtitlesSize: number | null,
    assSubtitlesStylingActive: boolean,
    onSubtitlesTrackSelected: (track: SubtitleTrack | null) => void,
    onRetryExtraSubtitles: () => void,
    onExtraSubtitlesTrackSelected: (track: SubtitleTrack | null) => void,
    onSubtitlesOffsetChanged: (offset: number) => void,
    onSubtitlesSizeChanged: (size: number) => void,
    onExtraSubtitlesOffsetChanged: (offset: number) => void,
    onExtraSubtitlesDelayChanged: (delay: number) => void,
    onExtraSubtitlesSizeChanged: (size: number) => void,
};

type UseSubtitlesResult = {
    canImportLocalSubtitles: boolean,
    getSubtitleSwitchPreference: () => SubtitleSwitchPreference | null,
    streamSubtitles: SubtitleTrack[],
    allSubtitleTracks: SubtitleTrack[],
    extraSubtitleTracks: SubtitleTrack[],
    selectedExtraSubtitleTrackId: string | null,
    subtitlesMenuProps: SubtitlesMenuProps,
};
