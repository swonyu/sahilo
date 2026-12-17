// Streamio accessibility additions, 2026. GPL-2.0; see frontend/LICENSE.md.

const React = require('react');
const PropTypes = require('prop-types');

const isolateActivation = (event) => {
    if (event.key === ' ' || event.key === 'Spacebar' || event.key === 'Enter') {
        // The native button handles activation. The player also listens for Space on window.
        event.stopPropagation();
    }
};

const ControlButton = React.forwardRef(({ label, children, ...props }, ref) => (
    <button ref={ref} type={'button'} aria-label={label} title={label}
        onKeyDown={isolateActivation} onKeyUp={isolateActivation} {...props}>
        {children}
    </button>
));

ControlButton.propTypes = {
    label: PropTypes.string.isRequired,
    children: PropTypes.node.isRequired,
};

module.exports = ControlButton;
