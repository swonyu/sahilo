# Sahilo

Sahilo is a self-hosted web app for **movies and TV series**. Browse film collections, pick an episode and adjust Arabic subtitles. A React client handles discovery and playback. A Node.js gateway manages sign-in, libraries and the titles that qualify for the community shelf.

[Movie collections](frontend/src/routes/StreamingServices/movieCollections.js) · [Episode selection](frontend/src/routes/Details/useEpisodeNavigation.ts) · [Subtitle renderer](frontend/scripts/libass/README.md)

![Sahilo Home shows a featured movie above six TV series with illustrative artwork](docs/movie-discovery.jpg)

[TV series on mobile](docs/series-on-mobile.jpg) · [Home carousel](frontend/src/routes/Board/BoardHero.js) · [Discovery shelves](frontend/src/routes/Board/DiscoveryShelves.js)

These screenshots show the Home components running locally with fictional titles and ratings, including the scores beside the IMDb label. The artwork comes from the [bundled illustrations](frontend/assets/books/illustrations/CREDITS.md).

## Check movie and TV picks

**Should one person watching three episodes make a series trend?** Sahilo counts each qualifying viewer once per title. A movie or series needs three distinct participating accounts with qualifying activity in the past 30 days.

From the repository root, run this with Node.js 22.15 or newer. No installation, accounts, media files or network access are needed.

```sh
node tools/movie-series.test.mjs
```

The [test](tools/movie-series.test.mjs) uses fictional viewing histories and in-memory metadata responses. It runs the [gateway ranking](gateway/community-popularity.mjs#L39-L65) and the [Home client](frontend/src/routes/Board/communityClient.js#L20-L33) together.

- A movie and a series qualify. Three episodes from one viewer still count once. A second film watched by only two people stays off the shelf.
- The TV details arrive first. The [client restores the original ranking](frontend/src/routes/Board/discoveryClient.js) and builds the correct movie and series links.
- If the third viewer opts out, neither title qualifies. The client requests no title details.

For the 30-day boundary, removal rules and malformed records, run `node gateway/community-popularity.test.mjs`. The [gateway route](gateway/account-library.mjs#L86-L101) returns only the qualifying title IDs and types with the window and threshold. The [React shelf](frontend/src/routes/Board/CommunityShelf.js) renders their metadata.

## Build both parts

Use Node.js 22.15 or later, npm, pnpm 11.8.0, Python 3.10 or later, Git and Docker with Linux amd64 support. Reserve at least 4 GB of memory for Docker. The first build downloads public dependencies and compiles the patched subtitle renderer. On an ARM computer this step can take a while.

Start in the root of a fresh checkout. Keep `frontend`, `gateway` and `tools` together. Run the following commands in the same shell.

```sh
(cd gateway && npm ci)
cd frontend
WORK=$(mktemp -d)
python3 scripts/libass/rebuild.py --work-dir "$WORK/renderer" --build-seconds 3600
python3 scripts/libass/prepare.py "$WORK/renderer/artifacts" --write-local-pins
node scripts/prepare-libass-runtime.cjs --from-directory "$WORK/renderer/artifacts"
pnpm install --frozen-lockfile --ignore-scripts
pnpm run prepare:pdfjs
STREMIO_BUILD_WORKERS=1 SERVICE_WORKER_DISABLED=true pnpm run build
cd ../gateway
npm run init
npm start
```

The [renderer guide](frontend/scripts/libass/README.md) explains the source checks, build receipt and two machine-dependent checksum edits. Keep the generated artifacts and checksum changes local. The frontend build also verifies PDF.js and bundles the renderer’s corresponding source and notices.

## Try it

1. Open [Sahilo on this computer](http://127.0.0.1:8080). Use the **viewer** account and the random password in `gateway/.local/credentials/viewer.json`. Change it under **Account** and remove the initial password file when you no longer need it.
2. In **Services**, choose **Collections**. Select a collection to inspect its films in release order. The list uses bundled title data.
3. For an episode, choose a series and a season from a configured source. The public repository includes no streaming subscription or media library. Only use sources you have permission to access.
4. Sign out and stop the server with Control+C.

The community shelf needs at least three participating viewers and access to title metadata. A new installation with one viewer and remote sources disabled starts without those picks.

The gateway and its internal web server use loopback ports 8080 and 8081. Always enter through the gateway. Remote providers, email, account administration and streaming services are off or unconfigured by default. Keep `.local` private. This setup is for a single computer.

## Test and extend

- [Gateway setup and tests](gateway/README.md) cover sign-in, port selection, local storage, optional integrations and the account tools.
- [Frontend build and tests](frontend/README.md) cover playback, subtitles, episode selection and static delivery.
- [Data sources and credits](gateway/integrations/data/README.md) document the optional catalog files.

The frontend adapts Stremio Web under the [GNU GPL version 2](frontend/LICENSE.md). The [client credits](frontend/README.md#source-and-credits) identify the upstream source, modified components and asset notices. Third-party software and catalog entries retain their own terms.
