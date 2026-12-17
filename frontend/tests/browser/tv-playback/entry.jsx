import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import TvPlaybackMenu from '../../../src/routes/Player/TvPlaybackMenu';
import useCastDevice from '../../../src/routes/Player/useCastDevice';
function App() {
    const containerRef = useRef(null), external = useRef(false);
    const [open, setOpen] = useState(false), [shell,setShell] = useState(false), [paused,setPaused] = useState(false), [session,setSession] = useState(null);
    const video = { state: { paused, time: 10000, subtitlesTracks: [], selectedSubtitlesTrackId: null, extraSubtitlesTracks: [], selectedExtraSubtitlesTrackId: null, extraSubtitlesDelay: 0 }, setPaused };
    const cast = useCastDevice('https://media.example/fixture.mp4',session,video,external);
    return <main><h1>Play on TV · local acceptance fixture</h1>
        <p>Actual menu and recovery hook. Simulated TV/core: this page never connects to a physical TV.</p>
        <div className="toolbar"><button onClick={() => { setShell(!shell); setOpen(false); }}>Mode: {shell ? 'Native shell' : 'Browser'}</button>
            <button onClick={() => setOpen(true)}>Play on TV</button><button onClick={() => setPaused(!paused)}>Local {paused ? 'play' : 'pause'}</button>
            <button onClick={() => setSession({id:1,device:'test-tv',status:{type:'Playing'}})}>Simulate TV playing</button>
            <button onClick={() => setSession({id:1,device:'test-tv',status:{type:'Err'}})}>Simulate TV error</button>
            <button onClick={() => setSession(null)}>Simulate TV stopped</button></div>
        <output>Local playback: {paused ? 'paused' : 'playing'} · TV: {cast.connecting ? 'connecting' : cast.stopping ? 'stopping' : cast.connected ? 'playing' : 'idle'}</output>
        <div ref={containerRef}><video aria-label="Native video capability target" /></div>
        {open && <TvPlaybackMenu containerRef={containerRef} shell={shell} devices={[{id:'test-tv',name:'Living room TV / تلفزيون غرفة المعيشة'}]}
            loading={false} shellSupported={true} connecting={cast.connecting} connected={cast.connected} stopping={cast.stopping} nativeError={cast.error}
            onDeviceSelected={cast.castToDevice} onRefresh={() => undefined} onStop={cast.stopCasting} onClose={() => setOpen(false)} />}
    </main>;
}
createRoot(document.getElementById('root')).render(<App />);
