# Sahilo gateway

The Node.js gateway serves Sahilo’s movie and TV client. It handles sign-in, viewer libraries, community picks and optional integrations. [Run the movie and TV check](../README.md#check-movie-and-tv-picks) with synthetic viewing histories. The public repository contains no account database or media subscription.

## Run locally

Use Node.js 22.15 or newer and npm for the gateway. Follow the [project build instructions](../README.md) to build the sibling frontend with pnpm first. Once **frontend/build/index.html** exists, run these commands from the repository root.

~~~sh
cd gateway
npm ci
npm run init
npm start
~~~

Open [Sahilo on this computer](http://127.0.0.1:8080). Sign in as **viewer** with the random password in **gateway/.local/credentials/viewer.json**. Keep it private. Running the initializer again preserves an existing account. Rotate the password from your account page and remove the saved initial password when you no longer need it.

The app uses loopback HTTP. The gateway listens on 127.0.0.1 port 8080 and serves the compiled frontend through a second loopback listener on port 8081. Use the gateway URL to sign in. If a port is occupied, set **SAHILO_PORT** and **SAHILO_WEB_PORT** to distinct unused ports from 1024 through 65535. This local setup is unsuitable for public hosting.

## Cinema preset

After building and initializing, stop the standard server and run `npm run cinema` in this directory. Use [port 8082](http://127.0.0.1:8082) for the gateway. The internal server uses 8083. The default Cinema URL has its own browser storage origin. The two modes share the local viewer database, and cookies on the same host can be shared across ports. Run one mode at a time.

Cinema serves the [fixed movie and TV preset](../README.md#cinema-settings) to signed-in viewers. It bypasses saved add-on files. It permits the client to contact third parties and leaves general gateway provider access disabled unless you set `SAHILO_ALLOW_REMOTE=1` separately. The [core worker policy](local.mjs) allows the preset origins and Cinemeta’s catalog host. The page can fetch HTTPS playback resources from other hosts. Review [these tests](local.test.mjs) for configuration and isolation checks.

## Local data and features

The gateway stores viewer accounts and libraries under **.local/**. Keep that directory out of version control and shared archives. People with access to the local OS account can read it. The [browser also stores library records and playback preferences](../docs/development.md#trace-a-missing-title).

- The default profile needs no add-ons. Original geometric samples exercise the avatar picker and reader. The catalog contains bibliographic records. [Optional reading files and credits](integrations/data/README.md) explain how to add matching editions.
- Remote providers are disabled by default. **SAHILO_ALLOW_REMOTE=1** opts in to external provider requests and relaxes the browser’s local-only policy. Integrations still require their own configuration and rights to the material. Queries and requests can reach third parties when enabled.
- **SAHILO_LOCAL_OWNER=1** gives the local viewer access to the account tools and playback monitor at **/atlas/** for that run. It is off by default. Mail, assistant sessions, private libraries and a streaming backend are unconfigured.
- A missing provider, source file or streaming server can make individual features unavailable. The local launcher does not download books or media.

## Verify the gateway

Run **npm test** in this directory with the sibling frontend source present. Tests use loopback servers, generated data and mocked transports. The mail adapter tests use the OpenSSL command-line tool to create a temporary certificate. The filesystem tests exercise POSIX permissions and symbolic links. Run them on macOS or Linux.

The assistant widget is optional. Its [version, checksums and MIT notice](assistant-assets/PROVENANCE.md) are included separately. The geometric account images keep older API identifiers for compatibility and contain no character art, photos or logos.

## Check the optional reading catalog

[Preview of the optional shelf](../docs/arabic-shelf.png)

From the repository root, run this check with Node.js 22.15 or later. It needs no package install, renderer build or media files.

```sh
node gateway/books-lookup.test.mjs
```

The [test](books-lookup.test.mjs) searches for **Before Computers** using the [gateway's catalog search](integrations/books-catalogue.mjs#L75-L110). It finds two records for the same title, one from Open Book Publishers and one from the Directory of Open Access Books.

The [discovery tests](integrations/books-discovery.test.mjs) cover a separate title, **What Works in Conservation**. If the local PDF is missing, search still returns the title. Read and download links appear once the file passes verification.

```sh
node gateway/integrations/books-discovery.test.mjs
```
