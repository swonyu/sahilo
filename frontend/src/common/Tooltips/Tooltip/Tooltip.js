// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const PropTypes = require('prop-types');
const useTooltip = require('../useTooltip');
const styles = require('./styles');

const createId = () => (Math.random() + 1).toString(36).substring(7);

const Tooltip = ({ label, position, margin = 15 }) => {
    const tooltip = useTooltip();

    const id = React.useRef(createId());
    const element = React.useRef(null);
    React.useLayoutEffect(() => {
        const parent = element.current?.parentElement;
        if (!parent) return;
        const tooltipId = id.current;
        let hovered = false;
        let focused = false;
        const sync = () => tooltip.update(tooltipId, { active: hovered || focused });
        const onMouseEnter = () => { hovered = true; sync(); };
        const onMouseLeave = () => { hovered = false; sync(); };
        const onFocusIn = () => { focused = true; sync(); };
        const onFocusOut = () => { focused = false; sync(); };

        tooltip.add({ id: tooltipId, parent });
        parent.addEventListener('mouseenter', onMouseEnter);
        parent.addEventListener('mouseleave', onMouseLeave);
        parent.addEventListener('focusin', onFocusIn);
        parent.addEventListener('focusout', onFocusOut);

        return () => {
            parent.removeEventListener('mouseenter', onMouseEnter);
            parent.removeEventListener('mouseleave', onMouseLeave);
            parent.removeEventListener('focusin', onFocusIn);
            parent.removeEventListener('focusout', onFocusOut);
            tooltip.remove(tooltipId);
        };
    }, [tooltip]);

    React.useLayoutEffect(() => {
        tooltip.update(id.current, { label, position, margin });
    }, [tooltip, label, position, margin]);

    return (
        <div ref={element} className={styles['tooltip-placeholder']} />
    );
};

Tooltip.propTypes = {
    label: PropTypes.string.isRequired,
    position: PropTypes.string.isRequired,
    margin: PropTypes.number,
};

module.exports = Tooltip;
