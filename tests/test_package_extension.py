import sys
import json
import tempfile
import unittest
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from package_extension import (
    archive_filename,
    discover_runtime_files,
    download_reference_errors,
    verify_archive,
)


class GeneratedArchiveLayoutTests(unittest.TestCase):
    def test_manifest_and_required_runtime_files_are_at_archive_root(self):
        manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
        archive_path = ROOT / "website" / "downloads" / archive_filename(manifest["version"])
        expected_runtime = discover_runtime_files(ROOT, manifest)

        with ZipFile(archive_path) as archive:
            members = set(archive.namelist())

        self.assertIn("manifest.json", members)
        self.assertTrue(expected_runtime.issubset(members))
        self.assertEqual(members, expected_runtime)
        self.assertTrue(all("/" not in name for name in members))
        for forbidden in ("website/", "tests/", "docs/", "scripts/"):
            self.assertFalse(any(name.startswith(forbidden) for name in members))


class DownloadReferenceTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        (self.root / "website").mkdir()
        (self.root / "README.md").write_text(
            "# Incognix v5.5.0\n\n"
            "## Installation\n"
            "[Developer package](website/downloads/Incognix-v5.5.0.zip)\n"
            "Extract `Incognix-v5.5.0.zip`.\n",
            encoding="utf-8",
        )
        (self.root / "website" / "install.html").write_text(
            '<a href="downloads/Incognix-v5.5.0.zip" download>'
            "Download Incognix v5.5.0</a>",
            encoding="utf-8",
        )

    def tearDown(self):
        self.temporary.cleanup()

    def test_current_readme_and_install_links_match_manifest_version(self):
        self.assertEqual(download_reference_errors(self.root, "5.5.0"), [])

    def test_stale_zip_names_and_links_are_reported(self):
        readme = self.root / "README.md"
        readme.write_text(
            readme.read_text(encoding="utf-8").replace("5.5.0", "5.4.0"),
            encoding="utf-8",
        )
        install = self.root / "website" / "install.html"
        install.write_text(
            install.read_text(encoding="utf-8").replace("5.5.0", "5.4.0"),
            encoding="utf-8",
        )
        errors = download_reference_errors(self.root, "5.5.0")
        self.assertTrue(any("README.md references" in error for error in errors))
        self.assertTrue(any("website/install.html references" in error for error in errors))
        self.assertTrue(any("links to downloads/Incognix-v5.4.0.zip" in error for error in errors))

    def test_stale_install_page_version_copy_is_reported_with_current_link(self):
        install = self.root / "website" / "install.html"
        install.write_text(
            install.read_text(encoding="utf-8").replace(
                "Download Incognix v5.5.0", "Download Incognix v5.4.0"
            ),
            encoding="utf-8",
        )
        errors = download_reference_errors(self.root, "5.5.0")
        self.assertTrue(any("website/install.html uses version 5.4.0" in error for error in errors))
        self.assertFalse(any("links to downloads/" in error for error in errors))

    def test_stale_archive_content_is_reported(self):
        (self.root / "manifest.json").write_text('{"version":"5.5.0"}', encoding="utf-8")
        (self.root / "background.js").write_text("current worker", encoding="utf-8")
        archive_path = self.root / "website" / "downloads" / "Incognix-v5.5.0.zip"
        archive_path.parent.mkdir()
        with ZipFile(archive_path, "w", compression=ZIP_DEFLATED) as archive:
            archive.writestr("manifest.json", '{"version":"5.5.0"}')
            archive.writestr("background.js", "old worker")
        errors = verify_archive(
            self.root,
            archive_path,
            "5.5.0",
            {"manifest.json", "background.js"},
        )
        self.assertTrue(any("differs from the current source" in error for error in errors))


if __name__ == "__main__":
    unittest.main()
