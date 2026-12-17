// Copyright (C) 2017-2023 Smart code 203358507

const EventEmitter = require('eventemitter3');
const hat = require('hat');

const MESSAGE_NAMESPACE = 'urn:x-cast:com.stremio';
const CHUNK_SIZE = 20000;

let castAPIAvailable = null;
const castAPIEvents = new EventEmitter();
window['__onGCastApiAvailable'] = function(available) {
    delete window['__onGCastApiAvailable'];
    castAPIAvailable = !!available;
    castAPIEvents.emit('availabilityChanged');
};

const initialize = () => {
    return new Promise((resolve, reject) => {
        function onCastAPIAvailabilityChanged() {
            castAPIEvents.off('availabilityChanged', onCastAPIAvailabilityChanged);
            if (castAPIAvailable) {
                resolve();
            } else {
                reject(new Error('window.cast api not available', { cause: 'castAPIAvailable is null.' }));
            }
        }
        if (castAPIAvailable !== null) {
            onCastAPIAvailabilityChanged();
        } else {
            castAPIEvents.on('availabilityChanged', onCastAPIAvailabilityChanged);
        }
    });
};

function ChromecastTransport() {
    const events = new EventEmitter();
    let activeSession = null;

    initialize()
        .then(() => {
            cast.framework.CastContext.getInstance().addEventListener(
                cast.framework.CastContextEventType.CAST_STATE_CHANGED,
                onCastStateChanged
            );
            cast.framework.CastContext.getInstance().addEventListener(
                cast.framework.CastContextEventType.SESSION_STATE_CHANGED,
                onSesstionStateChanged
            );
        })
        .then(() => {
            try {
                events.emit('init');
            } catch (error) {
                console.error('ChromecastTransport', error);
            }
        })
        .catch((error) => {
            events.emit('init-error', error);
        });

    function onMessage(owner, _, message) {
        if (activeSession !== owner) {
            return;
        }

        const messages = owner.messages;
        try {
            const { id, chunk, index, length } = JSON.parse(message);
            messages[id] = messages[id] || [];
            messages[id][index] = chunk;
            if (Object.keys(messages[id]).length === length) {
                const parsedMessage = JSON.parse(messages[id].join(''));
                delete messages[id];
                events.emit('message', parsedMessage);
            }
        } catch (error) {
            events.emit('message-error', error);
        }
    }
    function detachSession() {
        if (activeSession === null) {
            return;
        }

        const owner = activeSession;
        // Invalidate first: even a callback queued before removal must stay stale.
        activeSession = null;
        owner.messages = {};
        const errors = [];
        const remove = (callback) => {
            try {
                callback();
            } catch (error) {
                errors.push(error);
            }
        };
        remove(() => owner.session.removeMessageListener(MESSAGE_NAMESPACE, owner.onMessage));
        owner.listeners.forEach(([name, listener]) => remove(() => owner.session.removeEventListener(name, listener)));
        if (errors.length) {
            throw errors[0];
        }
    }
    function attachSession(session) {
        if (activeSession !== null && activeSession.session === session) {
            return;
        }

        const errors = [];
        try {
            detachSession();
        } catch (error) {
            // Removal failure must not retain ownership or prevent replacement.
            errors.push(error);
        }
        // A new subscription owns its buffers and callbacks, including when the
        // SDK reuses a session object after an end/start cycle. This is session
        // isolation only, not correlation between loads in the same session.
        const owner = { session, messages: {}, listeners: [] };
        owner.onMessage = (_, message) => onMessage(owner, _, message);
        activeSession = owner;
        try {
            session.addMessageListener(MESSAGE_NAMESPACE, owner.onMessage);
            [
                cast.framework.SessionEventType.APPLICATION_STATUS_CHANGED,
                cast.framework.SessionEventType.APPLICATION_METADATA_CHANGED,
                cast.framework.SessionEventType.ACTIVE_INPUT_STATE_CHANGED,
                cast.framework.SessionEventType.VOLUME_CHANGED,
                cast.framework.SessionEventType.MEDIA_SESSION
            ].forEach((name) => {
                const listener = (event) => {
                    if (activeSession === owner) {
                        events.emit(name, event);
                    }
                };
                // Record before the call: an SDK error may follow its side effect.
                owner.listeners.push([name, listener]);
                session.addEventListener(name, listener);
            });
        } catch (error) {
            errors.push(error);
            try {
                detachSession();
            } catch (cleanupError) {
                errors.push(cleanupError);
            }
        }
        // The failed registration has been invalidated, so STARTED can retry.
        // Preserve the first SDK failure, even if best-effort cleanup also failed.
        if (errors.length) {
            throw errors[0];
        }
    }
    function onCastStateChanged(event) {
        events.emit(cast.framework.CastContextEventType.CAST_STATE_CHANGED, event);
    }
    function onSesstionStateChanged(event) {
        try {
            switch (event.sessionState) {
                case cast.framework.SessionState.SESSION_STARTED:
                case cast.framework.SessionState.SESSION_RESUMED: {
                    attachSession(event.session);
                    break;
                }
                case cast.framework.SessionState.SESSION_ENDED: {
                    if (activeSession !== null && activeSession.session === event.session) {
                        detachSession();
                    }
                    break;
                }
            }
        } finally {
            // SDK listener failures must not hide the lifecycle notification.
            events.emit(cast.framework.CastContextEventType.SESSION_STATE_CHANGED, event);
        }
    }

    this.on = function(name, listener) {
        events.on(name, listener);
    };
    this.off = function(name, listener) {
        events.off(name, listener);
    };
    this.removeAllListeners = function() {
        events.removeAllListeners();
    };
    this.getCastState = function() {
        return cast.framework.CastContext.getInstance().getCastState();
    };
    this.getSessionState = function() {
        return cast.framework.CastContext.getInstance().getSessionState();
    };
    this.getCastDevice = function() {
        const session = cast.framework.CastContext.getInstance().getCurrentSession();
        if (session !== null) {
            return session.getCastDevice();
        }

        return null;
    };
    this.setOptions = function(options) {
        cast.framework.CastContext.getInstance().setOptions(options);
    };
    this.requestSession = function() {
        return cast.framework.CastContext.getInstance().requestSession();
    };
    this.endCurrentSession = function(stopCasting) {
        cast.framework.CastContext.getInstance().endCurrentSession(stopCasting);
    };
    this.sendMessage = function(message) {
        const castSession = cast.framework.CastContext.getInstance().getCurrentSession();
        if (castSession !== null) {
            const serializedMessage = JSON.stringify(message);
            const chunksCount = Math.ceil(serializedMessage.length / CHUNK_SIZE);
            const chunks = [];
            for (let i = 0; i < chunksCount; i++) {
                const start = i * CHUNK_SIZE;
                const chunk = serializedMessage.slice(start, start + CHUNK_SIZE);
                chunks.push(chunk);
            }
            const id = hat();
            return Promise.all(chunks.map((chunk, index) => {
                return castSession.sendMessage(MESSAGE_NAMESPACE, {
                    id,
                    chunk,
                    index,
                    length: chunks.length
                });
            }));
        } else {
            return Promise.reject(new Error('Session not started', { cause: 'castSession is null.' }));
        }
    };
}

module.exports = ChromecastTransport;
