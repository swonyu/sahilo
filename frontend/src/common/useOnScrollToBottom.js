// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');

const useOnScrollToBottom = (cb, threshold = 0, resetKey) => {
    const triggeredRef = React.useRef(null);
    const resetKeyRef = React.useRef(resetKey);
    // A new catalogue or page can reuse the same element and grid height.
    if (!Object.is(resetKeyRef.current, resetKey)) {
        triggeredRef.current = null;
        resetKeyRef.current = resetKey;
    }
    const onScroll = React.useCallback((event) => {
        const container = event.currentTarget || event.target;
        if (!container || container.clientHeight <= 0 ||
            container.scrollTop + container.clientHeight < container.scrollHeight - threshold) {
            triggeredRef.current = null;
            return;
        }

        const previous = triggeredRef.current;
        // A short appended page can leave the viewport inside the prefetch zone.
        // Allow the next page once content grows, without repeating for each scroll event.
        if (typeof cb === 'function' && (previous === null ||
            previous.container !== container || previous.scrollHeight !== container.scrollHeight)) {
            triggeredRef.current = { container, scrollHeight: container.scrollHeight };
            cb(event);
        }
    }, [cb, threshold]);
    return onScroll;
};

module.exports = useOnScrollToBottom;
