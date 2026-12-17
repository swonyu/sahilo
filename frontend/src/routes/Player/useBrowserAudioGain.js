// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const { createBrowserAudioGain, canCaptureAudio } = require('./browserAudioGain');

function useBrowserAudioGain({ enabled, owner, selection, stream, manifest, containerRef, volume, muted, setVolume, setMuted }) {
    const session = React.useRef(null), currentInput = React.useRef(null);
    const [state, setState] = React.useState({ available: false, phase: 'idle', reason: null, percent: 100 });
    React.useLayoutEffect(() => {
        currentInput.current = { enabled, owner, selection, stream, setVolume, setMuted };
    });
    React.useLayoutEffect(() => {
        const element = enabled ? containerRef.current?.querySelector('video') : null;
        const Context = typeof window !== 'undefined' ? window.AudioContext : null;
        const available = canCaptureAudio(element, Context);
        setState({ available, phase: 'idle', reason: null, percent: 100 });
        if (!available) return;
        const token = { element, model: null };
        const owns = () => session.current === token && currentInput.current?.enabled && currentInput.current.owner === owner
            && currentInput.current.selection === selection && currentInput.current.stream === stream
            && containerRef.current?.querySelector('video') === element;
        token.model = createBrowserAudioGain({ element, AudioContext: Context, isCurrent: owns,
            onState: (value) => { if (owns()) setState({ available: true, ...value }); } });
        session.current = token;
        return () => { if (session.current === token) session.current = null; token.model.destroy(); };
    }, [enabled, owner, selection, stream, manifest, containerRef]);

    const enable = React.useCallback(() => session.current?.model.enable(), []);
    const reset = React.useCallback(() => {
        session.current?.model.reset();
        // Resetting an active boost returns to unity; otherwise preserve the user's volume.
    }, []);
    const changeVolume = React.useCallback((requested) => {
        if (!Number.isFinite(requested)) return;
        const model = session.current?.model;
        const target = Math.max(0, requested);
        if (!model?.setVolume(target)) currentInput.current?.setVolume(target);
    }, []);
    const changeMuted = React.useCallback((value) => {
        if (!session.current?.model.setMuted(value)) currentInput.current?.setMuted(value);
    }, []);
    const effectiveVolume = enabled && state.active ? state.volume : volume;
    const effectiveMuted = enabled && state.active ? state.muted : muted;
    return { volume: effectiveVolume, muted: effectiveMuted, changeVolume, changeMuted, controls: enabled && state.available ? { ...state, enable, reset } : null };
}

module.exports = useBrowserAudioGain;
