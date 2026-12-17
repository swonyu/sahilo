const EventEmitter = require('eventemitter3');
const chromecast = new EventEmitter();
chromecast.active = true;
chromecast.transport = Object.assign(new EventEmitter(), {
    getCastState: () => 'NOT_CONNECTED',
    getCastDevice: () => null,
    requestSession: () => Promise.reject({ code: 'channel_error', message: 'must not render raw provider data' }),
});
const core = new EventEmitter();
core.transport = { dispatch: () => undefined };
module.exports = { useServices: () => ({ chromecast }), useCore: () => core, useToast: () => ({ show: () => undefined }) };
