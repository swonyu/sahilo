#!/usr/bin/env python3
"""Build the pinned JSO renderer in a new directory. No installation or publication."""
import argparse, base64, gzip, hashlib, json, os, pathlib, re, shlex, shutil, signal
import subprocess, sys, tarfile, time, uuid

HERE = pathlib.Path(__file__).resolve().parent
os.environ["GIT_TERMINAL_PROMPT"] = "0"
os.environ["GIT_NO_REPLACE_OBJECTS"] = "1"
PINS = json.loads((HERE / "source-pins.json").read_text())
PATCH = HERE / "patches/libass-CVE-2026-61627.patch"
ASSET_NAMES = (
    "subtitles-octopus-worker.wasm", "subtitles-octopus-worker.js",
    "subtitles-octopus-worker-legacy.js", "subtitles-octopus-assets.js",
    "subtitles-octopus.js", "default.woff2", "COPYRIGHT",
)
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--work-dir", type=pathlib.Path)
parser.add_argument("--preflight", action="store_true", help="Check tools only; create nothing.")
parser.add_argument("--cpus", type=float, default=2.0)
parser.add_argument("--memory", default="4g")
parser.add_argument("--jobs", type=int, default=2)
parser.add_argument("--build-seconds", type=int, default=3600)
parser.add_argument("--node-image", default="node:24-bookworm-slim")
parser.add_argument("--setup-network", choices=("default", "host"), default="default",
    help="Network for Docker toolchain-image setup only; compilation stays offline.")
args = parser.parse_args()
if args.cpus <= 0 or args.jobs < 1 or args.build_seconds < 60:
    parser.error("Resource limits must be positive.")
missing = [name for name in ("git", "docker") if not shutil.which(name)]
if missing:
    print(json.dumps({"ready": False, "missing": missing}), file=sys.stderr)
    sys.exit(2)
node_version = subprocess.check_output(["node", "--version"], text=True).strip() if shutil.which("node") else None
host_packaging = bool(node_version and shutil.which("npm")
    and int(node_version.lstrip("v").split(".")[0]) >= 22)
subprocess.run(["docker", "info", "--format", "{{.OSType}}"], check=True, timeout=20)
if args.preflight:
    print(json.dumps({"ready": True, "node": node_version,
        "packaging": "host" if host_packaging else "container " + args.node_image,
        "setupNetwork": args.setup_network,
        "source": PINS["source"]}))
    sys.exit(0)
if args.work_dir is None:
    parser.error("--work-dir must name a NEW private directory.")
work = args.work_dir.expanduser().resolve()
if work.exists():
    sys.exit("Refusing to reuse an existing directory: " + str(work))
if hashlib.sha256(PATCH.read_bytes()).hexdigest() != PINS["source"]["patchSha256"]:
    sys.exit("Patch checksum mismatch.")
work.mkdir(parents=True)
checkout = work / "checkout"
output = work / "artifacts"
output.mkdir()
log = (work / "build.log").open("w")
image_name = "streamio-libass-61627-" + uuid.uuid4().hex[:12]
container_name = image_name + "-compile"
cidfile = work / "compile-container.id"
packaging_image = None

def run(argv, *, seconds=180, cwd=None, capture=False):
    log.write("\n$ " + shlex.join(map(str, argv)) + "\n")
    log.flush()
    proc = subprocess.Popen(list(map(str, argv)), cwd=cwd, stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE if capture else log, stderr=subprocess.STDOUT,
        text=True, start_new_session=True)
    try:
        data, _ = proc.communicate(timeout=seconds)
    except subprocess.TimeoutExpired as exc:
        os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()
        raise RuntimeError("Timed out: " + shlex.join(map(str, argv))) from exc
    if capture and data:
        log.write(data.replace("\0", "\\0"))
        log.flush()
    if proc.returncode:
        raise RuntimeError("Command failed; see " + str(work / "build.log"))
    return data.strip() if capture else None

