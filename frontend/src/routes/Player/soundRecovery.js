// These are player controls, not a test of whether speakers are producing sound.
const getSoundRecovery = (state = {}) => ({
    muted: state.muted === true,
    zeroVolume: state.volume === 0,
    canRestoreVolume: state.muted === true || state.volume === 0,
    trackCount: Array.isArray(state.audioTracks) ? state.audioTracks.length : 0,
});

const restorePlayerSound = (state, setMuted, setVolume) => {
    const recovery = getSoundRecovery(state);
    // Keep an existing nonzero volume. Only restore a silent slider on explicit click.
    if (recovery.zeroVolume) setVolume(50);
    if (recovery.muted) setMuted(false);
    return recovery.canRestoreVolume;
};

module.exports = { getSoundRecovery, restorePlayerSound };
