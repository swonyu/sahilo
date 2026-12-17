# Sahilo

Sahilo is a media library and reading app with a React frontend and a Node.js gateway. Search more than 19,000 catalog records, browse Arabic titles, open a local PDF and pick up where you left off. The interface is in English and supports right-to-left reading.

![Sahilo showing the Arabic Collections Online shelf with illustrated placeholders](docs/arabic-shelf.png)

The shelf shows catalog descriptions. Books, scans, recordings, account data and provider subscriptions are separate. You can explore the catalog and read your own documents without connecting a media provider.

## Search the catalog offline

From the repository root, run this check with Node.js 22.15 or later. It needs no package install, renderer build or media files.

```sh
node gateway/books-lookup.test.mjs
```

The [test](gateway/books-lookup.test.mjs) searches for **Before Computers** using the [gateway's catalog search](gateway/integrations/books-catalogue.mjs#L72-L107). It finds two records for the same title, one from Open Book Publishers and one from the Directory of Open Access Books.

The [discovery tests](gateway/integrations/books-discovery.test.mjs) cover a separate title, **What Works in Conservation**. If the local PDF is missing, search still returns the title. Read and download links appear once the file passes verification.

```sh
node gateway/integrations/books-discovery.test.mjs
```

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
2. Open **Books** and search for **Before Computers**. Expand **Details & download** on each result to compare the two sources. For Arabic scans, browse **Arabic books** and open **Details & source**. Some editions need a separately installed file.
3. Open a PDF you have permission to use. Return to the shelf with **Back to books**.
4. Sign out and stop the server with Control+C.

The gateway and its internal web server use loopback ports 8080 and 8081. Always enter through the gateway. Remote providers, email, account administration and streaming services are off or unconfigured by default. Keep `.local` private. This setup is for a single computer.

## Test and extend

- [Gateway setup and tests](gateway/README.md) cover sign-in, port selection, local storage, optional integrations and the account tools.
- [Frontend build and tests](frontend/README.md) cover playback, subtitles, reading, static delivery and the browser client.
- [Catalog sources and optional files](gateway/integrations/data/README.md) explain the rights and checksums for each collection.

The frontend adapts Stremio Web under the [GNU GPL version 2](frontend/LICENSE.md). The [client credits](frontend/README.md#source-and-credits) identify the upstream source, modified components and asset notices. Third-party software and catalog entries retain their own terms.
