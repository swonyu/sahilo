// Streamio hero motion additions, 2026. GPL-2.0; see frontend/LICENSE.md.
const canRotate = ({ enabled, hoverPaused, pageVisible, inViewport, itemCount }) =>
    enabled && !hoverPaused && pageVisible && inViewport && itemCount > 1;

const canAnimate = ({ enabled, reducedMotion, hoverPaused, pageVisible, inViewport }) =>
    enabled && !reducedMotion && !hoverPaused && pageVisible && inViewport;

module.exports = { canRotate, canAnimate };
