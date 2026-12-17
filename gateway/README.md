# Sahilo gateway

The Node gateway serves an authenticated web app, a searchable book catalog, reading progress, account settings and optional media integrations. The local edition has no accounts, private configuration or publisher files in the repository.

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

## Local data and features

All account and activity data stays under **.local/**. Keep that directory out of version control and shared archives. People with access to the local OS account can read it.

- The default profile needs no add-ons. Original geometric samples exercise the avatar picker and reader. The catalog contains bibliographic records. [Optional reading files and credits](integrations/data/README.md) explain how to add matching editions.
- Remote providers are disabled by default. **SAHILO_ALLOW_REMOTE=1** opts in to external provider requests and relaxes the browser’s local-only policy. Integrations still require their own configuration and rights to the material. Queries and requests can reach third parties when enabled.
- **SAHILO_LOCAL_OWNER=1** gives the local viewer access to the account tools and playback monitor at **/atlas/** for that run. It is off by default. Mail, assistant sessions, private libraries and a streaming backend are unconfigured.
- A missing provider, source file or streaming server can make individual features unavailable. The local launcher does not download books or media.

## Verify the gateway

Run **npm test** in this directory with the sibling frontend source present. Tests use loopback servers, generated data and mocked transports. The mail adapter tests use the OpenSSL command-line tool to create a temporary certificate. The filesystem tests exercise POSIX permissions and symbolic links. Run them on macOS or Linux.

The assistant widget is optional. Its [version, checksums and MIT notice](assistant-assets/PROVENANCE.md) are included separately. The geometric account images keep older API identifiers for compatibility and contain no character art, photos or logos.
