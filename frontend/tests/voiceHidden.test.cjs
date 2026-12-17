const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { transformSync } = require('@babel/core');

// Mocked application-boundary regression, not a browser/microphone runtime test.
const source = fs.readFileSync(path.join(__dirname, '../src/App/App.js'), 'utf8');
const code = transformSync(source, {
    babelrc: false, configFile: false, presets: [require.resolve('@babel/preset-react')]
}).code;
for (const owner of [true, false]) {
    test(`voice release remains unmounted for ${owner ? 'owner' : 'viewer'}`, () => {
        let assistantMounts = 0;
        let micCalls = 0;
        let networkCalls = 0;
        const pass = ({ children }) => React.createElement('section', null, children);
        const empty = () => null;
        const common = {
            useProfile: () => ({ settings: {}, owner }), usePlatform: () => ({ shell: {} }),
            useBinaryState: () => [false, empty, empty, empty], withCoreSuspender: (f) => f, CONSTANTS: {}
        };
        const context = {
            module: { exports: {} },
            navigator: { mediaDevices: { getUserMedia: () => { micCalls++; throw Error('Unexpected microphone'); } } },
            fetch: () => { networkCalls++; throw Error('Unexpected network'); },
            require: (name) => {
                if (name === 'react') return React;
                if (name === 'react-i18next') return { useTranslation: () => ({ i18n: {} }) };
                if (name === 'react-router') return { useLocation: () => ({ pathname: '/' }), createPath: () => '/', useNavigate: () => empty };
                if (name === 'stremio/core') return { useCore: () => ({ transport: {} }) };
                if (name === 'stremio/common') return new Proxy(common, { get: (o, k) => o[k] || pass });
                if (name === 'stremio-router') return { Routes: empty, useGoBack: () => empty };
                if (name === 'stremio/services') return { Chromecast: class {}, ServicesProvider: pass, GamepadProvider: pass };
                if (name === './useInterfaceScale') return { default: () => empty };
                if (name === './WorkspaceAssistant') return () => { assistantMounts++; throw Error('Assistant mounted'); };
                if (name === './styles' || name.includes('neonFeatureFlags')) return {};
                if (name.includes('ModalsContainerContext')) return { ModalsContainerProvider: pass };
                return Object.assign(empty, { default: empty });
            }
        };
        vm.runInNewContext(code, context);
        const html = renderToStaticMarkup(React.createElement(context.module.exports));
        assert.equal(assistantMounts, 0);
        assert.equal(micCalls, 0);
        assert.equal(networkCalls, 0);
        assert.doesNotMatch(html, /Brit|assistant|elevenlabs/i);
    });
}
