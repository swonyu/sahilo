// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// Capture is verified before a reversible, single-output takeover. The original
// element is never attached to MediaElementSource; failed capture leaves it alone.
const MAX_GAIN_PERCENT = 200;
const canCaptureAudio = (element, AudioContext) => Boolean(element && typeof element.captureStream === 'function' && typeof AudioContext === 'function');

function createBrowserAudioGain({ element, AudioContext, onState, isCurrent = () => true,
    schedule = setTimeout, cancel = clearTimeout, now = Date.now }) {
    let disposed = false, generation = 0, graph = null, phase = 'idle', requested = 100, waiting = null;
    const cleanups = [];
    const current = () => !disposed && isCurrent();
    const publish = (reason = null) => { if (current()) onState({ phase, reason, percent: requested, active: !!graph?.ownsMute,
        muted: graph?.ownsMute ? graph.userMuted : element.muted, volume: element.volume * requested }); };
    const listen = (target, event, callback, bucket = cleanups) => {
        target.addEventListener(event, callback); bucket.push(() => target.removeEventListener(event, callback));
    };
    function drop() {
        generation++;
        if (waiting) { waiting(); waiting = null; }
        const previous = graph; graph = null; requested = 100;
        if (!previous) return;
        if (previous.gain) previous.gain.gain.value = 0;
        // Silence the captured path BEFORE restoring ordinary output.
        if (previous.ownsMute) element.muted = previous.userMuted;
        previous.listeners.forEach((remove) => remove());
        for (const node of [previous.source, previous.analyser, previous.gain]) { try { node?.disconnect(); } catch { /* Already detached. */ } }
        previous.stream.getTracks().forEach((track) => track.stop());
        Promise.resolve(previous.context.close()).catch(() => { /* A closed graph cannot affect ordinary output. */ });
    }
    function fail(reason) { drop(); phase = 'unavailable'; publish(reason); }
    function sync() {
        if (!graph?.gain || !graph.ownsMute) return;
        // A native control may unmute the element; never leave two audible paths.
        if (!element.muted) {
            graph.gain.gain.value = 0;
            element.muted = true;
        }
        if (element.volume < .999 && requested > 100) requested = 100;
        const allowed = current() && !graph.userMuted && !element.paused && !element.ended;
        graph.gain.gain.value = allowed ? element.volume * requested / 100 : 0;
        publish();
    }
    for (const event of ['volumechange', 'play', 'pause', 'ended']) listen(element, event, sync);
    for (const event of ['emptied', 'loadstart', 'error']) listen(element, event, () => { if (graph || phase === 'checking') fail('source'); });

    async function enable() {
        if (!current()) return false;
        if (phase === 'checking' || phase === 'ready') return phase === 'ready';
        if (!canCaptureAudio(element, AudioContext)) { fail('unsupported'); return false; }
        if (element.paused || element.ended || element.readyState < 2 || element.muted || element.volume === 0) { fail('play'); return false; }
        drop(); const ticket = generation;
        phase = 'checking'; publish();
        let context, stream;
        try {
            // Both context creation and resume start within the explicit click.
            context = new AudioContext();
            const resumed = Promise.resolve(context.resume());
            resumed.catch(() => { /* The bounded await below reports resume failure. */ });
            stream = element.captureStream();
            graph = { context, stream, source: null, analyser: null, gain: null, listeners: [], ownsMute: false, userMuted: element.muted };
            const thisGraph = graph, captureStarted = now();
            // Chrome may populate/unmute captured tracks just after captureStream.
            const capturable = await new Promise((resolve) => {
                let timer, settled = false;
                const interrupt = () => finish(false);
                const finish = (value) => { if (settled) return; settled = true; cancel(timer); if (waiting === interrupt) waiting = null; resolve(value); };
                waiting = interrupt;
                const check = () => {
                    if (!current() || ticket !== generation || graph !== thisGraph) return finish(false);
                    const tracks = stream.getAudioTracks();
                    if (tracks.length && tracks.every((track) => track.readyState === 'live' && !track.muted)) return finish(true);
                    if (now() - captureStarted >= 800) return finish(false);
                    timer = schedule(check, 40);
                };
                check();
            });
            if (!current() || ticket !== generation || graph !== thisGraph) return false;
            if (!capturable) throw new Error('capture');
            const tracks = stream.getAudioTracks();
            const source = context.createMediaStreamSource(stream), analyser = context.createAnalyser(), gain = context.createGain();
            analyser.fftSize = 1024; gain.gain.value = 0;
            source.connect(analyser); source.connect(gain);
            // A zero-gain connection clocks the graph without adding sound.
            gain.connect(context.destination);
            Object.assign(thisGraph, { source, analyser, gain });
            const validateTracks = () => {
                const currentTracks = stream.getAudioTracks();
                // Initial addtrack notifications can be queued after captureStream
                // returns its populated list; only a real audio-track change matters.
                if (graph === thisGraph && (currentTracks.length !== tracks.length || currentTracks.some((track) => !tracks.includes(track)
                    || track.readyState !== 'live' || track.muted))) fail('capture');
            };
            tracks.forEach((track) => { listen(track, 'ended', validateTracks, thisGraph.listeners); listen(track, 'mute', validateTracks, thisGraph.listeners); });
            listen(stream, 'removetrack', validateTracks, thisGraph.listeners);
            listen(stream, 'addtrack', validateTracks, thisGraph.listeners);
            listen(context, 'statechange', () => { if (phase === 'ready' && graph === thisGraph && context.state !== 'running') fail('suspended'); }, thisGraph.listeners);
            const running = await new Promise((resolve) => {
                let timer, settled = false;
                const interrupt = () => finish(false);
                const finish = (value) => { if (settled) return; settled = true; cancel(timer); if (waiting === interrupt) waiting = null; resolve(value); };
                waiting = interrupt;
                timer = schedule(() => finish(false), 1500);
                resumed.then(() => finish(true), () => finish(false));
            });
            if (!current() || ticket !== generation || graph !== thisGraph) return false;
            if (!running || context.state !== 'running') throw new Error('suspended');
            const data = new Float32Array(analyser.fftSize), started = now();
            const hasSignal = await new Promise((resolve) => {
                let timer, settled = false;
                const interrupt = () => finish(false);
                const finish = (value) => { if (settled) return; settled = true; cancel(timer); if (waiting === interrupt) waiting = null; resolve(value); };
                waiting = interrupt;
                const sample = () => {
                    if (!current() || ticket !== generation || graph !== thisGraph) return finish(false);
                    analyser.getFloatTimeDomainData(data);
                    let energy = 0; for (const value of data) energy += value * value;
                    if (energy / data.length > 1e-10) return finish(true);
                    if (now() - started >= 1500) return finish(false);
                    timer = schedule(sample, 40);
                };
                sample();
            });
            if (!current() || ticket !== generation || graph !== thisGraph) return false;
            if (!hasSignal) throw new Error('silent');
            // Chrome capture is independent of element volume/mute. Transfer at
            // unity only after a real captured signal; validate again after its
            // analyser buffer has advanced, restoring native sound on failure.
            thisGraph.ownsMute = true;
            element.muted = true;
            sync();
            const takeoverStarted = now();
            const survivesMute = await new Promise((resolve) => {
                let timer, settled = false;
                const interrupt = () => finish(false);
                const finish = (value) => { if (settled) return; settled = true; cancel(timer); if (waiting === interrupt) waiting = null; resolve(value); };
                waiting = interrupt;
                const sample = () => {
                    if (!current() || ticket !== generation || graph !== thisGraph) return finish(false);
                    analyser.getFloatTimeDomainData(data);
                    let energy = 0; for (const value of data) energy += value * value;
                    if (energy / data.length > 1e-10) return finish(true);
                    if (now() - takeoverStarted >= 600) return finish(false);
                    timer = schedule(sample, 40);
                };
                timer = schedule(sample, 120);
            });
            if (!current() || ticket !== generation || graph !== thisGraph) return false;
            if (!survivesMute) throw new Error('silent');
            if (context.state !== 'running') throw new Error('suspended');
            phase = 'ready'; sync(); return true;
        } catch (error) {
            if (graph?.context !== context) {
                stream?.getTracks().forEach((track) => track.stop());
                if (context && context.state !== 'closed') Promise.resolve(context.close()).catch(() => { /* Already closed. */ });
            }
            if (current() && ticket === generation) fail(['play', 'silent', 'suspended'].includes(error.message) ? error.message : 'capture');
            return false;
        }
    }
    return {
        enable,
        setPercent(value) {
            if (!current() || phase !== 'ready' || !Number.isFinite(value)) return false;
            graph.gain.gain.value = 0;
            requested = Math.min(MAX_GAIN_PERCENT, Math.max(100, value)); element.volume = 1; sync(); return true;
        },
        setVolume(value) {
            if (!current() || !graph?.ownsMute || !Number.isFinite(value)) return false;
            graph.gain.gain.value = 0;
            const target = Math.min(MAX_GAIN_PERCENT, Math.max(0, value));
            requested = Math.max(100, target);
            graph.userMuted = false;
            // The upstream setVolume also unmutes the native element. Writing its
            // volume directly retains the sole captured path; its volumechange
            // event still updates ordinary player state.
            element.volume = Math.min(100, target) / 100;
            sync(); return true;
        },
        setMuted(value) {
            if (!current() || !graph?.ownsMute) return false;
            graph.userMuted = !!value; sync(); return true;
        },
        reset() { drop(); phase = 'idle'; publish(); },
        destroy() { disposed = true; drop(); cleanups.splice(0).forEach((remove) => remove()); },
    };
}

module.exports = { createBrowserAudioGain, canCaptureAudio, MAX_GAIN_PERCENT };
