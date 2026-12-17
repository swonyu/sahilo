// Copyright (C) 2017-2026 Smart code 203358507

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useRouteActive } from 'stremio/common/useRouteFocused';

type PlayerStatistics = Pick<Statistics, 'infoHash' | 'peers' | 'downloadSpeed' | 'downloaded' | 'streamLen' | 'streamProgress'>;
type StatisticsOwner = {
    selection: Player['selected'],
    url: string,
    transportUrl: string,
    infoHash: string,
};
type StatisticsState = {
    owner: StatisticsOwner | null,
    value: PlayerStatistics | null,
    error: boolean,
};

const getLoadingProgress = (infoHash: string | null, statistics: PlayerStatistics | null) => {
    if (infoHash === null) {
        return 100;
    }
    if (statistics === null) {
        return 0;
    }

    const MB = 1024 * 1024;
    const peerScore = Math.min(1, statistics.peers / 8) * 20;
    const minDownload = Math.min(8 * MB, Math.max(2 * MB, (statistics.streamLen ?? 0) * 0.008));
    const downloadedScore = Math.min(1, statistics.downloaded / minDownload) * 70;
    const speedScore = Math.min(1, statistics.downloadSpeed / MB) * 10;

    return Math.min(99, peerScore + downloadedScore + speedScore);
};

const nonNegative = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const readStatistics = (value: unknown, infoHash: string): PlayerStatistics => {
    const statistics = value as Partial<PlayerStatistics> | null;
    if (!statistics || typeof statistics.infoHash !== 'string' || statistics.infoHash.toLowerCase() !== infoHash
        || !nonNegative(statistics.peers) || !nonNegative(statistics.downloadSpeed) || !nonNegative(statistics.downloaded)
        || (statistics.streamLen !== null && statistics.streamLen !== undefined && !nonNegative(statistics.streamLen))
        || (statistics.streamProgress !== null && statistics.streamProgress !== undefined && !nonNegative(statistics.streamProgress))) {
        throw new Error('Invalid torrent statistics');
    }
    return {
        infoHash,
        peers: statistics.peers,
        downloadSpeed: statistics.downloadSpeed,
        downloaded: statistics.downloaded,
        streamLen: statistics.streamLen ?? null,
        streamProgress: statistics.streamProgress ?? null,
    };
};

const useStatistics = (player: Player, streamingServer: StreamingServer) => {
    const routeActive = useRouteActive();
    const stream = routeActive && player.selected !== null && player.stream?.type === 'Ready' ? player.stream.content : null;
    const infoHash = stream?.infoHash ?? null;
    const fileIdx = stream?.fileIdx ?? null;
    const transportUrl = streamingServer.selected?.transportUrl;
    const owner = useMemo<StatisticsOwner | null>(() => {
        if (infoHash === null || typeof transportUrl !== 'string'
            || !/^[a-f\d]{40}$/i.test(infoHash) || (fileIdx !== null && (!Number.isSafeInteger(fileIdx) || fileIdx < 0))) {
            return null;
        }
        try {
            const base = new URL(transportUrl);
            if (base.protocol !== 'http:' && base.protocol !== 'https:') return null;
            const hash = infoHash.toLowerCase();
            return {
                selection: player.selected,
                url: new URL(hash + (fileIdx === null ? '' : '/' + fileIdx) + '/stats.json', base).href,
                transportUrl: base.href,
                infoHash: hash,
            };
        } catch {
            return null;
        }
    }, [transportUrl, infoHash, fileIdx, player.selected]);
    const committedOwner = useRef<StatisticsOwner | null>(null);
    const [state, setState] = useState<StatisticsState>({ owner: null, value: null, error: false });

    useLayoutEffect(() => {
        committedOwner.current = owner;
        return () => {
            if (committedOwner.current === owner) committedOwner.current = null;
        };
    }, [owner]);

    useEffect(() => {
        if (owner === null) return undefined;

        let active = true;
        let pending = false;
        let cancelRequest: (() => void) | null = null;
        const requestStatistics = async () => {
            if (pending || !active || committedOwner.current !== owner) return;
            pending = true;
            const controller = new AbortController();
            const cancelled = new Promise<never>((_, reject) => {
                cancelRequest = () => {
                    controller.abort();
                    reject(new Error('Statistics request cancelled'));
                };
            });
            const timeout = window.setTimeout(() => cancelRequest?.(), 4500);
            try {
                // Core Ready statistics retain the preceding file while the
                // next request is pending. Bind this exact response to its
                // committed owner, preserving the core's request policy.
                const response = fetch(owner.url, {
                    method: 'GET',
                    credentials: 'same-origin',
                    mode: 'cors',
                    cache: 'default',
                    redirect: 'follow',
                    headers: { 'Content-Type': 'application/json' },
                    signal: controller.signal,
                }).then(async (result) => {
                    if (!result.ok) throw new Error('Torrent statistics request failed');
                    return readStatistics(await result.json(), owner.infoHash);
                });
                const value = await Promise.race([response, cancelled]);
                if (active && committedOwner.current === owner && !controller.signal.aborted) {
                    setState({ owner, value, error: false });
                }
            } catch {
                if (active && committedOwner.current === owner) {
                    setState({ owner, value: null, error: true });
                }
            } finally {
                window.clearTimeout(timeout);
                cancelRequest = null;
                pending = false;
            }
        };

        void requestStatistics();
        const interval = window.setInterval(requestStatistics, 5000);
        return () => {
            active = false;
            window.clearInterval(interval);
            cancelRequest?.();
        };
    }, [owner]);

    // Peers and speed belong to the torrent. Completion and the file-sized
    // loading estimate must wait for a response owned by this exact selection.
    const statistics = owner !== null && state.owner?.transportUrl === owner.transportUrl
        && state.owner?.infoHash === owner.infoHash ? state.value : null;
    const fileStatistics = state.owner === owner ? statistics : null;
    return {
        infoHash,
        peers: statistics?.peers ?? 0,
        speed: statistics ? Number((statistics.downloadSpeed / 1000 / 1000).toFixed(2)) : 0,
        completed: typeof fileStatistics?.streamProgress === 'number' ? Number((fileStatistics.streamProgress * 100).toFixed(2)) : null,
        progress: getLoadingProgress(infoHash, fileStatistics),
        error: state.owner === owner && state.error,
    };
};

export default useStatistics;
