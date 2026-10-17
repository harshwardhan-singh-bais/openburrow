"""Git worktree management for lanes (items 3, 75).

A lane is supposed to be isolated in its own git worktree, not merely its own
directory: the directory is what the harness sees, the worktree is what keeps
two lanes from silently editing the same checkout and what lets a session own a
branch. The earlier implementation only did ``mkdir``, which made "isolated
worktree" a label rather than a property.

Every function here is best-effort and returns a result instead of raising:
tests run outside git repositories, and a lane must still be able to start in a
plain temp directory. What must never happen is pretending a git worktree was
created when the command failed — the failure reason is returned and logged.
"""

from __future__ import annotations

import asyncio
import contextlib
import shutil
from dataclasses import dataclass
from pathlib import Path

from openburrow.core.logging import get_logger

log = get_logger(__name__)


@dataclass(slots=True)
class WorktreeResult:
    ok: bool
    detail: str = ""
    branch: str = ""


async def _git(git_bin: str, repo_root: Path, *args: str) -> tuple[int, str, str]:
    try:
        process = await asyncio.create_subprocess_exec(
            git_bin,
            *args,
            cwd=str(repo_root),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except (OSError, FileNotFoundError) as exc:
        return 127, "", str(exc)
    try:
        out, err = await asyncio.wait_for(process.communicate(), timeout=60)
    except TimeoutError:
        process.kill()
        await process.wait()
        return 124, "", "git timed out"
    return (
        process.returncode or 0,
        out.decode("utf-8", "replace").strip(),
        err.decode("utf-8", "replace").strip(),
    )


async def is_git_repo(git_bin: str, repo_root: Path) -> bool:
    code, out, _ = await _git(git_bin, repo_root, "rev-parse", "--is-inside-work-tree")
    return code == 0 and out.strip().lower() == "true"


async def resolve_branch_base(git_bin: str, repo_root: Path, base: str) -> str:
    """Resolve the base branch/commit a new lane branch should start from."""
    for candidate in (base, "HEAD"):
        if not candidate:
            continue
        code, out, _ = await _git(git_bin, repo_root, "rev-parse", "--verify", candidate)
        if code == 0 and out:
            return candidate
    return "HEAD"


async def create_worktree(
    git_bin: str,
    repo_root: Path,
    path: Path,
    *,
    branch: str,
    base: str = "",
) -> WorktreeResult:
    """Create ``path`` as a git worktree on ``branch``.

    Uses ``-B`` so reusing a lane branch after a crash works instead of failing
    with "branch already exists"; the old worktree path is pruned first.
    """
    if not await is_git_repo(git_bin, repo_root):
        await asyncio.to_thread(path.mkdir, parents=True, exist_ok=True)
        return WorktreeResult(ok=False, detail="not a git repository; created plain directory")

    await asyncio.to_thread(path.parent.mkdir, parents=True, exist_ok=True)
    if await asyncio.to_thread(path.exists):
        # A stale directory at the lane path must not be handed to git as an
        # existing worktree; prune first, then let git recreate it.
        await _git(git_bin, repo_root, "worktree", "remove", "--force", str(path))
        if await asyncio.to_thread(path.exists):
            # Remove an empty leftover directory (never a non-empty one).
            with contextlib.suppress(OSError):
                await asyncio.to_thread(path.rmdir)

    start = await resolve_branch_base(git_bin, repo_root, base)
    code, out, err = await _git(
        git_bin, repo_root, "worktree", "add", "-B", branch, str(path), start
    )
    if code != 0:
        await asyncio.to_thread(path.mkdir, parents=True, exist_ok=True)
        log.warning(
            "worktree.create_failed",
            path=str(path),
            branch=branch,
            error=err or out,
        )
        return WorktreeResult(ok=False, detail=err or out or "git worktree add failed")

    log.info("worktree.created", path=str(path), branch=branch, base=start)
    return WorktreeResult(ok=True, detail=f"worktree on {branch} from {start}", branch=branch)


async def remove_worktree(git_bin: str, repo_root: Path, path: Path) -> bool:
    """Remove a lane worktree and prune git's bookkeeping."""
    if not await asyncio.to_thread(path.exists):
        return False
    removed = False
    if await is_git_repo(git_bin, repo_root):
        code, _, _ = await _git(git_bin, repo_root, "worktree", "remove", "--force", str(path))
        removed = code == 0
        await _git(git_bin, repo_root, "worktree", "prune")
    if await asyncio.to_thread(path.exists):
        await asyncio.to_thread(shutil.rmtree, path, ignore_errors=True)
        removed = True
    return removed


async def prune_worktrees(git_bin: str, repo_root: Path) -> str:
    """Prune stale worktree metadata; used by ``burrow init`` and doctor."""
    if not await is_git_repo(git_bin, repo_root):
        return "not a git repository"
    code, out, err = await _git(git_bin, repo_root, "worktree", "prune")
    return out or err if code == 0 else (err or "git worktree prune failed")
