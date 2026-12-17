// Streamio TV playback additions, 2026. GPL-2.0; see frontend/LICENSE.md.

const isPickerCancellation = (error) => ['cancel', 'cancelled', 'canceled', 'AbortError', 'NotFoundError']
    .includes(typeof error === 'string' ? error : error?.code || error?.name);

const getTvPlaybackError = (error) => {
    if (isPickerCancellation(error)) return '';
    const code = typeof error === 'string' ? error : error?.code || error?.name;
    if (code === 'NotAllowedError' || code === 'SecurityError') {
        return 'Allow local network access for this browser, then choose your TV again.';
    }
    if (code === 'NotSupportedError') return 'This source cannot play on that TV. Try another source or continue here.';
    return 'Could not connect to the TV. Check that both devices are on the same network, then try again.';
};

const getNativeTvCapabilities = (video) => ({
    airplay: typeof video?.webkitShowPlaybackTargetPicker === 'function' && !video.disableRemotePlayback && !video.webkitWirelessVideoPlaybackDisabled,
    remote: typeof video?.remote?.prompt === 'function' && !video.disableRemotePlayback,
    connected: Boolean(video?.webkitCurrentPlaybackTargetIsWireless || video?.remote?.state === 'connected'),
});

// Open a system picker synchronously from the user's click. Never copy URLs,
// change the media source, pause playback or assume that a resolved picker means
// media actually loaded on the receiver. State is observed separately.
const requestNativeTvPlayback = (video) => {
    const capabilities = getNativeTvCapabilities(video);
    if (capabilities.airplay) return video.webkitShowPlaybackTargetPicker();
    if (capabilities.remote) return video.remote.prompt();
    throw Object.assign(new Error('Native TV playback is unavailable'), { name: 'NotSupportedError' });
};

const getTvSourceNotice = (video) => {
    const source = video?.currentSrc || '';
    if (source.startsWith('blob:') || source.startsWith('mediasource:')) {
        return 'This source uses browser playback. If the TV cannot open it, choose another source or use screen mirroring.';
    }
    return 'The TV must be able to open the selected source. Video quality, audio and subtitles depend on the TV and source.';
};

// Core PlayingOnDevice events contain a device id, not a request id. Never
// let this legacy external-player listener bypass TV session correlation.
const subscribeExternalDevicePlayback = (core, devices, onPlaying) => {
    const externalIds = new Set((Array.isArray(devices) ? devices : [])
        .filter((device) => device?.type === 'external' && typeof device.id === 'string')
        .map((device) => device.id));
    const onEvent = (name, args) => {
        if (name === 'PlayingOnDevice' && typeof args?.device === 'string' && externalIds.has(args.device)) onPlaying();
    };
    core.on('event', onEvent);
    return () => core.off('event', onEvent);
};

module.exports = { subscribeExternalDevicePlayback, isPickerCancellation, getTvPlaybackError, getNativeTvCapabilities, requestNativeTvPlayback, getTvSourceNotice };
