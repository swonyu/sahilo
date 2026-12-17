#!/usr/bin/env python3
"""Verify pinned official PDF.js files, then apply checked Streamio corrections."""
import base64
import hashlib
import io
import json
from pathlib import Path
import shutil
import tarfile
import tempfile
import urllib.request

PIN = json.loads(Path(__file__).with_name('pdfjs-runtime-pin.json').read_text())
DESTINATION = Path(__file__).resolve().parents[1] / 'assets' / 'books' / 'pdfjs'
MAX_ARCHIVE_BYTES = 32 * 1024 * 1024
MAX_RUNTIME_BYTES = 64 * 1024 * 1024


def patch_runtime(staged, files, pin):
    if not pin.get('patchFile'):
        return
    if pin['patchFile'] != 'pdfjs-runtime-patch.json':
        raise ValueError('Unexpected PDF.js patch filename')
    patch_bytes = Path(__file__).with_name(pin['patchFile']).read_bytes()
    if hashlib.sha256(patch_bytes).hexdigest() != pin['patchSha256']:
        raise ValueError('PDF.js patch checksum check failed')
    patch = json.loads(patch_bytes)
    if patch['package'] != pin['package'] or patch['version'] != pin['version'] or patch['target'] != 'pdf.mjs':
        raise ValueError('Unexpected PDF.js patch target')
    patches = [patch]
    if 'workerPatch' in patch:
        worker = patch['workerPatch']
        if not isinstance(worker, dict) or worker.get('target') != 'pdf.worker.mjs':
            raise ValueError('Unexpected PDF.js worker patch target')
        patches.append(worker)
    for correction in patches:
        target = staged / correction['target']
        content = target.read_bytes()
        if hashlib.sha256(content).hexdigest() != correction['beforeSha256']:
            raise ValueError('PDF.js patch input checksum check failed')
        text = content.decode('utf-8')
        for replacement in correction['replacements']:
            if text.count(replacement['before']) != 1:
                raise ValueError('PDF.js patch context mismatch')
            text = text.replace(replacement['before'], replacement['after'])
        content = text.encode('utf-8')
        if hashlib.sha256(content).hexdigest() != correction['afterSha256']:
            raise ValueError('PDF.js patch output checksum check failed')
        target.write_bytes(content)
        files[correction['target']] = correction['afterSha256']


def materialize(archive, destination=DESTINATION, pin=PIN):
    """Verify and stage the entire runtime before replacing generated local assets."""
    integrity = 'sha512-' + base64.b64encode(hashlib.sha512(archive).digest()).decode()
    if len(archive) > MAX_ARCHIVE_BYTES or integrity != pin['integrity']:
        raise ValueError('PDF.js package size or integrity check failed')
    destination = Path(destination).absolute()
    for ancestor in reversed(destination.parents):
        if ancestor.is_symlink() or (ancestor.exists() and not ancestor.is_dir()):
            raise ValueError(f'PDF.js asset ancestors must be real directories: {ancestor}')
    if destination.is_symlink() or (destination.exists() and not destination.is_dir()):
        raise ValueError(f'PDF.js destination must be a real directory: {destination}')
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = Path(tempfile.mkdtemp(prefix='.pdfjs-', dir=destination.parent))
    staged, previous = temporary / 'runtime', temporary / 'previous'
    staged.mkdir()
    installed = False
    try:
        files = {}
        total_bytes = 0
        with tarfile.open(fileobj=io.BytesIO(archive), mode='r:gz') as package:
            for member in package:
                if not member.name.startswith('package/'):
                    continue
                name = member.name.removeprefix('package/')
                wanted = name in ('build/pdf.mjs', 'build/pdf.worker.mjs', 'LICENSE', 'NOTICE') or name.startswith(('cmaps/', 'standard_fonts/', 'wasm/')) and not name.endswith('.map')
                if not wanted or member.isdir():
                    continue
                if not member.isfile() or '..' in Path(name).parts or Path(name).is_absolute():
                    raise ValueError(f'Unsafe PDF.js archive entry: {member.name}')
                relative = name.removeprefix('build/')
                if relative in files:
                    raise ValueError(f'Duplicate PDF.js archive entry: {member.name}')
                total_bytes += member.size
                if member.size <= 0 or total_bytes > MAX_RUNTIME_BYTES:
                    raise ValueError('PDF.js runtime size check failed')
                data = package.extractfile(member).read()
                files[relative] = hashlib.sha256(data).hexdigest()
                target = staged / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
        manifest = ''.join(f'{files[name]}  {name}\n' for name in sorted(files))
        if len(files) != pin['fileCount'] or hashlib.sha256(manifest.encode()).hexdigest() != pin.get('upstreamManifestSha256', pin['manifestSha256']):
            raise ValueError('PDF.js runtime file inventory or content checksum check failed')
        patch_runtime(staged, files, pin)
        manifest = ''.join(f'{files[name]}  {name}\n' for name in sorted(files))
        if hashlib.sha256(manifest.encode()).hexdigest() != pin['manifestSha256']:
            raise ValueError('Patched PDF.js runtime checksum check failed')
        provenance = {key: pin[key] for key in ('package', 'version', 'license', 'url', 'integrity')}
        if pin.get('patchFile'):
            provenance.update(patchFile=pin['patchFile'], patchSha256=pin['patchSha256'], modifiedBy='Streamio: reviewed bounded runtime corrections')
        (staged / 'PROVENANCE.json').write_text(json.dumps(provenance, indent=2) + '\n')
        if destination.exists():
            destination.rename(previous)
        try:
            staged.rename(destination)
            installed = True
        except OSError:
            if previous.exists():
                previous.rename(destination)
            raise
    finally:
        # If restoring a previous runtime itself fails, retain its backup for recovery.
        if installed or not previous.exists():
            shutil.rmtree(temporary)
        else:
            print(f'Previous PDF.js runtime retained for recovery at {previous}')


def main():
    with urllib.request.urlopen(PIN['url'], timeout=60) as response:
        archive = response.read(MAX_ARCHIVE_BYTES + 1)
    materialize(archive)
    print(f'Materialized verified PDF.js {PIN["version"]} runtime at {DESTINATION}')


if __name__ == '__main__':
    main()
