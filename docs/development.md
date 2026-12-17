# From a community pick to playback

If a series appears on Home but its episodes won’t play, start with the source list. Home needs a title ID and matching metadata. The player needs a source for one specific episode. You can check both decisions offline.

## See what Home receives

From the repository root, use Node.js 22.15 or newer. These tests use fictional libraries and in-memory responses. They need no install, sign-in, media files or network access.

```sh
node tools/movie-series.test.mjs
node gateway/community-popularity.test.mjs
node tools/cinema.test.mjs
```

In the [first test file](../tools/movie-series.test.mjs), three viewers each watch a film and three episodes of a series. Only two watch a second film. With all three viewers participating, the test passes this result to the Home client.

```json
{
  "items": [
    { "id": "tt101", "type": "movie" },
    { "id": "tt202", "type": "series" }
  ],
  "windowDays": 30,
  "minimumAccounts": 3
}
```

The test simulates the TV details arriving first. Look for a pass on `Home preserves the ranking when TV details arrive before the film`. The movie still comes first. When one viewer opts out, both titles fall below the threshold and Home makes zero metadata requests.

## Trace a missing title

1. **Check the library.** [The browser](../frontend/src/core/accountStorage.js) merges `library_recent` and `library` with `GET /account/library`. It skips the local copy if the previous account belongs to someone else. Writes go to `POST /account/library` in batches of up to 30. [The gateway](../gateway/account-library.mjs) checks `X-Streamio-Account` against the signed-in account, filters the fields and saves progress in `gateway/.local/libraries.json`. A mismatch returns 409. Reload under the intended account before making more changes.
2. **Check participation.** Sharing starts off. **Manage sharing** opens [Contribute to community picks](../frontend/src/routes/Settings/Account/CommunitySharing.tsx). It sends a boolean `enabled` to [`POST /account/community-sharing`](../gateway/account-profile.mjs#L45-L56). Turning it off excludes the account from the [next calculation](../gateway/server.mjs#L623-L629) and keeps its library.
3. **Check both times.** [The ranking function](../gateway/community-popularity.mjs) uses the latest valid `_mtime` per viewer and title. Episodes such as `tt202:1:1` and `tt202:2:8` count toward the same series. Removal wins a tie. The winning record’s `lastWatched` must fall within the last 30 days, including the boundary. A positive `flaggedWatched` qualifies. Otherwise the viewer needs at least two minutes and, when duration is known, at least 8%. For a 60-minute episode that means 4 minutes 48 seconds. Seeking to the end alone doesn’t count.
4. **Check the response.** [`GET /account/community-popular`](../gateway/account-library.mjs#L86-L101) returns up to 12 qualifying titles ordered by viewer count, then type and ID. It leaves viewer names, watch times and counts out. The [Home client](../frontend/src/routes/Board/communityClient.js) validates the window, threshold and IDs before [looking up details](../frontend/src/routes/Board/discoveryClient.js). If you change the ranking constants, update the client checks and [boundary tests](../gateway/community-popularity.test.mjs) together.

After [the shelf](../frontend/src/routes/Board/CommunityShelf.js) loads successfully, `total: 0` means no titles qualified. With a positive `total`, `items: []` means remote sources are off or every metadata lookup failed. Check `failures` to tell them apart. A wrong ID or type counts as a failure, and matching titles remain visible.

## Check why an episode waits for a choice

Run this in the same directory with zsh or Bash. It passes three labels through the [player’s quality check](../frontend/src/routes/Player/playbackPolicy.js) without loading video.

```sh
node <<'JS'
const policy = require('./frontend/src/routes/Player/playbackPolicy.js')
for (const name of ['1080p', '2160p', '4320p']) {
  const quality = policy.getPlaybackQuality({ name })
  const check = approved => policy.canLoadStream(quality, 'episode-2', approved)
  console.log(name, check(null), check('episode-1'), check('episode-2'))
}
JS
```

The columns show what happens with no approval, approval for a different selection and approval for the current selection.

```text
1080p true true true
2160p false false true
4320p false false false
```

A `true` here only clears the quality check. Follow the episode if playback still waits.

- [Episode navigation](../frontend/src/routes/Details/useEpisodeNavigation.ts) passes the selected episode ID to [the source list](../frontend/src/routes/MetaDetails/StreamsList/StreamsList.js#L181-L191). The browser saves [quality, subtitle and autoplay preferences](../frontend/src/routes/MetaDetails/StreamsList/streamListState.js#L160-L174) under a key for that account. If direct sources exist but the filters hide them, choose **Reset filters**. Torrent-only results need a direct source.
- [Autoplay](../frontend/src/common/episodeAutoplay.js) waits up to eight seconds for providers. It checks direct URLs, provider labels and browser codec support. Declared Arabic subtitles rank above an Arabic language hint. A flag alone cannot satisfy a strict subtitle filter that excludes unknown tracks. If nothing qualifies, selection stays manual.
- [The autoplay hook](../frontend/src/routes/MetaDetails/StreamsList/useEpisodeAutoplay.js) cancels a pending choice on manual interaction, navigation away or account change. [The player](../frontend/src/routes/Player/Player.js#L97-L109) checks the route, episode ID, account key and quality cap before accepting automatic 4K approval. See the [account switch tests](../frontend/tests/streamsList.test.cjs#L295-L349) and [timer tests](../frontend/tests/episodeAutoplayLifecycle.test.cjs) when changing this logic. Those tests need the [frontend dependencies](../frontend/README.md#build).

## Know which requests leave the computer

The [default gateway](../gateway/README.md#run-locally) keeps remote providers off. [Cinema](../README.md#start-cinema) lets the browser request catalogs, artwork, title details, subtitles and playback sources. Cinemeta receives the public ID and type for a community lookup. The request omits site credentials and the referrer. Providers can still see the requesting IP address. Playback may involve additional HTTPS hosts.

Cinema and the default gateway share the viewer database. Their different ports give them separate browser storage, and cookies can still be shared. Run one mode at a time. If [Cinema rejects a saved profile](../frontend/src/core/cinemaProfile.js), try a fresh browser profile to preserve existing data. General [gateway provider access](../gateway/provider-policy.mjs) has its own `SAHILO_ALLOW_REMOTE` switch. Leave it unset for local checks.
