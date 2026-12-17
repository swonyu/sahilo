"""Offline regression tests for the runtime set allowlist."""
import copy
import json
import unittest
from prepare import PIN, runtime_records


class PinnedArtifacts(unittest.TestCase):
    def setUp(self):
        self.files = json.loads(PIN.read_bytes())["files"]
        self.asset = "dist/js/subtitles-octopus-worker.wasm"

    def test_tracked_set(self):
        self.assertEqual(runtime_records(self.files)["subtitles-octopus-worker.wasm"], self.files[self.asset])

    def test_changed_member(self):
        for field, value in (("bytes", 0), ("sha256", "0" * 64)):
            with self.subTest(field=field):
                files = copy.deepcopy(self.files)
                files[self.asset][field] = value
                with self.assertRaises(ValueError):
                    runtime_records(files)

    def test_missing_member(self):
        self.files.pop(self.asset)
        with self.assertRaises(ValueError):
            runtime_records(self.files)

    def test_extra_member(self):
        self.files["dist/js/extra.js"] = self.files[self.asset]
        with self.assertRaises(ValueError):
            runtime_records(self.files)


if __name__ == "__main__":
    unittest.main()
