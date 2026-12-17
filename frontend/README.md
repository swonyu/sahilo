# Sahilo web client

The React client lets viewers browse movie collections, select TV episodes and adjust playback and subtitles. The interface is in English and supports Arabic subtitle shaping. The local gateway serves the compiled app and handles sign-in. The [movie and TV check](../README.md#check-movie-and-tv-picks) runs without a frontend build.

## Build

Use Node 22 or newer, pnpm 11.8.0, Python 3.10 or newer and Git. The subtitle renderer also requires a Docker environment that can build Linux amd64 images. The full test suite uses FFmpeg with the lavfi, libx264 and AAC codecs for two generated transport streams.

1. Follow the [repository setup](../README.md) for the gateway dependencies. Keep the `frontend`, `gateway` and `tools` directories together.
2. Follow the [renderer build guide](scripts/libass/README.md) in a clean checkout. This step verifies the native fix and its corresponding source, then refreshes the two local checksums that depend on the build environment.
3. From this directory, install the frozen dependencies, prepare PDF.js and build with one worker.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run prepare:pdfjs
STREMIO_BUILD_WORKERS=1 SERVICE_WORKER_DISABLED=true pnpm run build
```

The PDF.js preparation step downloads the official `pdfjs-dist` 6.5.438 archive from the npm registry. It verifies its SHA-512 digest, checks the original files, applies the recorded reader patch and verifies all 203 payload files. The build fails if the prepared PDF.js reader or the subtitle package differs from its pins.

The renderer verifier accepts two complete runtime builds. Some compiler outputs differ between the reference environment and Linux amd64 containers on Apple silicon. The verifier hashes the package members itself and checks the entire set against fixed fingerprints. It also checks the source tree, build recipe, native patch and notices. Run `python3 scripts/libass/test_prepare.py` to check the rejection rules. If the build produces a new fingerprint, stop and inspect the toolchain and source before using it.

The output is `frontend/build`. Start the gateway using the [root instructions](../README.md). Open the gateway URL to sign in. The static preview server alone cannot authenticate a viewer. Remote providers are disabled by default. The [Cinema preset](../README.md#cinema-settings) enables movie and TV metadata, covers, source lists and subtitles. The [startup check](src/core/cinemaProfile.js) inspects existing profile and streaming settings before starting the core. [Source selection](src/common/remoteSources.js) keeps remote reading services and optional Cast and Apple sign-in scripts out of Cinema. General remote mode allows those additional requests.

## Test

```sh
pnpm run typecheck
pnpm run lint
pnpm test --runInBand
pnpm run test:unit:node
python3 tests/pdfjsMaterializer.test.py
node --test static-delivery.test.cjs
```

The tests exercise the gateway catalog, account state, playback policies, Arabic reading, subtitle rendering inputs, local source checks, and static delivery. Reader tests use generated passages and mocked edition availability. A passing fixture test does not establish that an external source is online or a complete book is installed.

## Source and credits

This client adapts [Stremio Web 5.1.0](https://github.com/Stremio/stremio-web/tree/991c0dedad545f212844522f170027455cd31954) by Smart Code OOD. [SOURCE_COMMIT](SOURCE_COMMIT) identifies the upstream base. The [GNU GPL version 2](LICENSE.md) and upstream copyright notices are retained. The public edition adds the local gateway startup path, explicit remote-source controls, text-only service headings, generated test media and a source build for the patched subtitle renderer.

The video and subtitle checks preserve the upstream license files, local patch notices, exact dependency references and renderer source archive in the web build. Other material carries its own terms. See [font notices](assets/fonts/ATTRIBUTION.md), [book cover credits](assets/books/covers/CREDITS.md), [original catalogue illustrations](assets/books/illustrations/CREDITS.md), and [the subtitle preview credit](assets/images/subtitles_preview.txt). Product names identify compatible services. No affiliation or endorsement is implied.

