// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const { useCore } = require('stremio/core');
const useModelState = require('stremio/common/useModelState');

const map = (ctx) => ({
    ...ctx.events,
});

const useEvents = () => {
    const core = useCore();

    const pullEvents = React.useCallback(() => {
        core.transport.dispatch({
            action: 'Ctx',
            args: {
                action: 'GetEvents',
            },
        });
    }, [core.transport]);

    const dismissEvent = React.useCallback((id) => {
        core.transport.dispatch({
            action: 'Ctx',
            args: {
                action: 'DismissEvent',
                args: id,
            },
        });
    }, [core.transport]);

    const events = useModelState({ model: 'ctx', map });
    return { events, pullEvents, dismissEvent };
};

module.exports = useEvents;