def git(*argv, cwd=checkout, seconds=180, capture=False):
    return run(["git", "-c", "http.lowSpeedLimit=1024", "-c", "http.lowSpeedTime=30",
        *argv], cwd=cwd, seconds=seconds, capture=capture)

def file_record(path):
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as stream:
        for data in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(data)
            size += len(data)
    return {"sha256": digest.hexdigest(), "bytes": size}

def package_run(argv, *, capture=False):
    if host_packaging:
        return run(argv, cwd=checkout, seconds=60, capture=capture)
    name = image_name + "-package-" + uuid.uuid4().hex[:8]
    mapped = ["/output" if str(value) == str(output) else str(value) for value in argv]
    command = ["docker", "run", "--rm", "--name", name, "--platform", "linux/amd64",
        "--network", "none", "--cpus", "1", "--memory", "1g", "--pids-limit", "256",
        "--user", str(os.getuid()) + ":" + str(os.getgid()),
        "-e", "npm_config_cache=/tmp/streamio-npm-cache",
        "-v", str(checkout) + ":/code", "-v", str(output) + ":/output",
        "-w", "/code", packaging_image, *mapped]
    failed = True
    try:
        result = run(command, seconds=60, capture=capture)
        failed = False
        return result
    finally:
        if failed:
            subprocess.run(["docker", "rm", "-f", name], stdout=log, stderr=subprocess.STDOUT, timeout=30)

