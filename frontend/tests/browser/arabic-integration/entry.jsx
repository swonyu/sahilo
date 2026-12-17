import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import EventEmitter from 'eventemitter3';
import withHTMLSubtitles from '@stremio/stremio-video/src/withHTMLSubtitles/withHTMLSubtitles';
import { prepareLocalSubtitleBuffer } from '../../../src/routes/Player/localSubtitleEncoding';
import { normalizeSubtitleTracks } from '../../../src/routes/Player/subtitleLanguage';
import * as languages from '../../../src/common/languages';

const SubtitlesMenu = require('../../../src/routes/Player/SubtitlesMenu');
const en = {
    PLAYER_SUBTITLES_LANGUAGES: 'Languages', PLAYER_SUBTITLES_VARIANTS: 'Variants', PLAYER_SUBTITLES_SETTINGS: 'Settings',
    PLAYER_SUBTITLES_DISABLED: 'Subtitles off', OFF: 'Off', LOCAL: 'Local', EMBEDDED: 'Embedded', EXCLUSIVE: 'Stream',
    DELAY: 'Delay', SIZE: 'Size', OFFSET: 'Offset', PLAYER_SUBTITLES_VERTICAL_POSITION: 'Vertical position', REMOTE_RETRY: 'Retry'
};
i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } });

const srt = (text) => `1\n00:00:00,000 --> 00:00:12,000\n${text}\n`;
const seed = normalizeSubtitleTracks([
    { id: 'ar-failed', lang: 'ar-SA', label: 'Arabic · intentionally unavailable', origin: 'Fixture failure case', url: '/missing-subtitle.srt' },
    { id: 'ar-good', lang: 'Arabic', label: 'العربية · UTF-8', origin: 'Fixture UTF-8', content: srt('مرحباً بكم في Streamio — الحلقة 12 (2026)\nهذا سطر عربي ثانٍ لاختبار اتجاه النص وعلامات الترقيم.') },
    { id: 'ar-long', lang: 'ara', label: 'العربية · نص طويل ومختلط', origin: 'Fixture long cue', content: srt('هذا اختبار طويل للنص العربي المختلط مع English 123 — لا توجد وسائط حقيقية هنا. '.repeat(4) + '<b>نص عريض</b> <script>alert("unsafe")</script>') },
    { id: 'ar-cp1256', lang: 'arb', label: 'العربية · Windows-1256', origin: 'Fixture cp1256', buffer: new Uint8Array([...new TextEncoder().encode('1\n00:00:00,000 --> 00:00:12,000\n'), 0xe3, 0xd1, 0xcd, 0xc8, 0xc7, 10]).buffer },
    { id: 'en-track', lang: 'en-US', label: 'English · UTF-8', origin: 'Fixture English', content: srt('English cue with Arabic: مرحباً — Episode 12.') }
], languages.find);

let activeBackend;
function SyntheticVideo() {
    this.events = new EventEmitter();
    this.state = { time: 0, paused: true, buffering: false, playbackSpeed: 1, subtitlesTracks: [], selectedSubtitlesTrackId: null };
    activeBackend = this;
    this.on = (...args) => this.events.on(...args);
    this.dispatch = (action) => {
        if (action.type === 'observeProp') this.events.emit('propValue', action.propName, this.state[action.propName] ?? null);
        if (action.type === 'setProp') {
            this.state[action.propName] = action.propValue;
            this.events.emit('propChanged', action.propName, action.propValue);
        }
    };
}
SyntheticVideo.manifest = { name: 'Synthetic clock backend', props: ['time', 'paused', 'buffering', 'playbackSpeed', 'subtitlesTracks', 'selectedSubtitlesTrackId'], commands: ['load', 'unload', 'destroy'], events: ['propValue', 'propChanged', 'error'] };
SyntheticVideo.canPlayStream = () => Promise.resolve(true);
const Wrapped = withHTMLSubtitles(SyntheticVideo);
let engine;

