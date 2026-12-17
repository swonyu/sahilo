// Streamio local additions, 2026. GPL-2.0; see frontend/LICENSE.md.

const upstreamConfig = require('@stremio/stremio-video/src/HTMLVideo/hlsConfig');
const workerPath = require('streamio-hls-worker');

// Use the pinned library's standalone worker. Serializing its app-bundled
// function can capture minifier variables that do not exist in worker scope.
module.exports = {
    ...upstreamConfig,
    workerPath,
};
