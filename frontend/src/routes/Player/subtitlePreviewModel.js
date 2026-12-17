// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
// In-memory bridge from the existing safe cue renderer; no subtitle text is persisted.
const listeners = new Set();
const publish = (value) => { for (const listener of listeners) listener(value); };
const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
const alignDelay = (spokenAt, cueStart) => Number.isFinite(spokenAt) && Number.isFinite(cueStart) ? Math.max(-600000, Math.min(600000, Math.round((spokenAt - cueStart) / 100) * 100)) : null;
module.exports = { publish, subscribe, alignDelay };
