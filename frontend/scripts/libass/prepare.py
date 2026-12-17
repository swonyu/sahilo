#!/usr/bin/env python3
"""Verify a local source rebuild before updating the two machine-dependent package pins."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
FRONTEND = HERE.parent.parent
PIN = FRONTEND / "scripts/libass-runtime-pin.json"
LOCK = FRONTEND / "pnpm-lock.yaml"
PROVENANCE = "STREAMIO-LIBASS-PROVENANCE.json"
LINKS = {"lib/expat/README.md": "expat/README.md", "lib/harfbuzz/README": "README.md"}
RECIPE = ("README.md", "rebuild.py", "source-pins.json", "source-verification.json",
          "patches/libass-CVE-2026-61627.patch")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def file_record(data):
    return {"bytes": len(data), "sha256": digest(data)}


def regular(path, limit=256 * 1024 * 1024):
    require(path.is_file() and not path.is_symlink() and 0 < path.stat().st_size <= limit,
            f"Expected a bounded regular file: {path.name}")
    return path.read_bytes()


def inventory(path, root, *, retrieve=(), links=None, max_parts=6000):
    """Read archive members without extracting or traversing any link."""
    links = links or {}
    seen, records, payloads = set(), {}, {}
    total = 0
    with tarfile.open(path, mode="r|gz") as archive:
        for member in archive:
            require(member.name.startswith(root + "/"), "Unexpected archive root")
            name = member.name[len(root) + 1:]
            require(len(seen) < max_parts and name not in seen and "\\" not in name
                    and all(p not in ("", "..", ".") for p in name.split("/")), "Unsafe archive name")
            seen.add(name)
            if name in links:
                require(member.issym() and member.linkname == links[name], "Unexpected source link")
                continue
            total += member.size
            require(member.isfile() and 0 <= member.size <= 40 * 1024 * 1024
                    and total <= 384 * 1024 * 1024, "Invalid archive member")
            with archive.extractfile(member) as stream:
                contents = stream.read()
            records[name] = file_record(contents)
            if name in retrieve:
                payloads[name] = contents
    require(set(links).issubset(seen), "Missing corresponding-source link")
    return records, payloads


# SHA-256 of canonical JSON containing every runtime filename, byte length
# and SHA-256. The second set was independently built using Linux amd64
# containers on Apple silicon. The JS import table and WASM must stay paired.
REVIEWED_RUNTIMES = frozenset({
    "0cd0b966b9ec7b7f104cc76db2b5dcab134957a05e9ec2cbdde9a3706ea93ff3",
    "a7b77fc54d3d1285f3450decefccd056710c16e3ec930cd246a8fcbb56efbe67",
})


def runtime_records(package):
    assets = {name[8:]: info for name, info in package.items() if name.startswith("dist/js/")}
    fingerprint = digest(json.dumps(assets, sort_keys=True, separators=(",", ":")).encode())
    require(fingerprint in REVIEWED_RUNTIMES, "Unreviewed renderer file set")
    return assets


def verify(directory, reference):
    pin = json.loads(reference)
    inputs = json.loads(regular(HERE / "source-pins.json"))
    require(pin["source"] == inputs["source"], "Source and patch pins differ")
    require(pin["build"]["compiler"] == inputs["baseImage"], "Compiler input differs")
    artifacts = pin["artifacts"]
    files = {kind: directory / item["filename"] for kind, item in artifacts.items()}
    for key, path in files.items():
        data = regular(path)
        artifacts[key].update(file_record(data))
        if key == "package":
            artifacts[key]["integrity"] = "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode()
    receipt = json.loads(regular(files["receipt"], 128 * 1024))
    env = receipt["environment"]
    require(env["baseImage"] == inputs["baseImage"] and env["dockerfileSha256"] == pin["build"]["dockerfileSha256"]
            and env["buildPackagesSha256"] == artifacts["environment"]["sha256"], "Build environment differs")
    require(receipt["schemaVersion"] == 1 and receipt["source"] == pin["source"], "Source receipt differs")
    package_claim = {key: artifacts["package"][key] for key in ("filename", "sha256", "integrity")}
    require(receipt["package"] == {"name": pin["package"]["name"], "version": pin["package"]["version"],
                                   **package_claim}, "Package receipt differs")
    require(all(receipt["checks"].get(name) is True for name in (
        "sourceBlobVerified", "patchAppliesCleanly", "patchedBlobVerified", "wasmValidates",
        "embeddedAssetsMatch", "packageContentsVerified", "packageBytesVerified",
        "completeCorrespondingSourcePackaged")), "Required native build check is missing")
    package, retrieved = inventory(files["package"], "package", retrieve=[PROVENANCE], max_parts=100)
    # Calculate digests from the package bytes first. Never use receipt values
    # to approve a new runtime. Accept only complete, pre-reviewed sets.
    assets = runtime_records(package)
    require(assets == receipt["assets"], "Runtime files differ from their receipt")
    for name, record in assets.items():
        pin["files"]["dist/js/" + name] = record
    require(json.loads(retrieved[PROVENANCE]) == {
        "schemaVersion": 1, "source": pin["source"], "assets": assets, "environment": env
    }, "Embedded build record differs from its receipt")
    pin["files"][PROVENANCE] = package[PROVENANCE]
    require(package == pin["files"], "A package member differs from the reviewed build")
    root = files["source"].name.removesuffix(".tar.gz")
    source, _ = inventory(files["source"], root, links=LINKS)
    require(receipt["sourceArchive"] == {**artifacts["source"], "files": len(source) + len(LINKS)},
            "Source archive receipt differs")
    require(source.pop(PROVENANCE) == package[PROVENANCE], "Source provenance differs")
    for name in RECIPE:
        require(source.pop("_streamio-rebuild/" + name) == file_record(regular(HERE / name)), "Rebuild recipe differs")
    require(source.pop("_streamio-rebuild/Dockerfile.pinned")["sha256"] == env["dockerfileSha256"],
            "Source archive toolchain recipe differs")
    require(source.pop("_streamio-rebuild/build-packages.tsv")["sha256"] == env["buildPackagesSha256"],
            "Source archive toolchain manifest differs")
    entries = {name: info["sha256"] for name, info in source.items()}
    tree = digest(json.dumps(entries, sort_keys=True, separators=(",", ":")).encode())
    require(tree == pin["build"]["sourceTreeSha256"], "Corresponding source tree differs")
    return pin


def replace_file(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        temp.write(data)
        temp.flush()
        os.fsync(temp.fileno())
    new = Path(temp.name)
    try:
        new.chmod(path.stat().st_mode & 0o777)
        new.replace(path)
    finally:
        new.unlink(missing_ok=True)


def apply_local_pins(reference, pin):
    original = json.loads(reference)
    old = original["artifacts"]["package"]
    new = pin["artifacts"]["package"]
    lock = regular(LOCK)
    suffix = ", tarball: file:.local/vendor/" + old["filename"]
    before = (old["integrity"] + suffix).encode()
    after = (new["integrity"] + suffix).encode()
    require(lock.count(before) == 1, "Expected a single pinned local renderer in the frozen lockfile")
    updated = lock.replace(before, after)
    require(regular(PIN) == reference and regular(LOCK) == lock, "Tracked files changed during verification")
    replacement = (json.dumps(pin, indent=2) + "\n").encode()
    replace_file(PIN, replacement)
    try:
        replace_file(LOCK, updated)
    except BaseException:
        replace_file(PIN, reference)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("artifacts", type=Path, help="Artifacts directory from rebuild.py")
    parser.add_argument("--write-local-pins", action="store_true",
                        help="Update local checksums in scripts/libass-runtime-pin.json and pnpm-lock.yaml")
    options = parser.parse_args()
    reference = regular(PIN)
    approved = verify(options.artifacts.resolve(strict=True), reference)
    if options.write_local_pins:
        apply_local_pins(reference, approved)
    print(json.dumps({"nativeFilesVerified": len(approved["files"]),
                      "correspondingSourceTree": approved["build"]["sourceTreeSha256"],
                      "localPinsWritten": options.write_local_pins}))


if __name__ == "__main__":
    main()
