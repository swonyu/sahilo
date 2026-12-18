// Streamio UI localization additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const React = require('react');
const { createRoot } = require('react-dom/client');
const { MemoryRouter } = require('react-router-dom');
const i18n = require('i18next');
const { initReactI18next } = require('react-i18next');
const RecoveryNotice = require('../../src/App/RecoveryNotice');
const WorkspaceAccount = require('../../src/App/WorkspaceAccount');
const VotePrompt = require('../../src/App/VotePrompt');
const WorkspaceAssistant = require('../../src/App/WorkspaceAssistant');
const StreamGuide = require('../../src/routes/Player/StreamGuide');
const PlaybackError = require('../../src/routes/Player/Error/Error');
const StreamsList = require('../../src/routes/MetaDetails/StreamsList/StreamsList');
const HorizontalNavBar = require('../../src/components/NavBar/HorizontalNavBar/HorizontalNavBar');
const NavMenu = require('../../src/components/NavBar/HorizontalNavBar/NavMenu/NavMenuContent');
const { default: Warning } = require('../../src/routes/Board/StreamingServerWarning/StreamingServerWarning');
const { default: Episode } = require('../../src/routes/Calendar/Episode/Episode');
const { getPlaybackRecovery } = require('../../src/routes/Player/playbackRecovery');
const { ERRORS, PHASE_TEXT } = require('../../src/App/assistantSession');
const { workspaceUiCopy, localizeUiMessage } = require('../../src/common/workspaceUiCopy');
const params = new URLSearchParams(location.search);
const screen = params.get('screen') || 'guide';
const mode = params.get('mode') || '';
window.__actions = [];
window.__requests = [];
window.__errors = ERRORS;
window.__phases = PHASE_TEXT;
window.__copy = workspaceUiCopy;
window.__localize = localizeUiMessage;
const profile = { accountId: 'fixture-account', username: 'Fixture حساب', owner: params.get('viewer') !== '1', recovery: { verified: false, pendingVerification: mode === 'pending', service: params.get('service') || 'configured', noticeKey: 'a'.repeat(64) }, release: { label: 'Fixture release' } };
const nominees = Array.from({ length: 3 }, (_, index) => ({ id: String(index), title: 'Fixture track ' + index, artist: 'Fixture artist', openUrl: 'https://example.invalid/track', previewUrl: 'https://example.invalid/preview' }));
window.fetch = async (url, options = {}) => {
    window.__requests.push([url, options.method || 'GET']);
    if (url === '/votes/current.json') return { ok: true, json: async () => ({ poll: { id: 'fixture-poll', title: 'Fixture poll', nominees } }) };
    if (url === '/votes/current') {
        const result = window.__voteResult || { status: 200, code: '' };
        if (result.network) throw Error('synthetic');
        return { ok: result.status === 200, status: result.status, json: async () => ({ code: result.code }) };
    }
    if (url === '/account/password.json') {
        if (window.__passwordFailure === 'network') throw Error('synthetic');
        return { ok: !window.__passwordFailure, json: async () => ({ message: window.__passwordFailure || 'Your password has been changed. Other sessions are now signed out.' }) };
    }
    if (url === '/account/profile.json') {
        if (mode === 'offline') throw Error('synthetic');
        return { ok: mode !== 'signedout', json: async () => profile };
    }
    throw Error('Unexpected synthetic request: ' + url);
};
window.__language = language => i18n.changeLanguage(language);
window.__previewFail = mode === 'preview-error';
sessionStorage.setItem('streamio-available-qualities', JSON.stringify({ id: 'fixture-video', preferenceKey: null, qualities: [720, 2160] }));
localStorage.setItem('streamio-direct-playback', '1');
const noop = () => {};
const action = name => (...args) => window.__actions.push([name, ...args.filter(value => ['number', 'string', 'boolean'].includes(typeof value))]);
const blocked = mode === 'blocked';
const guide = { quality: { level: blocked ? 'above4k' : mode === 'standard' ? 'standard' : '4k', hdr: true }, format: { resolution: blocked ? 4320 : mode === 'standard' ? 1080 : 2160, video: 'HEVC', audio: 'AAC' }, pathKind: mode === 'torbox' ? 'torbox' : 'https', warning: mode !== 'standard', videoId: 'fixture-video', audioTrack: 'English · العربية', sound: { canRestoreVolume: true, muted: true, trackCount: 2 }, onContinue: action('continue'), onClose: action('close'), onChoose: action('quality'), onRestoreSound: action('restore'), onChooseAudio: action('audio'), onChooseSource: action('source') };
const provider = content => ({ addon: { transportUrl: 'https://example.invalid/manifest.json', manifest: { name: 'Fixture' } }, content });
const sourceStates = { loading: [provider({ type: 'Loading' })], error: [provider({ type: 'Err', content: 'Unavailable' })], empty: [provider({ type: 'Ready', content: [] })], torrent: [provider({ type: 'Ready', content: [{ name: 'Torrent 1080p', infoHash: 'fixture' }] })] };
const pages = {
    recovery: <RecoveryNotice accountId={'fixture-account'} inPlayer={false} />,
    account: <WorkspaceAccount />,
    vote: <VotePrompt />,
    assistant: <WorkspaceAssistant />,
    guide: <StreamGuide {...guide} />,
    error: <PlaybackError recovery={{ ...getPlaybackRecovery(2160), onChooseSource: action('source'), onLowerQuality: action('lower') }} />,
    sources: <StreamsList streams={sourceStates[mode] || []} type={'movie'} video={{ id: 'fixture-video', season: 2, episode: 7 }} />,
    nav: <HorizontalNavBar backButton={mode === 'back'} />,
    menu: <NavMenu onClick={noop} />,
    warning: <Warning />,
    episode: <Episode name={'Fixture series'} title={'Fixture title'} season={2} episode={7} hideSpoilers={false} deepLinks={{ metaDetailsStreams: '#/detail/fixture' }} />,
};
i18n.use(initReactI18next).init({ lng: params.get('lang') || 'en', fallbackLng: 'en', interpolation: { escapeValue: false }, resources: {
    en: { streamioSources: require('../../src/translations/streamioSources.en.json') },
    ar: { streamioSources: require('../../src/translations/streamioSources.ar.json') },
} }).then(() => {
    if (['account', 'vote', 'assistant'].includes(screen)) {
        const trigger = document.createElement('button'); trigger.id = 'fixture-launcher'; trigger.textContent = 'Synthetic launcher';
        trigger.style.cssText = 'position:fixed;top:0;left:0'; document.body.appendChild(trigger); trigger.focus();
    }
    createRoot(document.getElementById('root')).render(React.createElement(MemoryRouter, null, pages[screen]));
    setTimeout(() => {
        if (screen === 'account') window.dispatchEvent(new Event('streamio:account-open'));
        window.__ready = true;
    }, 40);
});
