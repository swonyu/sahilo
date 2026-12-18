// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const { deepEqual } = require('fast-equals');
const { useCore } = require('stremio/core');
const { useModelState, useCoreSuspender } = require('stremio/common');

const map = (player) => ({
    ...player,
    metaItem: player.metaItem !== null && player.metaItem.type === 'Ready' ?
        {
            ...player.metaItem,
            content: {
                ...player.metaItem.content,
                released: new Date(
                    typeof player.metaItem.content.released === 'string' ?
                        player.metaItem.content.released
                        :
                        NaN
                ),
                videos: player.metaItem.content.videos.map((video) => ({
                    ...video,
                    released: new Date(
                        typeof video.released === 'string' ?
                            video.released
                            :
                            NaN
                    ),
                }))
            }
        }
        :
        player.metaItem,
});

// Core adds navigation links to a selected stream; they are not source identity.
const streamIdentity = (stream) => {
    const identity = { ...stream };
    delete identity.deepLinks;
    return identity;
};
const matchesRequest = (current, requested) => {
    if (current === null || requested === null) return current === requested;
    if (!current || !requested) return false;
    try {
        return new URL(current.base).href === new URL(requested.base).href && deepEqual(current.path, requested.path);
    } catch {
        return false;
    }
};
const matchesRequestedSelection = (selected, requested) => selected !== null && requested
    && matchesRequest(selected.streamRequest, requested.streamRequest)
    && matchesRequest(selected.metaRequest, requested.metaRequest)
    && deepEqual(selected.subtitlesPath, requested.subtitlesPath)
    && deepEqual(streamIdentity(selected.stream), streamIdentity(requested.stream));

const usePlayer = (urlParams) => {
    const core = useCore();
    const { decodeStream } = useCoreSuspender();
    const stream = decodeStream(urlParams.stream);
    const action = React.useMemo(() => {
        if (stream !== null) {
            return {
                action: 'Load',
                args: {
                    model: 'Player',
                    args: {
                        stream,
                        streamRequest: typeof urlParams.streamTransportUrl === 'string' && typeof urlParams.type === 'string' && typeof urlParams.videoId === 'string' ?
                            {
                                base: urlParams.streamTransportUrl,
                                path: {
                                    resource: 'stream',
                                    type: urlParams.type,
                                    id: urlParams.videoId,
                                    extra: []
                                }
                            }
                            :
                            null,
                        metaRequest: typeof urlParams.metaTransportUrl === 'string' && typeof urlParams.type === 'string' && typeof urlParams.id === 'string' ?
                            {
                                base: urlParams.metaTransportUrl,
                                path: {
                                    resource: 'meta',
                                    type: urlParams.type,
                                    id: urlParams.id,
                                    extra: []
                                }
                            }
                            :
                            null,
                        subtitlesPath: typeof urlParams.type === 'string' && typeof urlParams.videoId === 'string' ?
                            {
                                resource: 'subtitles',
                                type: urlParams.type,
                                id: urlParams.videoId,
                                extra: []
                            }
                            :
                            null
                    }
                }
            };
        } else {
            return {
                action: 'Unload'
            };
        }
    }, [stream, urlParams.streamTransportUrl, urlParams.metaTransportUrl, urlParams.type, urlParams.id, urlParams.videoId]);

    const model = useModelState({ model: 'player', action, map });
    // The core can accept Load before its model refresh reaches React. A fresh
    // selection owner per request also invalidates old media when revisiting a
    // source whose model was retained by the reducer's deep-equality check.
    const selected = React.useMemo(() => action.action === 'Load'
        && matchesRequestedSelection(model.selected, action.args.args) ? { ...model.selected } : null,
    [action, model.selected]);
    const player = React.useMemo(() => selected === model.selected ? model : { ...model, selected }, [model, selected]);

    // Only a committed route/source may report time. Its Load effect runs before
    // Player's progress effect, which can still have the preceding model state.
    const progressOwner = React.useMemo(() => ({
        transport: core.transport,
        valid: action.action === 'Load' && matchesRequestedSelection(player.selected, action.args.args),
    }), [core.transport, action, player.selected]);
    const committedProgressOwner = React.useRef(null);
    React.useLayoutEffect(() => {
        committedProgressOwner.current = progressOwner;
        return () => {
            if (committedProgressOwner.current === progressOwner) committedProgressOwner.current = null;
        };
    }, [progressOwner]);

    const videoParamsChanged = React.useCallback((videoParams) => {
        core.transport.dispatch({
            action: 'Player',
            args: {
                action: 'VideoParamsChanged',
                args: { videoParams }
            }
        }, 'player');
    }, [core.transport]);
    const timeChanged = React.useCallback((time, duration, device) => {
        if (committedProgressOwner.current !== progressOwner || !progressOwner.valid) return;
        // live streams have no duration - report 0 instead of skipping the
        // action, otherwise the library item is never updated while watching
        if (typeof time === 'number' && typeof device === 'string') {
            progressOwner.transport.dispatch({
                action: 'Player',
                args: {
                    action: 'TimeChanged',
                    args: {
                        time: Math.max(0, Math.round(time)),
                        duration: typeof duration === 'number' ? Math.max(0, Math.round(duration)) : 0,
                        device,
                    }
                }
            }, 'player');
        }
    }, [progressOwner]);

    const seek = React.useCallback((time, duration, device) => {
        if (typeof time === 'number' && typeof duration === 'number' && typeof device === 'string') {
            core.transport.dispatch({
                action: 'Player',
                args: {
                    action: 'Seek',
                    args: {
                        time: Math.max(0, Math.round(time)),
                        duration: Math.max(0, Math.round(duration)),
                        device,
                    }
                }
            }, 'player');
        }
    }, [core.transport]);

    const ended = React.useCallback(() => {
        core.transport.dispatch({
            action: 'Player',
            args: {
                action: 'Ended'
            }
        }, 'player');
    }, [core.transport]);
    const pausedChanged = React.useCallback((paused) => {
        core.transport.dispatch({
            action: 'Player',
            args: {
                action: 'PausedChanged',
                args: { paused }
            }
        }, 'player');
    }, [core.transport]);
    const nextVideo = React.useCallback(() => {
        core.transport.dispatch({
            action: 'Player',
            args: {
                action: 'NextVideo'
            }
        }, 'player');
    }, [core.transport]);

    const streamStateChanged = React.useCallback((partialStreamState) => {
        return core.transport.dispatch({
            action: 'Player',
            args: {
                action: 'StreamStateChanged',
                args: {
                    state: {
                        ...player.streamState,
                        ...partialStreamState,
                    },
                },
            },
        }, 'player');
    }, [player.streamState, core.transport]);

    return [player, videoParamsChanged, streamStateChanged, timeChanged, seek, pausedChanged, ended, nextVideo];
};

module.exports = usePlayer;
