function createTimeoutAbort(controller, onTimeout, timeoutMs = 10000, timers = globalThis) {
    let expired = false;
    const timer = timers.setTimeout(() => {
        expired = true;
        onTimeout();
        controller.abort();
    }, timeoutMs);
    return { dispose: () => timers.clearTimeout(timer), get expired() { return expired; } };
}
module.exports = { createTimeoutAbort };
