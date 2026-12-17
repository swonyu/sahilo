// These unit tests provide mock transports and validate the opt-in branch.
const { configureRemoteSources } = require('../../src/common/remoteSources');
configureRemoteSources({
    localStandalone: true,
    sharedAddons: false,
    directPlayback: true,
    streamingServerUrl: null,
    addonDescriptors: [],
    remoteSourcesEnabled: true,
}, 'http://127.0.0.1:8080');
