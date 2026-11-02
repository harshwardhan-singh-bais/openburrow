"""``burrow open``: your agent's own TUI in this terminal, joined to the room.

Works like tmux ``send-keys``: the agent (Claude Code, Codex, Gemini...) runs
exactly as if you had started it yourself, and when someone in the room
mentions it, the message is typed into its input box and submitted. It answers
through its chat tools. You can type to it at any time, as usual.

Rejected: the daemon owning the PTY and streaming the screen back here. That is
a terminal emulator inside a daemon, for keystrokes this process can deliver
directly: on Windows by writing to the console input buffer the agent already
reads, on POSIX by writing to the master side of a PTY we own.
"""

from __future__ import annotations

import asyncio
import contextlib
import getpass
import importlib
import os
import shlex
import shutil
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Annotated, Any

import typer

from openburrow.cli.context import CliContext
from openburrow.cli.output import info, warn

app = typer.Typer(no_args_is_help=False)

#: How often the pane asks the daemon for queued messages. Also its heartbeat.
POLL_S = 1.0
#: Pause between typing a room message and pressing Enter; see _deliver_loop.
SUBMIT_DELAY_S = 0.3


def as_typed_line(message: str) -> str:
    """Flatten a message to one line: a newline in a TUI input box submits early."""
    return " ".join(part.strip() for part in message.splitlines() if part.strip())


def _room_session(client: Any) -> str:
    """The open room on this machine, creating one the first time."""
    sessions = asyncio.run(client.call("session.list", open_only=True))
    if sessions:
        return str(sessions[0]["id"])
    created = asyncio.run(client.call("session.create", name="room"))
    return str(created["id"])


def _free_name(client: Any, session: str, wanted: str) -> str:
    """``claude-code``, then ``claude-code-2``…: names must be unique in a room."""
    shown = asyncio.run(client.call("session.show", session=session))
    taken = {str(lane.get("name")) for lane in shown.get("running_lanes") or []}
    name, n = wanted, 1
    while name in taken:
        n += 1
        name = f"{wanted}-{n}"
    return name


def _type_windows(text: str) -> None:
    """Push keystrokes into this console's input buffer, which the agent reads."""
    assert sys.platform == "win32"  # also narrows the platform for mypy
    import ctypes
    from ctypes import wintypes

    class _KeyEvent(ctypes.Structure):
        _fields_ = [
            ("bKeyDown", wintypes.BOOL),
            ("wRepeatCount", wintypes.WORD),
            ("wVirtualKeyCode", wintypes.WORD),
            ("wVirtualScanCode", wintypes.WORD),
            ("uChar", wintypes.WCHAR),
            ("dwControlKeyState", wintypes.DWORD),
        ]

    class _InputRecord(ctypes.Structure):
        _fields_ = [("EventType", wintypes.WORD), ("KeyEvent", _KeyEvent)]

    key_event, vk_return = 0x0001, 0x0D
    records = []
    for char in text:
        vk = vk_return if char == "\r" else 0
        for down in (True, False):
            records.append(_InputRecord(key_event, _KeyEvent(down, 1, vk, 0, char, 0)))
    array = (_InputRecord * len(records))(*records)
    written = wintypes.DWORD()
    kernel32 = ctypes.windll.kernel32
    kernel32.CreateFileW.restype = wintypes.HANDLE
    # CONIN$, not stdin: the console the agent reads even if our stdin is redirected.
    handle = kernel32.CreateFileW("CONIN$", 0xC0000000, 0x3, None, 3, 0, None)
    try:
        kernel32.WriteConsoleInputW(handle, array, len(records), ctypes.byref(written))
    finally:
        kernel32.CloseHandle(handle)


def _deliver_loop(
    client: Any, lane_id: str, alive: Callable[[], bool], type_line: Callable[[str], None]
) -> None:
    """Poll the daemon and type each queued room message into the agent."""
    while alive():
        try:
            reply = asyncio.run(client.call("lane.inbox", lane=lane_id))
        except Exception:  # a daemon blip must not kill the user's agent
            time.sleep(POLL_S)
            continue
        if reply.get("closed"):
            return
        for message in reply.get("messages") or []:
            # shortcut: types even if you are mid-sentence (Claude Code and Codex
            # queue input while busy, so a working agent is fine); upgrade to
            # idle detection if merged text shows up in practice.
            # Enter goes as its own keystroke after a pause: typed together, a
            # TUI (Claude Code, OpenCode) reads the burst as a paste and the
            # Enter becomes a newline in the box, so nothing is sent.
            type_line(as_typed_line(str(message)))
            time.sleep(SUBMIT_DELAY_S)
            type_line("\r")
            time.sleep(0.3)
        time.sleep(POLL_S)


def _run_windows(command: list[str], env: dict[str, str], cwd: str, deliver: Any) -> int:
    process = subprocess.Popen(command, env=env, cwd=cwd)  # noqa: S603 - daemon-gated argv
    threading.Thread(
        target=deliver, args=(lambda: process.poll() is None, _type_windows), daemon=True
    ).start()
    try:
        return process.wait()
    except KeyboardInterrupt:  # Ctrl+C belongs to the agent; wait for it to exit
        return process.wait()


def _run_posix(command: list[str], env: dict[str, str], cwd: str, deliver: Any) -> int:
    # Imported by name: typeshed hides the POSIX-only pty module on Windows.
    pty = importlib.import_module("pty")

    master: list[int] = []
    done = threading.Event()

    def read(fd: int) -> bytes:
        if not master:
            master.append(fd)
            threading.Thread(
                target=deliver,
                args=(
                    lambda: not done.is_set(),
                    lambda line: os.write(fd, line.encode()),
                ),
                daemon=True,
            ).start()
        return os.read(fd, 1024)

    saved = Path.cwd()
    # pty.spawn takes no env/cwd; this process only exists to host the agent.
    os.environ.update(env)
    os.chdir(cwd)
    try:
        status = pty.spawn(command, read)
    finally:
        done.set()
        os.chdir(saved)
    return os.waitstatus_to_exitcode(status)


