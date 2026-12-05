#!/usr/bin/env python3
"""Build and verify the versioned Incognix developer extension archive."""

from __future__ import annotations

import argparse
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import posixpath
import re
import tempfile
from urllib.parse import unquote, urlsplit
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile


RUNTIME_FILES = {
    "background.js",
    "composer.css",
    "composer.html",
    "composer.js",
    "content-claude.js",
    "content-multisite.js",
    "context.js",
    "inline.css",
    "inline.html",
    "inline.js",
    "manifest.json",
    "merge.js",
    "model-setup.css",
    "model-setup.html",
    "model-setup.js",
    "model.js",
    "necessity.js",
    "privacy-core.js",
    "protocol.js",
    "regex.js",
    "review.css",
    "review.html",
    "review.js",
    "settings.css",
    "settings.html",
    "settings.js",
    "smart-risk.js",
    "workflow.js",
}

VERSION_RE = re.compile(r"^[0-9]+(?:\.[0-9]+){0,3}$")
VERSION_TEXT_RE = re.compile(
    r"(?i)(?:\bversion\s+|\bIncognix\s+v)([0-9]+(?:\.[0-9]+){0,3})(?![0-9.])"
)
ARCHIVE_REF_RE = re.compile(r"Incognix-v[0-9][A-Za-z0-9.+-]*\.zip")
IMPORT_RE = re.compile(
    r"""(?:\bimport\s+(?:[^'";]*?\s+from\s+)?|\bexport\s+[^'";]*?\s+from\s+)['"]([^'"]+)['"]"""
)
DYNAMIC_IMPORT_RE = re.compile(r"""\bimport\(\s*['"]([^'"]+)['"]\s*\)""")
RUNTIME_URL_RE = re.compile(r"""chrome\.runtime\.getURL\(\s*['"]([^'"]+)['"]\s*\)""")
CSS_URL_RE = re.compile(r"""url\(\s*['"]?([^)'"]+)['"]?\s*\)""", re.IGNORECASE)
CSS_IMPORT_RE = re.compile(r"""@import\s+(?:url\(\s*)?['"]([^'"]+)['"]""", re.IGNORECASE)


