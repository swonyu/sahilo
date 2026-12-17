import { useCallback, useEffect, useState } from 'react';

type SearchableEpisode = { title?: string | null, season?: number | null, episode?: number | null };

export const matchesEpisodeSearch = (video: SearchableEpisode, value: string, releasedLabel?: string | null): boolean => {
    const query = value.trim().toLowerCase();
    if (!query) return true;
    const coordinates = /^(?:s\s*(\d+)\s*e\s*(\d+)|(\d+)\s*x\s*(\d+))$/.exec(query);
    if (coordinates) {
        return video.season === Number(coordinates[1] ?? coordinates[3]) &&
            video.episode === Number(coordinates[2] ?? coordinates[4]);
    }
    const episode = /^(?:e(?:pisode)?\s*#?\s*)?(\d+)$/.exec(query);
    if (episode) return video.episode === Number(episode[1]);
    return (typeof video.title === 'string' && video.title.toLowerCase().includes(query)) ||
        (typeof releasedLabel === 'string' && releasedLabel.toLowerCase().includes(query));
};

export const useEpisodeSearch = (scope: string) => {
    const [state, setState] = useState({ scope, query: '' });
    const query = state.scope === scope ? state.query : '';
    useEffect(() => setState({ scope, query: '' }), [scope]);
    const setQuery = useCallback((value: string) => setState({ scope, query: value }), [scope]);
    return [query, setQuery] as const;
};
