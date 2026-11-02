"""``burrow web``: start the local dashboard and open it in the browser.

The dashboard is a Next.js server, so it needs Node. It is found, in order:

1. ``OPENBURROW_WEB_SERVER``, a standalone ``server.js``. The npm package sets
   this to the build it ships, so ``npx openburrow web`` works with no install.
2. A source checkout's ``apps/web``: its standalone build if one exists,
   otherwise ``npm run dev``.

Rejected: shipping the build inside the Python wheel. It is tens of megabytes
of JavaScript that still needs Node to run, and every user who has Node can
already get it from npm; pip-only users are told where it is instead.

The server binds 127.0.0.1 only. The dashboard can start agents and approve
their actions, so it is never exposed on the network from here.
"""

from __future__ import annotations

import contextlib
import os
import shutil
import socket
import subprocess
import time
import webbrowser
from pathlib import Path
from typing import Annotated

import typer

from openburrow.cli.context import CliContext
from openburrow.cli.output import info, success, warn

_STARTUP_TIMEOUT_S = 60.0


def _free_port(preferred: int) -> int:
    for port in (preferred, 0):
        with socket.socket() as sock:
            try:
                sock.bind(("127.0.0.1", port))
            except OSError:
                continue
            return int(sock.getsockname()[1])
    raise RuntimeError("no free port")


def _checkout_web() -> Path | None:
    """``apps/web`` when running from a source checkout, else None."""
    for parent in Path(__file__).resolve().parents:
        candidate = parent / "apps" / "web" / "package.json"
        if candidate.is_file():
            return candidate.parent
    return None


def server_command(port: int) -> list[str] | None:
    """The command that serves the dashboard on ``port``, or None if there is none."""
    node = os.environ.get("OPENBURROW_NODE") or shutil.which("node")
    bundled = os.environ.get("OPENBURROW_WEB_SERVER", "")
    if bundled and Path(bundled).is_file() and node:
        return [node, bundled]
    web = _checkout_web()
    if web is None or node is None:
        return None
    standalone = web / ".next" / "standalone" / "server.js"
    if standalone.is_file():
        return [node, str(standalone)]
    npm = shutil.which("npm")
    return [npm, "run", "dev", "--", "-p", str(port)] if npm else None


def _wait_until_up(port: int, process: subprocess.Popen[bytes]) -> bool:
    deadline = time.monotonic() + _STARTUP_TIMEOUT_S
    while time.monotonic() < deadline and process.poll() is None:
        with socket.socket() as sock:
            sock.settimeout(0.5)
            if sock.connect_ex(("127.0.0.1", port)) == 0:
                return True
        time.sleep(0.3)
    return False


def web(
    ctx: typer.Context,
    port: Annotated[
        int, typer.Option("--port", "-p", help="Port (default 3000, or a free one).")
    ] = 3000,
    no_open: Annotated[bool, typer.Option("--no-open", help="Do not open the browser.")] = False,
) -> None:
    """Open the dashboard: the room, approvals, board and changes in your browser."""
    context: CliContext = ctx.obj
    port = _free_port(port)
    command = server_command(port)
    if command is None:
        warn("the dashboard needs Node.js 20.9+ and the npm package")
        info("install it with `npm install -g openburrow`, then run `burrow web` again")
        raise typer.Exit(code=1)

    env = {**os.environ, "PORT": str(port), "HOSTNAME": "127.0.0.1"}
    env.setdefault("NEXT_TELEMETRY_DISABLED", "1")
    # The dashboard opens on this project; outside a repo its picker chooses.
    with contextlib.suppress(Exception):
        env.setdefault("OPENBURROW_REPO_ROOT", str(context.repo_root_path()))
    cwd = _checkout_web() if command[1:2] == ["run"] else None
    process = subprocess.Popen(command, env=env, cwd=cwd)  # noqa: S603 - fixed argv
    url = f"http://127.0.0.1:{port}"
    try:
        if not _wait_until_up(port, process):
            warn("the dashboard did not start; see the output above")
            raise typer.Exit(code=1)
        success(f"dashboard at {url} (Ctrl+C to stop)")
        if not no_open:
            webbrowser.open(url)
        process.wait()
    except KeyboardInterrupt:
        pass
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()


__all__ = ["server_command", "web"]