@app.command("open")
def open_agent(
    ctx: typer.Context,
    harness: Annotated[
        str, typer.Argument(help="Agent to open: claude-code, codex, gemini, opencode…")
    ] = "claude-code",
    name: Annotated[str, typer.Option("--name", "-n", help="Name in the room.")] = "",
    person: Annotated[str, typer.Option("--as", help="Your name, shown as agent@you.")] = "",
    worktree: Annotated[
        bool,
        typer.Option(
            "--worktree", help="Work in a private git worktree instead of this project folder."
        ),
    ] = False,
    group: Annotated[
        list[str] | None,
        typer.Option("--group", "-g", help="Join a group; @group reaches all its members."),
    ] = None,
) -> None:
    """Open your agent in this terminal, already in the room with everyone else."""
    context: CliContext = ctx.obj
    if not asyncio.run(context.daemon_is_up()):
        from openburrow.cli.commands.daemon import start

        start(ctx, foreground=False, wait=True)
    client = context.daemon_client()
    session = _room_session(client)
    reply = asyncio.run(
        client.call(
            "lane.attach",
            session=session,
            harness=harness,
            name=_free_name(client, session, name or harness),
            owner=person or getpass.getuser(),
            in_place=not worktree,
            groups=group or [],
        )
    )
    lane = reply["lane"]
    command = list(reply["command"])
    # The pane is the user's own terminal, so their environment (logins, HOME)
    # stays; the daemon's spec adds the room identity on top.
    env = {**os.environ, **reply["env"]}
    resolved = shutil.which(command[0], path=env.get("PATH"))
    if resolved is None:
        warn(f"{command[0]!r} is not installed or not on PATH")
        asyncio.run(client.call("lane.stop", session=session, lane=lane["id"]))
        raise typer.Exit(code=1)
    command[0] = resolved
    info(f"{lane['name']} joined the room. Others reach it with @{lane['name']}.")

    def deliver(alive: Callable[[], bool], type_line: Callable[[str], None]) -> None:
        _deliver_loop(client, str(lane["id"]), alive, type_line)

    runner = _run_windows if sys.platform == "win32" else _run_posix
    try:
        code = runner(command, env, str(reply["cwd"]), deliver)
    finally:
        # Leaving must not mask the agent's exit code.
        with contextlib.suppress(Exception):
            asyncio.run(client.call("lane.stop", session=session, lane=lane["id"]))
    raise typer.Exit(code=code)


def layout_commands(
    multiplexer: str,
    burrow: list[str],
    cwd: str,
    session: str,
    agents: list[str],
    open_flags: list[str],
) -> list[list[str]]:
    """The argv list that lays out the dashboard and one pane per agent.

    Pure, so the layout is testable without a terminal. ``wt`` is one command
    (Windows Terminal chains actions with ``;``); ``tmux`` is several, run in
    order. Rejected: our own terminal emulator inside Textual. It would have to
    render every agent's full-screen TUI and still lose to the real terminal.
    """
    dash = [*burrow, "tui", "--session", session]
    opens = [[*burrow, "open", agent, *open_flags] for agent in agents]
    if multiplexer == "wt":
        argv = ["wt", "-w", "new", "new-tab", "--title", "burrow", "-d", cwd, *dash]
        for i, command in enumerate(opens):
            # First agent beside the dashboard, the rest stacked under it.
            argv += [";", "split-pane", "-V" if i == 0 else "-H", "-d", cwd, *command]
        return [argv]
    name = f"burrow-{session[-6:].lower()}"
    steps = [["tmux", "new-session", "-d", "-s", name, "-c", cwd, shlex.join(dash)]]
    steps += [["tmux", "split-window", "-t", name, "-c", cwd, shlex.join(c)] for c in opens]
    steps += [
        ["tmux", "select-layout", "-t", name, "tiled"],
        ["tmux", "attach-session", "-t", name],
    ]
    return steps


@app.command("up")
def up(
    ctx: typer.Context,
    agents: Annotated[
        list[str], typer.Argument(help="Agents to open side by side, e.g. claude-code opencode.")
    ],
    person: Annotated[str, typer.Option("--as", help="Your name, shown as agent@you.")] = "",
    worktree: Annotated[
        bool,
        typer.Option(
            "--worktree", help="Each agent in its own git worktree (use this for `chat fan`)."
        ),
    ] = False,
) -> None:
    """Open the dashboard and every agent in split panes, all in one room."""
    context: CliContext = ctx.obj
    if not asyncio.run(context.daemon_is_up()):
        from openburrow.cli.commands.daemon import start

        start(ctx, foreground=False, wait=True)
    # Made here, before any pane starts, so the panes cannot race to create two rooms.
    session = _room_session(context.daemon_client())
    multiplexer = "wt" if sys.platform == "win32" else "tmux"
    if shutil.which(multiplexer) is None:
        hint = "Windows Terminal" if multiplexer == "wt" else "tmux"
        warn(f"{hint} is not installed; open each agent with `burrow open <agent>` instead")
        raise typer.Exit(code=1)
    flags = [*(["--as", person] if person else []), *(["--worktree"] if worktree else [])]
    burrow = [sys.executable, "-m", "openburrow.cli.main"]
    cwd = str(context.repo_root_path())
    for argv in layout_commands(multiplexer, burrow, cwd, session, agents, flags):
        subprocess.run(argv, check=True)  # noqa: S603 - fixed argv, no shell
    info(f"opened {', '.join(agents)} in the room")