function App() {
    const stage = useRef(null);
    const media = useRef(null);
    const localAId = useRef(null);
    const [tracks, setTracks] = useState(seed);
    const [selected, setSelected] = useState(null);
    const [loadState, setLoadState] = useState(null);
    const [size, setSize] = useState(null);
    const [delay, setDelay] = useState(null);
    const [offset, setOffset] = useState(null);
    const [nativeASS, setNativeASS] = useState(false);
    const [log, setLog] = useState([]);
    const [engineRun, setEngineRun] = useState(0);
    const [clock, setClock] = useState({ time: 0, paused: true, playbackSpeed: 1 });

    const record = (line) => setLog((old) => [`${new Date().toLocaleTimeString()} ${line}`, ...old].slice(0, 40));
    const requestProp = (name, value) => engine?.dispatch({ type: 'setProp', propName: name, propValue: value });

    const addGoodLocalA = () => {
        const bytes = new TextEncoder().encode(srt('هذه ترجمة عربية محلية سليمة A — Local subtitle 12.'));
        const buffer = prepareLocalSubtitleBuffer(bytes.buffer, 'ara', languages.find);
        engine?.dispatch({ type: 'command', commandName: 'addLocalSubtitles', commandArgs: { filename: 'Arabic valid local A.srt', buffer } });
        record('Added valid local A using the real addLocalSubtitles command');
    };

    useEffect(() => {
        const video = new Wrapped({ containerElement: stage.current, shellTransport: nativeASS ? { capabilities: { nativeAssSubtitles: true } } : null });
        engine = video;
        const onProp = (name, value) => {
            if (name === 'selectedExtraSubtitlesTrackId') {
                setSelected(value);
                if (value && value === localAId.current) requestProp('extraSubtitlesDelay', 1500);
            }
            if (name === 'extraSubtitlesLoadState') setLoadState(value);
            if (name === 'extraSubtitlesDelay') setDelay(value);
            if (name === 'extraSubtitlesSize') setSize(value);
            if (name === 'extraSubtitlesOffset') setOffset(value);
            if (name === 'time' || name === 'paused' || name === 'playbackSpeed') {
                setClock((old) => ({ ...old, [name]: value }));
            }
        };
        video.on('propChanged', onProp);
        video.on('propValue', onProp);
        video.on('error', (error) => record(`Engine error: ${error?.message || String(error)}`));
        video.on('extraSubtitlesTrackLoaded', (track) => record(`Track loaded: ${track.label || track.id}`));
        video.on('extraSubtitlesTrackAdded', (track) => {
            setTracks((old) => old.some((item) => item.id === track.id) ? old : [...old, track]);
            if (track.local && /malformed replacement B/i.test(track.label || '')) requestProp('selectedExtraSubtitlesTrackId', track.id);
            if (track.local && /valid local A/i.test(track.label || '')) {
                localAId.current = track.id;
                requestProp('selectedExtraSubtitlesTrackId', track.id);
                record(`Requested wrapper selection of local A (${track.id})`);
            }
        });
        video.dispatch({ type: 'command', commandName: 'load', commandArgs: { stream: {}, assSubtitlesStyling: false } });
        video.dispatch({ type: 'command', commandName: 'addExtraSubtitlesTracks', commandArgs: { tracks: seed } });
        ['time', 'paused', 'buffering', 'playbackSpeed', 'extraSubtitlesLoadState', 'selectedExtraSubtitlesTrackId', 'extraSubtitlesDelay', 'extraSubtitlesSize', 'extraSubtitlesOffset'].forEach((propName) => video.dispatch({ type: 'observeProp', propName }));
        addGoodLocalA();
        return () => {
            video.dispatch({ type: 'command', commandName: 'destroy' });
            engine = null;
            activeBackend = null;
            localAId.current = null;
        };
    }, [engineRun]);

    useEffect(() => {
        const element = media.current;
        if (!element) return undefined;
        const sync = () => {
            const values = { time: Math.round(element.currentTime * 1000), paused: element.paused, playbackSpeed: element.playbackRate };
            setClock(values);
            if (activeBackend) {
                Object.assign(activeBackend.state, values);
                for (const [name, value] of Object.entries(values)) activeBackend.events.emit('propChanged', name, value);
            }
        };
        ['timeupdate', 'play', 'pause', 'seeked', 'ratechange', 'loadedmetadata'].forEach((name) => element.addEventListener(name, sync));
        sync();
        return () => ['timeupdate', 'play', 'pause', 'seeked', 'ratechange', 'loadedmetadata'].forEach((name) => element.removeEventListener(name, sync));
    }, [engineRun]);

    const importMalformed = () => {
        const body = new TextEncoder().encode('this is intentionally not a subtitle cue');
        const buffer = prepareLocalSubtitleBuffer(body.buffer, 'ara', languages.find);
        engine?.dispatch({ type: 'command', commandName: 'addLocalSubtitles', commandArgs: { filename: 'Arabic malformed replacement B.srt', buffer } });
        record('Imported malformed local replacement B through the real command');
    };
    const retry = () => {
        if (loadState?.id) engine?.dispatch({ type: 'command', commandName: 'retryExtraSubtitlesTrack', commandArgs: { id: loadState.id, requestId: loadState.requestId } });
    };
    const toggleNative = () => {
        setNativeASS((old) => !old);
        setEngineRun((old) => old + 1);
        record(`Restart requested with nativeAssSubtitles ${!nativeASS}; fixture reimports good LOCAL A before malformed B can be added.`);
    };

    const payload = () => ({
        fixture: 'local browser acceptance; synthetic subtitle backend + actual local MP4 clock', nativeAssSubtitles: nativeASS,
        observedSelectedExtraSubtitlesTrackId: selected, observedExtraSubtitlesLoadState: loadState,
        observedExtraSubtitlesDelay: delay, observedExtraSubtitlesSize: size, observedExtraSubtitlesOffset: offset,
        mediaClock: clock, rendererStageText: stage.current?.textContent || '',
        tracks: tracks.map(({ id, lang, label, local }) => ({ id, lang, label, local: !!local })), log
    });
    const exportJson = () => {
        const blob = new Blob([JSON.stringify(payload(), null, 2)], { type: 'application/json' });
        const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = 'arabic-subtitle-fixture-result.json'; link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    };
    const runChecks = () => {
        const result = {
            englishUi: document.documentElement.lang === 'en', menuPresent: !!document.querySelector('.menu'), videoPresent: !!media.current,
            observedSelectedExtraSubtitlesTrackId: selected, observedExtraSubtitlesLoadState: loadState,
            observedExtraSubtitlesDelay: delay, observedExtraSubtitlesSize: size, observedExtraSubtitlesOffset: offset,
            actualMediaClock: clock, rendererStageText: stage.current?.textContent || '',
            checks: 'Manual acceptance aid only; root records browser observations.'
        };
        document.querySelector('#result').textContent = JSON.stringify(result, null, 2);
        record('Run checks captured observed DOM/runtime state');
    };

    return <main>
        <h1>Arabic subtitle browser acceptance fixture</h1>
        <p>English interface. Arabic content remains intact. The local MP4 is real and controllable; media time, pause and playback rate update the synthetic backend clock used by the actual withHTMLSubtitles renderer. This is not full application playback.</p>
        <p className="note">Fixture substitutions: synthetic Video backend and in-memory subtitle tracks; ContextMenu omitted; no account/provider/network access. Selected track, load state and adjustment values shown below are observed from wrapper prop events. Actual app hook integration is not represented.</p>
        <video ref={media} className="media" controls preload="metadata" src="/clock.mp4" aria-label="Local synthetic clock clip" />
        <div ref={stage} className="stage" aria-label="Subtitle renderer stage" />
        <div className="toolbar">
            <button onClick={() => media.current?.play()}>Play clip</button>
            <button onClick={() => { media.current?.pause(); media.current.currentTime = 5; }}>Pause at 5 seconds</button>
            <button onClick={() => { media.current?.pause(); media.current.currentTime = 2; }}>Seek back to 2 seconds</button>
            <button onClick={runChecks}>Run checks</button>
            <button onClick={addGoodLocalA}>Add valid local A</button>
            <button onClick={importMalformed}>Import malformed replacement B</button>
            <button onClick={toggleNative}>Restart engine: native ASS {nativeASS ? 'on' : 'off'}</button>
            <button onClick={exportJson}>Export JSON</button>
            <button onClick={() => { requestProp('selectedExtraSubtitlesTrackId', null); record('Requested Off from wrapper'); }}>Off</button>
            <button onClick={() => { requestProp('selectedExtraSubtitlesTrackId', 'ar-good'); record('Requested static Arabic track A from wrapper'); }}>Reselect Arabic A</button>
            {loadState?.status === 'failed' && <button onClick={retry}>Retry failed track</button>}
        </div>
        <p role="status">Observed selected: {selected || 'Off'} · load: {loadState?.status || 'idle'} · delay {delay ?? '—'} ms · size {size ?? '—'}% · offset {offset ?? '—'}% · media {Math.floor(clock.time / 1000)}s {clock.paused ? 'paused' : 'playing'}</p>
        <SubtitlesMenu className="menu" interfaceLanguage="en" subtitlesLanguage="ara" subtitlesTracks={[]} extraSubtitlesTracks={tracks}
            selectedSubtitlesTrackId={null} selectedExtraSubtitlesTrackId={selected} extraSubtitlesLoadState={loadState} onRetryExtraSubtitles={retry}
            subtitlesSize={size} extraSubtitlesSize={size} subtitlesOffset={offset} extraSubtitlesOffset={offset} extraSubtitlesDelay={delay}
            onSubtitlesTrackSelected={() => requestProp('selectedSubtitlesTrackId', null)}
            onExtraSubtitlesTrackSelected={(track) => requestProp('selectedExtraSubtitlesTrackId', track?.id || null)}
            onSubtitlesSizeChanged={(value) => requestProp('subtitlesSize', value)}
            onExtraSubtitlesSizeChanged={(value) => requestProp('extraSubtitlesSize', value)}
            onSubtitlesDelayChanged={(value) => requestProp('subtitlesDelay', value)}
            onExtraSubtitlesDelayChanged={(value) => requestProp('extraSubtitlesDelay', value)}
            onSubtitlesOffsetChanged={(value) => requestProp('subtitlesOffset', value)}
            onExtraSubtitlesOffsetChanged={(value) => requestProp('extraSubtitlesOffset', value)} />
        <h2>Run result</h2><pre id="result" className="readout">Use Run checks to capture current observed state.</pre>
        <h2>Recent events</h2><pre className="readout">{log.join('\n') || 'No events yet'}</pre>
    </main>;
}
createRoot(document.getElementById('root')).render(<App />);
