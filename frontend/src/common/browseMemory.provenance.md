# Browsing memory: source and limits

## Open-source reuse

The key check, explicit content-readiness gate and deferred scroll restoration are
adapted from Stremio Web's existing `useScrollMemory.ts`, at integrated upstream
commit **991c0dedad545f212844522f170027455cd31954** (Stremio Web 5.1.0):

- [Exact upstream implementation](https://github.com/Stremio/stremio-web/blob/991c0dedad545f212844522f170027455cd31954/src/routes/Details/Videos/useScrollMemory.ts)
- [License at that commit](https://github.com/Stremio/stremio-web/blob/991c0dedad545f212844522f170027455cd31954/LICENSE.md)
- Upstream file blob: `028f67bff0ea967f1acff719f4833f50541ed301`.
- Original notice: `Copyright (C) 2017-2026 Smart code 203358507`; GPL version 2.
  This notice remains in the original episode hook and is recorded here with its
  exact source. The new modules use the repository's Streamio-additions notice,
  because the expanded store and lifecycle logic are new project work. The
  existing `frontend/LICENSE.md` is unchanged.

That episode-list hook was already present in this repository. This change
extends its approach to browsing entries; it does not replace the episode hook
or claim that already integrated code is a new feature. New behavior adds account
and history-entry scoping, bounded process memory, layout retry, user-input
cancellation, focus restoration and explicitly marked horizontal scrollers.
There are no new dependencies, lockfile changes or imported assets.

## Integration contract

`useBrowseMemory` is a direct CommonJS function export. Pass:

```js
useBrowseMemory({
    containerRef,
    routeKey: JSON.stringify([location.key, location.pathname, location.search]),
    accountScope, // stable account ID or explicit guest scope; null disables it
    active,      // false for cached views under another route
    ready,       // current URL's data is ready, not a stale prior model
    contentVersion,
    onRestoreSelection, // optional: matching card's logical selection/preview
    onRestoreFocus,     // optional: only after focus actually reaches that card
});
```

The returned `capture` and `cancelRestore` callbacks are stable. Native scroll,
focus and input listeners provide the normal capture/cancellation path. Cards
use `data-browse-key`; horizontal rows opt in with `data-browse-scroll-key`.
Use stable IDs unique within the container, never list indexes or credentials.

A new account/history-entry/path/query combination starts at zero once ready.
Returning to the same entry can restore scroll and a visible focus target.
Logical selection can be restored without taking focus from a navigation button
or search field; both callbacks receive the saved key and only run once per
completed restore when that keyed card exists.
Different queries and accounts do not share snapshots. The memory holds at most
40 entries for up to 30 minutes, with at most 24 horizontal rows per entry;
lookup prunes expired entries. Nothing is written to localStorage, sessionStorage,
the server, a library, or the user's watch/reading progress. A page reload clears
this memory. `contentVersion` wakes a pending attempt; it is not an identity key.

Pending restoration waits at most two seconds for a usable layout. It then
clamps once if necessary, preserving the deeper snapshot unless the user moves
or focuses the view. Matching delayed native scroll events cannot replace that
snapshot. Wheel, touch, pointer and keyboard input cancel pending restoration.
Loading, hidden views and unmount do not sample a collapsed DOM. Cleanup supports
React StrictMode and invalidates late observer/timer callbacks.

This helper never requests more catalogue pages. Restoring loaded depth, if
needed, remains a route-level concern. It does not guarantee that an offscreen
card remains at the same pixel after a different responsive column layout; it
does not force focus onto an offscreen or removed card or steal outside focus.

## Focused validation

Run from `frontend` with the project's Node version:

```sh
node --test tests/browseMemory.test.cjs tests/useBrowseMemory.test.cjs
```

The tests execute the actual modules and hook effects with controlled DOM
geometry, input events, timers, observer callbacks and StrictMode cleanup/replay.
They cover bounded expiry, account/query/history isolation, late layout,
horizontal restoration, clamping followed by a delayed native scroll, user-input
cancellation, loading/hidden/unmount preservation, ref replacement and focus
ownership. Pointer/touch selection is captured synchronously even when a link
does not focus before navigating. Their DOM model is not a browser or physical-device acceptance result;
integrated route/back/resize behavior requires the lead's browser verification.
