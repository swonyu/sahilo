import { useCallback, useEffect, useMemo, useState } from 'react';

type EpisodeSelection = { season: number, episode: number };
const DEFAULT_SELECTION: EpisodeSelection = { season: 1, episode: 1 };

export const isValidEpisodeSelection = ({ season, episode }: EpisodeSelection): boolean =>
    Number.isSafeInteger(season) && season >= 0 && Number.isSafeInteger(episode) && episode >= 0;

// Router params are already decoded. Match the complete title prefix so custom
// identifiers containing colons are not mistaken for season/episode coordinates.
export const parseEpisodeSelection = (seriesId?: string, videoId?: string): EpisodeSelection | null => {
    if (!seriesId || !videoId?.startsWith(`${seriesId}:`)) return null;
    const match = /^(\d+):(\d+)$/.exec(videoId.slice(seriesId.length + 1));
    if (!match) return null;
    const selection = { season: Number(match[1]), episode: Number(match[2]) };
    return isValidEpisodeSelection(selection) ? selection : null;
};

const useEpisodeSelection = (seriesId?: string, videoId?: string) => {
    const identity = JSON.stringify([seriesId, videoId]);
    const current = useMemo(() => parseEpisodeSelection(seriesId, videoId), [seriesId, videoId]);
    const initial = current ?? DEFAULT_SELECTION;
    const [draft, setDraft] = useState(() => ({ identity, ...initial }));
    // The identity guard also prevents stale coordinates before this effect runs.
    const selection = draft.identity === identity ? draft : initial;
    useEffect(() => setDraft({ identity, ...initial }), [identity, initial]);
    const setCoordinate = useCallback((field: keyof EpisodeSelection, value: number) => {
        setDraft((previous) => ({
            ...(previous.identity === identity ? previous : initial), identity, [field]: value,
        }));
    }, [identity, initial]);
    const setSeason = useCallback((value: number) => setCoordinate('season', value), [setCoordinate]);
    const setEpisode = useCallback((value: number) => setCoordinate('episode', value), [setCoordinate]);
    const disabled = !isValidEpisodeSelection(selection) ||
        (current !== null && current.season === selection.season && current.episode === selection.episode);
    return { season: selection.season, episode: selection.episode, setSeason, setEpisode, disabled };
};

export default useEpisodeSelection;
