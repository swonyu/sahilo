import { useEffect } from 'react';
import { usePlatform } from 'stremio/common';

const useMediaSession = (
    videoState: VideoState,
    player: Player,
    fullscreen: boolean,
    onPlayRequested: () => void,
    onPauseRequested: () => void,
    onNextVideoRequested: () => void,
) => {
    const { shell } = usePlatform();
    const { active: shellActive, send: shellSend } = shell;

    useEffect(() => {
        if (!('audioSession' in navigator)) return;
        const audioSession = (navigator as any).audioSession;
        audioSession.type = fullscreen ? 'ambient' : 'playback';
        return () => {
            audioSession.type = 'playback';
        };
    }, [fullscreen]);

    // Playback state
    useEffect(() => {
        if (navigator.mediaSession) {
            const playbackState = !videoState.loaded || typeof videoState.paused !== 'boolean' ? 'none' : videoState.paused ? 'paused' : 'playing';
            navigator.mediaSession.playbackState = playbackState;
        }

        if (shellActive) {
            shellSend('media.status', {
                paused: !videoState.loaded || !!videoState.paused,
            });
        }

        return () => {
            if (navigator.mediaSession) {
                navigator.mediaSession.playbackState = 'none';
            }
        };
    }, [videoState.paused, videoState.loaded, shellActive, shellSend]);

    useEffect(() => {
        return () => {
            if (shellActive) {
                shellSend('media.status', {
                    paused: true,
                });
            }
        };
    }, [shellActive, shellSend]);

    // Metadata
    useEffect(() => {
        const metaItem = player.selected && player.metaItem?.type === 'Ready' ? player.metaItem.content as MetaItemPlayer : null;
        const videoId = player.selected ? player.selected?.streamRequest?.path?.id : null;
        const video = metaItem?.videos.find(({ id }) => id === videoId);

        const videoInfo = typeof video?.season === 'number' && typeof video?.episode === 'number' ?
            ` (${video.season}x${video.episode})` : '';
        const videoTitle = video ? `${video.title}${videoInfo}` : null;
        const metaTitle = metaItem ? metaItem.name : null;
        const imageUrl = metaItem ? metaItem.logo : null;

        const title = videoTitle ?? metaTitle;
        const artist = (videoTitle && metaTitle) ?? undefined;
        const artwork = imageUrl ? [{ src: imageUrl }] : undefined;

        const mediaSession = navigator.mediaSession;
        const metadata = title && mediaSession ? new MediaMetadata({ title, artist, artwork }) : null;
        if (mediaSession) mediaSession.metadata = metadata;

        if (title && shellActive) {
            shellSend('media.metadata', {
                title,
                artist,
                artUrl: imageUrl,
            });
        }

        return () => {
            // Do not retain the previous video's title after leaving or loading
            // another source, or clear metadata installed by a newer owner.
            if (mediaSession && mediaSession.metadata === metadata) mediaSession.metadata = null;
        };
    }, [player.metaItem, player.selected, shellActive, shellSend]);

    // Callbacks
    useEffect(() => {
        const mediaSession = navigator.mediaSession;
        if (!mediaSession) return;

        const setActionHandler = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
            try {
                mediaSession.setActionHandler(action, handler);
            } catch (error) {
                // Capabilities differ per action. An unsupported media key must
                // not prevent the other controls from registering or cleaning up.
                if (error instanceof TypeError || (error as { name?: string })?.name === 'NotSupportedError') return;
                throw error;
            }
        };

        setActionHandler('play', onPlayRequested);
        setActionHandler('pause', onPauseRequested);
        setActionHandler('nexttrack', player.nextVideo ? onNextVideoRequested : null);

        return () => {
            setActionHandler('play', null);
            setActionHandler('pause', null);
            setActionHandler('nexttrack', null);
        };
    }, [player.nextVideo, onPlayRequested, onPauseRequested, onNextVideoRequested]);

    useEffect(() => {
        const onMediaStatus = ({ paused }: MediaStatus) => {
            if (paused) {
                onPauseRequested();
            } else {
                onPlayRequested();
            }
        };

        shell.on('media.status', onMediaStatus);

        return () => {
            shell.off('media.status', onMediaStatus);
        };
    }, [shell, onPlayRequested, onPauseRequested]);
};

export default useMediaSession;
