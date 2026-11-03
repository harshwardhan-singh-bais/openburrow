"""Packaging manifests stay valid and the distribution script assembles cleanly."""

from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]

pytestmark = pytest.mark.unit


def test_npm_package_manifest_points_at_existing_launcher() -> None:
    manifest = json.loads((ROOT / "packaging/npm/package.json").read_text(encoding="utf-8"))
    assert manifest["name"] == "openburrow"
    assert manifest["bin"]["burrow"] == "bin/burrow.js"
    assert (ROOT / "packaging/npm/bin/burrow.js").is_file()
    assert (ROOT / "packaging/npm/README.md").is_file()


def test_npm_launcher_is_syntactically_valid() -> None:
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed")
    subprocess.run(  # noqa: S603 - node resolved from PATH in a test
        [node, "--check", str(ROOT / "packaging/npm/bin/burrow.js")],
        check=True,
        timeout=30,
    )


def test_cargo_and_homebrew_manifests_exist() -> None:
    cargo = (ROOT / "packaging/cargo/Cargo.toml").read_text(encoding="utf-8")
    source = (ROOT / "packaging/cargo/src/main.rs").read_text(encoding="utf-8")
    brew = (ROOT / "packaging/homebrew/openburrow.rb").read_text(encoding="utf-8")
    assert "[[bin]]" in cargo and 'name = "burrow"' in cargo
    assert "fn main()" in source and "OPENBURROW_BIN" in source
    assert "class Openburrow < Formula" in brew
    assert 'depends_on "uv"' in brew


def test_build_dist_assemble_only_writes_manifest_and_checksums(tmp_path: Path) -> None:
    out = tmp_path / "dist"
    (out / "python").mkdir(parents=True)
    sample = out / "python/openburrow_cli-0.1.0-py3-none-any.whl"
    sample.write_bytes(b"fake wheel bytes")
    subprocess.run(  # noqa: S603 - test invokes the local script
        [
            sys.executable,
            str(ROOT / "scripts/build_dist.py"),
            "--assemble-only",
            "--out",
            str(out),
        ],
        check=True,
        timeout=30,
    )
    manifest = json.loads((out / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["version"]
    assert any(item["path"].endswith(".whl") for item in manifest["artifacts"])
    digest = hashlib.sha256(b"fake wheel bytes").hexdigest()
    assert digest in (out / "SHA256SUMS").read_text(encoding="utf-8")
