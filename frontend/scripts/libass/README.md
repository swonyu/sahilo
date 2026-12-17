# Build the subtitle renderer from source

Sahilo uses JavaScript Subtitles Octopus 4.2.7 with a single native libass fix. The renderer still uses libass 0.17.3. The [patch](patches/libass-CVE-2026-61627.patch) comes from [libass upstream](https://github.com/libass/libass/commit/f2ef59755292bc4bb950ef22710e18a5487c399d). The [input manifest](source-pins.json) identifies [the wrapper commit](https://github.com/Stremio/JavascriptSubtitlesOctopus/tree/365fe89113098e0e028acb54f86b4def946da460), all seven dependency revisions, the original and patched native Git blobs, and the Emscripten compiler image digest.

Use a fresh checkout and Docker with Linux container support, Python 3.10 or later, Git, Node 22 or later and npm. Docker must support Linux amd64 containers. Allow at least 4 GB of memory for the compile step. Setup fetches public Git sources and Docker images, and installs the build tools into a disposable Docker image. Compilation runs without network access. The default limit is two CPUs for the native compile. The web build has its own one-worker setting.

The compiler container uses a fixed Git lookup environment. This keeps libass from embedding different version text depending on whether the container can inspect the host’s Git metadata. The host checks the exact revisions and patch before compilation, and the application verifies every runtime file independently. The native compilation timeout is one hour. On a slower host you can pass a larger number of seconds with the build time option.

Run these commands from the frontend directory. Use a new, writable work directory outside the checkout. The example creates one in your temporary directory.

```sh
WORK=$(mktemp -d)
python3 scripts/libass/rebuild.py --work-dir "$WORK/renderer"
python3 scripts/libass/prepare.py "$WORK/renderer/artifacts" --write-local-pins
node scripts/prepare-libass-runtime.cjs --from-directory "$WORK/renderer/artifacts"
```

The first step creates the package, matching source archive, package inventory and build receipt. Docker identifiers and local tool versions vary per build. The second step verifies the runtime bytes, license files, native patch, source tree and matching build records against the reviewed inputs. It then updates the local artifact checksums in `scripts/libass-runtime-pin.json` and only the renderer integrity entry in `pnpm-lock.yaml`. Omit the write flag for a read-only check. Keep those per-build checksum edits local. The third step verifies every artifact again and places it in `.local/vendor`. It refuses to replace different existing bytes.

If a source or binary check fails, review the discrepancy before installing. Use the build log and the package list in the work directory. The native build depends on public OS package repositories and a matching toolchain. Identical archive bytes across machines are not guaranteed.

Continue with the frozen frontend install and PDF.js preparation in the [frontend guide](../../README.md). The application build checks the resolved transitive renderer and includes its complete corresponding source, licenses, build environment, patch notice and provenance under the build's `licenses/libass` directory.

## Rebuilding from a delivered source archive

The source archive contains the patched tree and a `_streamio-rebuild` directory with the same input manifest, patch and build script. Run `python3 _streamio-rebuild/rebuild.py --work-dir "$WORK/renderer"` from the unpacked source root to recreate the standalone renderer from the pinned public revisions. This build script needs no Sahilo credentials. The separate application-side verification step lives in the frontend checkout.