try:
    checkout.mkdir()
    git("init", "-q")
    git("remote", "add", "origin", PINS["source"]["repository"])
    git("fetch", "--depth=1", "origin", PINS["source"]["jsoCommit"])
    git("checkout", "--detach", PINS["source"]["jsoCommit"])
    git("submodule", "sync", "--recursive")
    # Use public mirrors for these two historical GitLab revisions.
    for key in ("fontconfig", "freetype"):
        git("config", "submodule.lib/" + key + ".url", "https://github.com/" + key + "/" + key + ".git")
    git("submodule", "update", "--init", "--recursive", "--depth=1", seconds=360)
    if git("rev-parse", "HEAD", capture=True) != PINS["source"]["jsoCommit"]:
        raise RuntimeError("JSO commit mismatch.")
    for rel, expected in PINS["source"]["submodules"].items():
        if git("rev-parse", "HEAD", cwd=checkout / rel, capture=True) != expected:
            raise RuntimeError("Submodule commit mismatch: " + rel)
    native = checkout / "lib/libass"
    if git("hash-object", "libass/ass_render.c", cwd=native, capture=True) != PINS["source"]["originalSourceGitBlob"]:
        raise RuntimeError("Original native source blob mismatch.")
    git("apply", "--check", PATCH, cwd=native)
    git("apply", PATCH, cwd=native)
    git("diff", "--check", cwd=native)
    if git("hash-object", "libass/ass_render.c", cwd=native, capture=True) != PINS["source"]["patchedSourceGitBlob"]:
        raise RuntimeError("Patched native source blob mismatch.")

    # Pull only the compiler digest used for the reviewed package.
    run(["docker", "pull", "--platform", "linux/amd64", PINS["baseImage"]], seconds=300)
    base_info = json.loads(run(["docker", "image", "inspect", PINS["baseImage"]], capture=True))[0]
    digests = base_info.get("RepoDigests", [])
    base_digest = PINS["baseImage"]
    if base_digest not in (value.removeprefix("docker.io/") for value in digests):
        raise RuntimeError("The compiler image must match the recorded public digest.")
    dockerfile = (checkout / "Dockerfile").read_text()
    first, rest = dockerfile.split("\n", 1)
    if first != "FROM docker.io/emscripten/emsdk:2.0.34":
        raise RuntimeError("Unexpected upstream Docker base.")
    build_dockerfile = work / "Dockerfile.pinned"
    build_dockerfile.write_text("FROM " + base_digest + "\n" + rest)
    build_context = work / "toolchain-context"
    build_context.mkdir()
    run(["docker", "build", "--platform", "linux/amd64", "--network", args.setup_network, "-f", build_dockerfile,
         "-t", image_name, build_context], seconds=600)
    build_info = json.loads(run(["docker", "image", "inspect", image_name], capture=True))[0]
    versions = run(["docker", "run", "--rm", "--platform", "linux/amd64", "--network", "none", image_name,
                    "dpkg-query", "-W"], capture=True)
    (output / "build-packages.tsv").write_text(versions + "\n")

    # libass embeds the result of git describe when the container can read
    # the host's submodule metadata. Keep the reviewed fallback string on
    # every host. The host checks all source revisions and the patched blob.
    # Only this private source checkout is mounted. Compilation has no network.
    # JSO_MAKE caps recursive compilation; Docker caps total CPU/RAM/PIDs.
    command = 'make "JSO_MAKE=emmake make -j$3"; result=$?; test ! -d dist || chown -R "$1:$2" dist; exit "$result"'
    run(["docker", "run", "--rm", "--name", container_name, "--cidfile", cidfile,
         "--platform", "linux/amd64", "--network", "none", "--cpus", str(args.cpus),
         "--memory", args.memory, "--pids-limit", "512", "-e", "LC_ALL=C.UTF-8",
         "-e", "GIT_DIR=/dev/null", "-v", str(checkout) + ":/code", image_name, "bash", "-c", command,
         "streamio-libass-build", str(os.getuid()), str(os.getgid()), str(args.jobs)],
        seconds=args.build_seconds)
    if not host_packaging:
        run(["docker", "pull", "--platform", "linux/amd64", args.node_image], seconds=300)
        node_info = json.loads(run(["docker", "image", "inspect", args.node_image], capture=True))[0]
        packaging_image = next((value for value in node_info.get("RepoDigests", [])
            if "node@" in value), None)
        if not packaging_image:
            raise RuntimeError("The packaging image has no registry digest.")
        node_version = package_run(["node", "--version"], capture=True)
    package_run(["node", "scripts/build-assets.js"])
    verify_js = r"""
const fs = require('fs'), path = require('path'), assert = require('assert');
const dir = path.join(process.cwd(), 'dist', 'js');
const assets = require(path.join(dir, 'subtitles-octopus-assets.js'));
const wasm = fs.readFileSync(path.join(dir, 'subtitles-octopus-worker.wasm'));
new WebAssembly.Module(wasm);
assert(Buffer.from(assets.wasmBinary, 'base64').equals(wasm), 'embedded WASM mismatch');
assert(assets.workerSource.endsWith(fs.readFileSync(path.join(dir, 'subtitles-octopus-worker.js'), 'utf8')), 'embedded worker mismatch');
assert.strictEqual(assets.legacyWorkerSource, fs.readFileSync(path.join(dir, 'subtitles-octopus-worker-legacy.js'), 'utf8'));
assert(Buffer.from(assets.defaultFont, 'base64').equals(fs.readFileSync(path.join(dir, 'default.woff2'))));
console.log('WASM validation and embedded/loose asset identity passed.');
"""
    package_run(["node", "-e", verify_js])
    dist = checkout / "dist/js"
    assets = {name: file_record(dist / name) for name in ASSET_NAMES}
    if any(record["bytes"] == 0 for record in assets.values()):
        raise RuntimeError("Empty runtime asset.")
    for name in ("subtitles-octopus-worker.wasm", "subtitles-octopus-worker-legacy.js", "subtitles-octopus-assets.js"):
        if assets[name]["sha256"] == PINS["originalInstalledAssets"][name]["sha256"]:
            raise RuntimeError("Unexpected unchanged original asset: " + name)
    environment = {
        "baseImage": base_digest, "baseImageId": base_info["Id"],
        "setupNetwork": args.setup_network,
        "buildImage": image_name, "buildImageId": build_info["Id"],
        "dockerfileSha256": hashlib.sha256(build_dockerfile.read_bytes()).hexdigest(),
        "node": node_version, "npm": package_run(["npm", "--version"], capture=True),
        "packagingMode": "host" if host_packaging else "container",
        "packagingImage": packaging_image,
        "cpus": args.cpus, "memory": args.memory, "jobs": args.jobs,
        "buildTimeoutSeconds": args.build_seconds,
        "buildPackagesSha256": hashlib.sha256((output / "build-packages.tsv").read_bytes()).hexdigest(),
    }
    provenance = {"schemaVersion": 1, "source": PINS["source"], "assets": assets, "environment": environment}
    (checkout / "STREAMIO-LIBASS-PROVENANCE.json").write_text(json.dumps(provenance, indent=2) + "\n")
    notice = (
        "Streamio libass bounds-fix rebuild\n\n"
        "Base: Stremio/JavascriptSubtitlesOctopus " + PINS["source"]["jsoCommit"] + "\n"
        "Native base: libass 0.17.3, " + PINS["source"]["libassCommit"] + "\n"
        "Backport: https://github.com/libass/libass/commit/" + PINS["source"]["libassFixCommit"] + "\n"
        "Only native code change: the upstream wrap_lines_measure bounds fix.\n"
        "This is not libass 0.17.5. Existing wrapper, rendering, fonts and licenses are preserved.\n"
        "See STREAMIO-LIBASS-PROVENANCE.json and patches/libass-CVE-2026-61627.patch.\n"
    )
    (checkout / "STREAMIO-PATCH-NOTICE.md").write_text(notice)
    (checkout / "patches").mkdir(exist_ok=True)
    shutil.copy2(PATCH, checkout / "patches/libass-CVE-2026-61627.patch")
    package_path = checkout / "package.json"
    package = json.loads(package_path.read_text())
    if package["name"] != PINS["packageName"] or package["version"] != "4.2.7":
        raise RuntimeError("Unexpected package identity.")
    package["version"] = PINS["packageVersion"]
    package["files"] += ["STREAMIO-LIBASS-PROVENANCE.json", "STREAMIO-PATCH-NOTICE.md", "patches/libass-CVE-2026-61627.patch"]
    package_path.write_text(json.dumps(package, indent=2) + "\n")
    package_run(["npm", "pack", "--ignore-scripts", "--pack-destination", output])
    filename = "stremio-libass-wasm-" + PINS["packageVersion"] + ".tgz"
    tarball = output / filename
    data = tarball.read_bytes()
    with tarfile.open(tarball, "r:gz") as archive:
        members = set(archive.getnames())
        for name in ASSET_NAMES:
            if "package/dist/js/" + name not in members:
                raise RuntimeError("Package omitted runtime asset: " + name)
            packed = archive.extractfile("package/dist/js/" + name).read()
            if len(packed) != assets[name]["bytes"] or hashlib.sha256(packed).hexdigest() != assets[name]["sha256"]:
                raise RuntimeError("Packed asset bytes differ: " + name)
        for rel in ("LICENSE", "STREAMIO-LIBASS-PROVENANCE.json", "STREAMIO-PATCH-NOTICE.md", "patches/libass-CVE-2026-61627.patch"):
            if "package/" + rel not in members:
                raise RuntimeError("Package omitted required provenance/license: " + rel)
            if archive.extractfile("package/" + rel).read() != (checkout / rel).read_bytes():
                raise RuntimeError("Packed metadata/license bytes differ: " + rel)
        packed_package = json.load(archive.extractfile("package/package.json"))
        if packed_package["version"] != PINS["packageVersion"]:
            raise RuntimeError("Packed version mismatch.")
        if packed_package != package:
            raise RuntimeError("Packed package metadata differs.")

    # Complete corresponding source: all tracked root/submodule files, with
    # the native fix already applied, plus the exact rebuild recipe.
    # Exclude Git metadata, generated build caches and compiled artifacts.
    repositories = [checkout]
    nested = git("submodule", "foreach", "--quiet", "--recursive", "pwd", capture=True)
    repositories += [pathlib.Path(line).resolve() for line in nested.splitlines() if line.strip()]
    source_files = {}
    for repository in repositories:
        repository.relative_to(checkout)
        tracked = git("ls-files", "-z", cwd=repository, capture=True)
        for rel in tracked.split("\0"):
            if not rel:
                continue
            path = repository / rel
            if path.is_dir() and not path.is_symlink():
                continue
            if not path.exists() and not path.is_symlink():
                raise RuntimeError("Tracked corresponding source is missing: " + str(path))
            source_files[str(path.relative_to(checkout))] = path
    for rel in ("STREAMIO-LIBASS-PROVENANCE.json", "STREAMIO-PATCH-NOTICE.md", "patches/libass-CVE-2026-61627.patch"):
        source_files[rel] = checkout / rel
    source_files["_streamio-rebuild/rebuild.py"] = HERE / "rebuild.py"
    source_files["_streamio-rebuild/source-pins.json"] = HERE / "source-pins.json"
    source_files["_streamio-rebuild/README.md"] = HERE / "README.md"
    source_files["_streamio-rebuild/source-verification.json"] = HERE / "source-verification.json"
    source_files["_streamio-rebuild/patches/libass-CVE-2026-61627.patch"] = PATCH
    source_files["_streamio-rebuild/Dockerfile.pinned"] = build_dockerfile
    source_files["_streamio-rebuild/build-packages.tsv"] = output / "build-packages.tsv"
    source_archive = output / ("stremio-libass-wasm-" + PINS["packageVersion"] + "-source.tar.gz")
    archive_root = "stremio-libass-wasm-" + PINS["packageVersion"] + "-source"
    source_deadline = time.monotonic() + 180
    def clean_source_member(info):
        info.uid = info.gid = 0
        info.uname = info.gname = ""
        info.mtime = 0
        return info
    with source_archive.open("wb") as raw:
        with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0, compresslevel=1) as zipped:
            with tarfile.open(fileobj=zipped, mode="w") as archive:
                for rel, path in sorted(source_files.items()):
                    if time.monotonic() > source_deadline:
                        raise RuntimeError("Corresponding-source packaging exceeded three minutes.")
                    archive.add(path, arcname=archive_root + "/" + rel, recursive=False, filter=clean_source_member)
    source_archive_record = file_record(source_archive)
    source_archive_record["filename"] = source_archive.name
    source_archive_record["files"] = len(source_files)
    if git("hash-object", "libass/ass_render.c", cwd=native, capture=True) != PINS["source"]["patchedSourceGitBlob"]:
        raise RuntimeError("Native source changed during build.")
    receipt = {
        "schemaVersion": 1,
        "package": {"name": PINS["packageName"], "version": PINS["packageVersion"],
            "filename": filename, "sha256": hashlib.sha256(data).hexdigest(),
            "integrity": "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode()},
        "source": PINS["source"], "assets": assets, "environment": environment,
        "sourceArchive": source_archive_record,
        "checks": {"sourceBlobVerified": True, "patchAppliesCleanly": True,
            "patchedBlobVerified": True, "wasmValidates": True,
            "embeddedAssetsMatch": True, "packageContentsVerified": True,
            "packageBytesVerified": True, "completeCorrespondingSourcePackaged": True,
            "renderingSmokePassed": False, "browserRegressionPassed": False},
    }
    (output / "artifact-receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
    print(json.dumps({"artifacts": str(output), "receipt": str(output / "artifact-receipt.json"),
                      "package": str(tarball), "next": "Verify artifacts with scripts/libass/prepare.py in the frontend checkout."}))
finally:
    # Remove only this run's own live compile container, including on timeout.
    if cidfile.exists():
        cid = cidfile.read_text().strip()
        if re.fullmatch(r"[0-9a-f]{64}", cid):
            subprocess.run(["docker", "rm", "-f", cid], stdout=log, stderr=subprocess.STDOUT, timeout=30)
    log.close()
