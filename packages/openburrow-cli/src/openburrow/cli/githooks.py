"""Install OpenBurrow's git hooks.

The one hook installed today is ``pre-commit`` for item 247: it runs
``burrow governance secrets --staged`` so a secret cannot reach history from a
developer who never read SECURITY.md. The hook is a small shell block appended
between markers rather than a whole-file replacement. Overwriting an existing
``pre-commit`` hook would silently break whatever the repository already used
(Husky, pre-commit framework, a hand-written check), and the setting promises
to add a scan, not to take ownership of the hook directory.
"""

from __future__ import annotations

import contextlib
import os
import subprocess
import sys
from pathlib import Path

BEGIN = "# >>> openburrow:secrets-scan >>>"
END = "# <<< openburrow:secrets-scan <<<"


def hook_directory(repo_root: Path) -> Path:
    """Resolve the hook directory, including worktrees where ``.git`` is a file."""
    try:
        completed = subprocess.run(  # noqa: S603 - fixed git command
            ["git", "-C", str(repo_root), "rev-parse", "--git-path", "hooks"],  # noqa: S607
            capture_output=True,
            text=True,
            check=True,
            timeout=10,
        )
        candidate = Path(completed.stdout.strip())
        if not candidate.is_absolute():
            candidate = repo_root / candidate
        return candidate
    except (OSError, subprocess.SubprocessError):
        return repo_root / ".git" / "hooks"


def _python_command() -> str:
    # Git for Windows runs hooks through its bundled sh, which understands
    # forward-slash drive paths; native Windows backslashes are escape
    # characters there.
    executable = Path(sys.executable).as_posix()
    return f'"{executable}" -m openburrow.cli.main'


def render_block() -> str:
    """The managed block. ``burrow`` is preferred so a moved venv still works."""
    return (
        f"{BEGIN}\n"
        "# Installed by OpenBurrow because secrets_scan_before_commit is on.\n"
        "if command -v burrow >/dev/null 2>&1; then\n"
        "  burrow governance secrets --staged || exit $?\n"
        "else\n"
        f"  {_python_command()} governance secrets --staged || exit $?\n"
        "fi\n"
        f"{END}\n"
    )


def install(repo_root: Path) -> Path:
    """Add or refresh the secrets-scan block in ``pre-commit``."""
    directory = hook_directory(repo_root)
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / "pre-commit"
    block = render_block()
    existing = path.read_text(encoding="utf-8") if path.exists() else ""
    if BEGIN in existing and END in existing:
        before, rest = existing.split(BEGIN, 1)
        _, after = rest.split(END, 1)
        new = before + block.rstrip("\n") + after
    elif existing.strip():
        new = existing.rstrip("\n") + "\n\n" + block
    else:
        new = "#!/bin/sh\n" + block
    if not new.startswith("#!"):
        new = "#!/bin/sh\n" + new
    path.write_text(new, encoding="utf-8")
    with contextlib.suppress(OSError):
        path.chmod(path.stat().st_mode | 0o111)
    return path


def uninstall(repo_root: Path) -> bool:
    """Remove only OpenBurrow's block; keep any other hook content intact."""
    path = hook_directory(repo_root) / "pre-commit"
    if not path.exists():
        return False
    existing = path.read_text(encoding="utf-8")
    if BEGIN not in existing or END not in existing:
        return False
    before, rest = existing.split(BEGIN, 1)
    _, after = rest.split(END, 1)
    remaining = before.rstrip("\n") + after.lstrip("\n")
    body = remaining.replace("#!/bin/sh", "", 1).strip()
    if not body:
        path.unlink()
    else:
        path.write_text(
            remaining.lstrip("\n") if not remaining.startswith("#!") else remaining,
            encoding="utf-8",
        )
    return True


def status(repo_root: Path) -> dict[str, object]:
    path = hook_directory(repo_root) / "pre-commit"
    exists = path.exists()
    managed = False
    if exists:
        try:
            managed = BEGIN in path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            managed = False
    return {
        "installed": managed,
        "path": str(path),
        "exists": exists,
        "executable": bool(exists and os.access(path, os.X_OK)),
    }


__all__ = ["BEGIN", "END", "hook_directory", "install", "render_block", "status", "uninstall"]
