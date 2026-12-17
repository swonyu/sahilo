"""Offline tests using original synthetic archives, never real reader files or user data."""
import base64
import contextlib
import gzip
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'materialize-pdfjs.py'
SPEC = importlib.util.spec_from_file_location('pdfjs_materializer', SCRIPT)
MATERIALIZER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MATERIALIZER)
FILES = {
    'pdf.mjs': b'Original synthetic API fixture.\n',
    'pdf.worker.mjs': b'Original synthetic worker fixture.\n',
    'LICENSE': b'Original synthetic license notice.\n',
    'cmaps/example.bcmap': b'Original synthetic character map.\n',
    'standard_fonts/example.pfb': b'Original synthetic font.\n',
    'wasm/example.wasm': b'Original synthetic WASM placeholder.\n',
}


def archive_for(files=FILES, additional=()):
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode='w') as archive:
        for name, content in files.items():
            archive_name = 'package/' + ('build/' if name in ('pdf.mjs', 'pdf.worker.mjs') else '') + name
            entry = tarfile.TarInfo(archive_name)
            entry.size = len(content)
            archive.addfile(entry, io.BytesIO(content))
        for entry, content in additional:
            archive.addfile(entry, io.BytesIO(content))
    return gzip.compress(raw.getvalue(), mtime=0)


def pin_for(archive, files=FILES):
    manifest = ''.join(hashlib.sha256(files[name]).hexdigest() + '  ' + name + '\n' for name in sorted(files))
    return {
        **{key: value for key, value in MATERIALIZER.PIN.items() if key not in ('patchFile', 'patchSha256', 'upstreamManifestSha256')},
        'integrity': 'sha512-' + base64.b64encode(hashlib.sha512(archive).digest()).decode(),
        'fileCount': len(files),
        'manifestSha256': hashlib.sha256(manifest.encode()).hexdigest(),
    }


class MaterializerTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='streamio-pdfjs-python-test-')
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name).resolve()
        self.destination = self.base / 'pdfjs'
        self.archive = archive_for()
        self.pin = pin_for(self.archive)

    def existing_runtime(self):
        self.destination.mkdir()
        (self.destination / 'keep-existing').write_text('Previous runtime fixture.')

    def assert_previous_preserved(self):
        self.assertEqual((self.destination / 'keep-existing').read_text(), 'Previous runtime fixture.')
        self.assertEqual(list(self.base.glob('.pdfjs-*')), [])

    def test_valid_archive_replaces_stale_generated_files_and_writes_provenance(self):
        self.existing_runtime()
        MATERIALIZER.materialize(self.archive, self.destination, self.pin)
        self.assertFalse((self.destination / 'keep-existing').exists())
        for name, data in FILES.items():
            self.assertEqual((self.destination / name).read_bytes(), data)
        self.assertEqual(json.loads((self.destination / 'PROVENANCE.json').read_text())['integrity'], self.pin['integrity'])
        self.assertEqual(list(self.base.glob('.pdfjs-*')), [])

    def test_archive_integrity_failure_keeps_existing_files(self):
        self.existing_runtime()
        with self.assertRaisesRegex(ValueError, 'integrity'):
            MATERIALIZER.materialize(self.archive + b'changed', self.destination, self.pin)
        self.assert_previous_preserved()

    def reviewed_patch(self, mutation=None):
        modified = b'Modified synthetic API fixture.\n'
        patch = {'package': self.pin['package'], 'version': self.pin['version'], 'target': 'pdf.mjs',
                 'beforeSha256': hashlib.sha256(FILES['pdf.mjs']).hexdigest(),
                 'afterSha256': hashlib.sha256(modified).hexdigest(),
                 'replacements': [{'before': FILES['pdf.mjs'].decode(), 'after': modified.decode()}]}
        if mutation:
            mutation(patch)
        data = json.dumps(patch).encode()
        (self.base / 'pdfjs-runtime-patch.json').write_bytes(data)
        pin = {**pin_for(self.archive, {**FILES, 'pdf.mjs': modified}),
               'upstreamManifestSha256': self.pin['manifestSha256'], 'patchFile': 'pdfjs-runtime-patch.json',
               'patchSha256': hashlib.sha256(data).hexdigest()}
        return pin, modified

    def test_reviewed_patch_checks_upstream_and_records_modified_provenance(self):
        pin, modified = self.reviewed_patch()
        with mock.patch.object(MATERIALIZER, '__file__', str(self.base / 'materialize-pdfjs.py')):
            MATERIALIZER.materialize(self.archive, self.destination, pin)
        self.assertEqual((self.destination / 'pdf.mjs').read_bytes(), modified)
        self.assertEqual((self.destination / 'pdf.worker.mjs').read_bytes(), FILES['pdf.worker.mjs'])
        self.assertEqual((self.destination / 'LICENSE').read_bytes(), FILES['LICENSE'])
        provenance = json.loads((self.destination / 'PROVENANCE.json').read_text())
        self.assertEqual(provenance['patchSha256'], pin['patchSha256'])
        self.assertIn('Streamio', provenance['modifiedBy'])

    def reviewed_worker_patch(self, mutation=None):
        pin, api = self.reviewed_patch()
        patch_path = self.base / 'pdfjs-runtime-patch.json'
        patch = json.loads(patch_path.read_text())
        worker = b'Modified synthetic worker fixture.\n'
        patch['workerPatch'] = {
            'target': 'pdf.worker.mjs',
            'beforeSha256': hashlib.sha256(FILES['pdf.worker.mjs']).hexdigest(),
            'afterSha256': hashlib.sha256(worker).hexdigest(),
            'replacements': [{'before': FILES['pdf.worker.mjs'].decode(), 'after': worker.decode()}],
        }
        if mutation:
            mutation(patch['workerPatch'])
        data = json.dumps(patch).encode()
        patch_path.write_bytes(data)
        pin.update(patchSha256=hashlib.sha256(data).hexdigest(), manifestSha256=pin_for(
            self.archive, {**FILES, 'pdf.mjs': api, 'pdf.worker.mjs': worker})['manifestSha256'])
        return pin, api, worker

    def test_reviewed_worker_patch_applies_both_targets_and_records_provenance(self):
        self.existing_runtime()
        pin, api, worker = self.reviewed_worker_patch()
        with mock.patch.object(MATERIALIZER, '__file__', str(self.base / 'materialize-pdfjs.py')):
            MATERIALIZER.materialize(self.archive, self.destination, pin)
        self.assertEqual((self.destination / 'pdf.mjs').read_bytes(), api)
        self.assertEqual((self.destination / 'pdf.worker.mjs').read_bytes(), worker)
        for name in FILES.keys() - {'pdf.mjs', 'pdf.worker.mjs'}:
            self.assertEqual((self.destination / name).read_bytes(), FILES[name])
        provenance = json.loads((self.destination / 'PROVENANCE.json').read_text())
        self.assertEqual(provenance['patchSha256'], pin['patchSha256'])
        self.assertFalse((self.destination / 'keep-existing').exists())
        self.assertEqual(list(self.base.glob('.pdfjs-*')), [])

    def test_worker_patch_target_input_context_and_output_failures_roll_back_both_targets(self):
        self.existing_runtime()
        previous = {'pdf.mjs': b'Previous installed API.\n', 'pdf.worker.mjs': b'Previous installed worker.\n'}
        for name, content in previous.items():
            (self.destination / name).write_bytes(content)
        for mutation in (
            lambda p: p.update(target='../outside'),
            lambda p: p.update(target='pdf.mjs'),
            lambda p: p.update(target='cmaps/example.bcmap'),
            lambda p: p.update(beforeSha256='0' * 64),
            lambda p: p['replacements'][0].update(before='Missing synthetic worker context'),
            lambda p: p.update(afterSha256='0' * 64),
        ):
            with self.subTest(mutation=mutation):
                pin, _, _ = self.reviewed_worker_patch(mutation)
                with mock.patch.object(MATERIALIZER, '__file__', str(self.base / 'materialize-pdfjs.py')):
                    with self.assertRaisesRegex(ValueError, 'patch'):
                        MATERIALIZER.materialize(self.archive, self.destination, pin)
                self.assert_previous_preserved()
                for name, content in previous.items():
                    self.assertEqual((self.destination / name).read_bytes(), content)
                self.assertFalse((self.base / 'outside').exists())

    def test_patch_integrity_target_context_and_output_fail_closed_before_replacement(self):
        self.existing_runtime()
        for mutation in (
            lambda p: p.update(target='../outside'),
            lambda p: p.update(beforeSha256='0' * 64),
            lambda p: p['replacements'][0].update(before='Missing original context'),
            lambda p: p.update(afterSha256='0' * 64),
        ):
            pin, _ = self.reviewed_patch(mutation)
            with mock.patch.object(MATERIALIZER, '__file__', str(self.base / 'materialize-pdfjs.py')):
                with self.assertRaisesRegex(ValueError, 'patch'):
                    MATERIALIZER.materialize(self.archive, self.destination, pin)
            self.assert_previous_preserved()
        pin, _ = self.reviewed_patch()
        pin['patchSha256'] = '0' * 64
        with mock.patch.object(MATERIALIZER, '__file__', str(self.base / 'materialize-pdfjs.py')):
            with self.assertRaisesRegex(ValueError, 'patch checksum'):
                MATERIALIZER.materialize(self.archive, self.destination, pin)
        self.assert_previous_preserved()

    def test_missing_changed_and_extra_files_cannot_pass_a_valid_archive_hash(self):
        self.existing_runtime()
        for variant in (
            {name: data for name, data in FILES.items() if name != 'cmaps/example.bcmap'},
            {**FILES, 'pdf.worker.mjs': b'Changed worker fixture.'},
            {**FILES, 'wasm/extra.wasm': b'Extra file fixture.'},
        ):
            archive = archive_for(variant)
            with self.assertRaisesRegex(ValueError, 'inventory|checksum'):
                MATERIALIZER.materialize(archive, self.destination, pin_for(archive))
            self.assert_previous_preserved()

    def test_path_traversal_symlinks_and_duplicate_entries_are_rejected(self):
        self.existing_runtime()
        traversal = tarfile.TarInfo('package/cmaps/../../escape.bcmap')
        traversal.size = 1
        link = tarfile.TarInfo('package/cmaps/link.bcmap')
        link.type, link.linkname = tarfile.SYMTYPE, '../../outside'
        duplicate = tarfile.TarInfo('package/build/pdf.mjs')
        duplicate.size = 1
        for entry, content in ((traversal, b'x'), (link, b''), (duplicate, b'x')):
            archive = archive_for(additional=((entry, content),))
            with self.assertRaisesRegex(ValueError, 'Unsafe|Duplicate'):
                MATERIALIZER.materialize(archive, self.destination, pin_for(archive))
            self.assert_previous_preserved()
            self.assertFalse((self.base / 'escape.bcmap').exists())

    def test_symlinked_destination_is_not_followed(self):
        outside = self.base / 'outside'
        outside.mkdir()
        (outside / 'keep-existing').write_text('Unrelated fixture.')
        self.destination.symlink_to(outside, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'real directory'):
            MATERIALIZER.materialize(self.archive, self.destination, self.pin)
        self.assertEqual((outside / 'keep-existing').read_text(), 'Unrelated fixture.')
        self.assertEqual(list(self.base.glob('.pdfjs-*')), [])

    def test_symlinked_asset_ancestors_are_rejected_before_any_write(self):
        outside = self.base / 'outside'
        outside.mkdir()
        (outside / 'keep-existing').write_text('Unrelated fixture.')
        alias = self.base / 'assets'
        alias.symlink_to(outside, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'ancestors must be real directories'):
            MATERIALIZER.materialize(self.archive, alias / 'books' / 'pdfjs', self.pin)
        self.assertEqual(sorted(path.name for path in outside.iterdir()), ['keep-existing'])
        self.assertEqual((outside / 'keep-existing').read_text(), 'Unrelated fixture.')

    def test_pinned_upstream_notice_is_retained(self):
        files = {**FILES, 'NOTICE': b'Original synthetic upstream notice.\n'}
        archive = archive_for(files)
        MATERIALIZER.materialize(archive, self.destination, pin_for(archive, files))
        self.assertEqual((self.destination / 'NOTICE').read_bytes(), files['NOTICE'])

    def test_failed_replacement_restores_previous_directory(self):
        self.existing_runtime()
        rename = Path.rename

        def fail_replacement(source, target):
            if source.name == 'runtime':
                raise OSError('Synthetic replacement failure')
            return rename(source, target)

        with mock.patch.object(Path, 'rename', new=fail_replacement):
            with self.assertRaisesRegex(OSError, 'Synthetic replacement'):
                MATERIALIZER.materialize(self.archive, self.destination, self.pin)
        self.assert_previous_preserved()

    def test_failed_restoration_keeps_recoverable_backup(self):
        self.existing_runtime()
        rename = Path.rename

        def fail_replacement_and_restore(source, target):
            if source.name in ('runtime', 'previous'):
                raise OSError('Synthetic replacement and restore failure')
            return rename(source, target)

        output = io.StringIO()
        with mock.patch.object(Path, 'rename', new=fail_replacement_and_restore), contextlib.redirect_stdout(output):
            with self.assertRaises(OSError):
                MATERIALIZER.materialize(self.archive, self.destination, self.pin)
        backups = list(self.base.glob('.pdfjs-*/previous/keep-existing'))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_text(), 'Previous runtime fixture.')
        self.assertIn('retained for recovery', output.getvalue())


if __name__ == '__main__':
    unittest.main()
