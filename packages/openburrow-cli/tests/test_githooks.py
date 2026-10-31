"""The secrets_scan_before_commit setting installs a real, removable git hook."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from openburrow.cli import githooks

pytestmark = pytest.mark.unit


def _git_repo(root: Path) -> Path:
    subprocess.run(["git", "init", "-q"], cwd=root, check=True)  # noqa: S607
    (root / ".git" / "hooks").mkdir(parents=True, exist_ok=True)
    return root


def test_install_writes_executable_pre_commit_block(tmp_path: Path) -> None:
    root = _git_repo(tmp_path)
    path = githooks.install(root)
    text = path.read_text(encoding="utf-8")
    assert githooks.BEGIN in text and githooks.END in text
    assert "governance secrets --staged" in text
    assert githooks.status(root)["installed"] is True


def test_install_preserves_existing_hook_content(tmp_path: Path) -> None:
    root = _git_repo(tmp_path)
    hook = root / ".git" / "hooks" / "pre-commit"
    hook.write_text("#!/bin/sh\necho existing\n", encoding="utf-8")
    githooks.install(root)
    text = hook.read_text(encoding="utf-8")
    assert "echo existing" in text
    assert githooks.BEGIN in text
    githooks.uninstall(root)
    remaining = hook.read_text(encoding="utf-8")
    assert "echo existing" in remaining
    assert githooks.BEGIN not in remaining


def test_uninstall_removes_a_managed_only_hook(tmp_path: Path) -> None:
    root = _git_repo(tmp_path)
    path = githooks.install(root)
    assert githooks.uninstall(root) is True
    assert not path.exists()