class HtmlResources(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.references: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = dict(attrs)
        if tag == "script" and values.get("src"):
            self.references.append(values["src"] or "")
        if tag == "link" and values.get("href"):
            self.references.append(values["href"] or "")


class ZipLinks(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.hrefs: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag != "a":
            return
        href = dict(attrs).get("href") or ""
        if href.lower().split("?", 1)[0].endswith(".zip"):
            self.hrefs.append(href)


def local_reference_path(reference: str, source: str) -> str | None:
    parsed = urlsplit(reference)
    if parsed.scheme or parsed.netloc or not parsed.path:
        return None
    path = unquote(parsed.path)
    if path == "/":
        return None
    if path.startswith("/"):
        normalized = posixpath.normpath(path.lstrip("/"))
    else:
        normalized = posixpath.normpath(
            posixpath.join(posixpath.dirname(source), path)
        )
    if normalized == ".." or normalized.startswith("../"):
        raise ValueError(f"Runtime reference escapes the extension root: {reference}")
    return normalized


def manifest_runtime_references(manifest: dict) -> set[str]:
    references: set[str] = set()

    def add(value: object) -> None:
        if isinstance(value, str) and value:
            references.add(value)

    background = manifest.get("background", {})
    add(background.get("service_worker"))
    action = manifest.get("action", {})
    add(action.get("default_popup"))
    default_icon = action.get("default_icon")
    if isinstance(default_icon, str):
        add(default_icon)
    elif isinstance(default_icon, dict):
        for path in default_icon.values():
            add(path)

    for value in manifest.get("icons", {}).values():
        add(value)
    for script in manifest.get("content_scripts", []):
        for path in script.get("js", []) + script.get("css", []):
            add(path)
    for group in manifest.get("web_accessible_resources", []):
        for resource in group.get("resources", []):
            if "*" in resource:
                raise ValueError(
                    f"Wildcard web-accessible resource is not supported by the runtime allowlist: {resource}"
                )
            add(resource)

    for key in ("options_page", "devtools_page"):
        add(manifest.get(key))
    add(manifest.get("options_ui", {}).get("page"))
    add(manifest.get("side_panel", {}).get("default_path"))
    for path in manifest.get("chrome_url_overrides", {}).values():
        add(path)
    return references


def discover_runtime_files(root: Path, manifest: dict) -> set[str]:
    discovered = {"manifest.json"}
    pending = list(manifest_runtime_references(manifest))

    while pending:
        current = pending.pop()
        if current in discovered:
            continue
        if current not in RUNTIME_FILES:
            raise ValueError(f"Manifest/runtime file is not in the packaging allowlist: {current}")
        file_path = root / current
        if not file_path.is_file():
            raise ValueError(f"Required extension runtime file is missing: {current}")
        discovered.add(current)
        text = file_path.read_text(encoding="utf-8")
        refs: list[str] = []
        if current.endswith((".html", ".htm")):
            parser = HtmlResources()
            parser.feed(text)
            refs.extend(parser.references)
        if current.endswith(".js"):
            refs.extend(IMPORT_RE.findall(text))
            refs.extend(DYNAMIC_IMPORT_RE.findall(text))
            refs.extend(RUNTIME_URL_RE.findall(text))
        if current.endswith(".css"):
            refs.extend(CSS_URL_RE.findall(text))
            refs.extend(CSS_IMPORT_RE.findall(text))
        for reference in refs:
            local_path = local_reference_path(reference, current)
            if local_path and local_path not in discovered:
                pending.append(local_path)

    missing = discovered - RUNTIME_FILES - {"manifest.json"}
    if missing:
        raise ValueError(f"Runtime files are missing from the packaging allowlist: {sorted(missing)}")
    return discovered


def archive_filename(version: str) -> str:
    if not VERSION_RE.fullmatch(version):
        raise ValueError(f"Unsupported extension version in manifest: {version}")
    return f"Incognix-v{version}.zip"


def download_reference_errors(root: Path, version: str) -> list[str]:
    expected_name = archive_filename(version)
    errors: list[str] = []

    readme_path = root / "README.md"
    if not readme_path.is_file():
        return ["README.md is missing; cannot verify its developer-package links."]
    readme = readme_path.read_text(encoding="utf-8")
    title_match = re.search(
        r"(?m)^# Incognix v([0-9]+(?:\.[0-9]+){0,3})(?![0-9.])",
        readme,
    )
    if title_match and title_match.group(1) != version:
        errors.append(f"README.md title uses version {title_match.group(1)}; expected {version}.")
    installation_match = re.search(
        r"(?ms)^## Installation\s*(.*?)(?=^## |\Z)", readme
    )
    if installation_match:
        for referenced_version in VERSION_TEXT_RE.findall(installation_match.group(1)):
            if referenced_version != version:
                errors.append(
                    f"README.md installation section uses version {referenced_version}; expected {version}."
                )
    readme_refs = ARCHIVE_REF_RE.findall(readme)
    if not readme_refs:
        errors.append("README.md has no versioned Incognix ZIP reference.")
    for reference in readme_refs:
        if reference != expected_name:
            errors.append(f"README.md references {reference}; expected {expected_name}.")

    markdown_links = re.findall(r"\[[^\]]+\]\(([^)]*\.zip)\)", readme, re.IGNORECASE)
    expected_readme_link = f"website/downloads/{expected_name}"
    if not markdown_links:
        errors.append("README.md has no Markdown link to the developer archive.")
    for link in markdown_links:
        if link.split("?", 1)[0] != expected_readme_link:
            errors.append(f"README.md links to {link}; expected {expected_readme_link}.")

    website = root / "website"
    install_path = website / "install.html"
    if not install_path.is_file():
        errors.append("website/install.html is missing.")

    website_html = sorted(website.rglob("*.html")) if website.is_dir() else []
    found_install_download = False
    for page in website_html:
        relative_page = page.relative_to(website).as_posix()
        display_page = f"website/{relative_page}"
        html = page.read_text(encoding="utf-8")
        for referenced_version in VERSION_TEXT_RE.findall(html):
            if referenced_version != version:
                errors.append(
                    f"{display_page} uses version {referenced_version}; expected {version}."
                )
        for reference in ARCHIVE_REF_RE.findall(html):
            if reference != expected_name:
                errors.append(f"{display_page} references {reference}; expected {expected_name}.")
        parser = ZipLinks()
        parser.feed(html)
        for href in parser.hrefs:
            parsed = urlsplit(href)
            path = unquote(parsed.path)
            if parsed.scheme or parsed.netloc:
                errors.append(f"{display_page} links to an external ZIP instead of the local package.")
                continue
            expected_relative = posixpath.relpath(
                f"downloads/{expected_name}",
                posixpath.dirname(relative_page) or ".",
            )
            if path != expected_relative:
                errors.append(f"{display_page} links to {href}; expected {expected_relative}.")
            if page == install_path:
                found_install_download = True
    if install_path.is_file() and not found_install_download:
        errors.append("website/install.html has no local link to the developer archive.")
    return errors


def verify_archive(root: Path, archive_path: Path, version: str, runtime_files: set[str]) -> list[str]:
    errors: list[str] = []
    if not archive_path.is_file():
        return [f"Developer archive is missing: {archive_path.relative_to(root)}"]

    prefix = f"Incognix-v{version}"
    expected_members = {f"{prefix}/{path}" for path in runtime_files}
    try:
        with ZipFile(archive_path) as archive:
            members = archive.namelist()
            if len(members) != len(set(members)):
                errors.append("Developer archive contains duplicate paths.")
            actual_members = set(members)
            if actual_members != expected_members:
                extras = sorted(actual_members - expected_members)
                missing = sorted(expected_members - actual_members)
                if extras:
                    errors.append(f"Developer archive includes non-runtime or unexpected files: {extras}")
                if missing:
                    errors.append(f"Developer archive is missing runtime files: {missing}")
            for path in sorted(runtime_files & {name.removeprefix(prefix + "/") for name in actual_members}):
                member = f"{prefix}/{path}"
                if archive.read(member) != (root / path).read_bytes():
                    errors.append(f"Developer archive is stale: {member} differs from the current source.")
            manifest_data = json.loads(archive.read(f"{prefix}/manifest.json"))
            if manifest_data.get("version") != version:
                errors.append(
                    f"Packaged manifest version is {manifest_data.get('version')}; expected {version}."
                )
    except (BadZipFile, OSError, ValueError, KeyError) as exc:
        errors.append(f"Could not verify developer archive: {exc}")
    return errors


def load_manifest(root: Path) -> dict:
    path = root / "manifest.json"
    if not path.is_file():
        raise ValueError("manifest.json is missing.")
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(manifest.get("version"), str):
        raise ValueError("manifest.json must contain a string version.")
    archive_filename(manifest["version"])
    return manifest


def build_archive(root: Path, archive_path: Path, version: str, runtime_files: set[str]) -> None:
    archive_path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(
        prefix=f".{archive_path.stem}.", suffix=".tmp", dir=archive_path.parent
    )
    os.close(descriptor)
    temporary_path = Path(temporary_name)
    try:
        prefix = f"Incognix-v{version}"
        with ZipFile(temporary_path, "w", compression=ZIP_DEFLATED, compresslevel=9) as archive:
            for relative in sorted(runtime_files):
                archive.write(root / relative, f"{prefix}/{relative}")
        os.chmod(temporary_path, 0o644)
        os.replace(temporary_path, archive_path)
    finally:
        temporary_path.unlink(missing_ok=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify archive contents and download links without writing files")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1], help=argparse.SUPPRESS)
    args = parser.parse_args()
    root = args.root.resolve()

    try:
        manifest = load_manifest(root)
        version = manifest["version"]
        runtime_files = discover_runtime_files(root, manifest)
        archive_path = root / "website" / "downloads" / archive_filename(version)
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(f"ERROR: {exc}")
        return 1

    if args.check:
        errors = download_reference_errors(root, version)
        errors.extend(verify_archive(root, archive_path, version, runtime_files))
        if errors:
            for error in errors:
                print(f"ERROR: {error}")
            return 1
        print(f"Developer archive and download links match manifest version {version}.")
        return 0

    try:
        build_archive(root, archive_path, version, runtime_files)
    except OSError as exc:
        print(f"ERROR: Could not create developer archive: {exc}")
        return 1
    print(f"Created {archive_path.relative_to(root)} from {len(runtime_files)} runtime files.")
    print("Run `npm run extension:check` to verify archive contents and download links.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
