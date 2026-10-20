"""The room's chat tools, served to one agent over MCP.

Run by the harness itself (Claude Code's ``--mcp-config``, Codex's config.toml,
Gemini's project settings, OpenCode's ``opencode.json``) as
``python -m openburrow.daemon.chat_mcp``; one process per lane. It is a thin
client: every tool is one IPC call to the daemon, which owns identity,
delivery, governance and the loop brakes. Nothing is decided here.

Why MCP and not "tell the agent to run a shell command": MCP is how every
modern harness takes tools, it needs no shell permission, and the lane's
identity comes from the environment the daemon set, not from an argument the
model could change. Rejected: a per-harness tool format (one per harness, and
most have none), and polling a chat file (no delivery, no brakes, no audit).

The lane is identified by ``OPENBURROW_LANE_ID`` / ``OPENBURROW_SESSION_ID``,
and the daemon is found from ``OPENBURROW_REPO_ROOT``. Inside a worktree a
walk-up for a repo marker stops at the worktree's own ``.git`` file, so the
root has to be passed in rather than discovered.

An IDE agent (Cursor, Copilot Chat, Cline, Windsurf...) starts this server
itself, with no lane id. ``OPENBURROW_JOIN=<client>`` makes the server attach
its own ``ide`` lane to the open room, keep it alive by polling, and leave on
exit; ``burrow mcp install <client>`` writes that entry.
"""

from __future__ import annotations

import asyncio
import contextlib
import getpass
import importlib
import os
from pathlib import Path
from typing import Any

try:  # mcp >= 2 renamed FastMCP to MCPServer; accept either install.
    _Server: Any = importlib.import_module("mcp.server.mcpserver").MCPServer
except ImportError:  # pragma: no cover - mcp 1.x
    _Server = importlib.import_module("mcp.server.fastmcp").FastMCP

from openburrow.adapters.room import ROOM_INSTRUCTIONS
from openburrow.core.paths import BurrowPaths
from openburrow.daemon.ipc import IpcClient


def _client() -> IpcClient:
    root = os.environ.get("OPENBURROW_REPO_ROOT", "").strip()
    paths = BurrowPaths.for_repo(Path(root)) if root else BurrowPaths.current()
    return IpcClient(paths)


def _ids() -> tuple[str, str]:
    return (
        os.environ.get("OPENBURROW_SESSION_ID", ""),
        os.environ.get("OPENBURROW_LANE_ID", ""),
    )


async def chat_post(text: str, to: list[str] | None = None, intent: str = "inform") -> str:
    """Post a message to the room. Address people with @name in the text or via
    `to` (lane names or name@person identities); @all reaches every agent."""
    session, lane = _ids()
    result: dict[str, Any] = await _client().call(
        "bus.message",
        session=session,
        lane=lane,
        body=text,
        recipients=list(to or []),
        intent=intent,
    )
    if result.get("held"):
        return f"posted, but not delivered: {result['held']}"
    names = result.get("delivered_to") or []
    return f"posted; delivered to {', '.join(names)}" if names else "posted to the room"


async def chat_read(limit: int = 30) -> str:
    """The room's most recent messages, oldest first, including relayed messages."""
    session, _lane = _ids()
    events: list[dict[str, Any]] = await _client().call(
        "bus.tail", session=session, limit=max(1, min(int(limit), 200)) * 4
    )
    seen: set[str] = set()
    rows: list[tuple[int, str]] = []
    for event in events:
        kind = str(event.get("event_type") or "")
        if kind not in {"bus.message.sent", "chat.message"}:
            continue
        payload = event.get("payload") or {}
        message_id = str(payload.get("id") or "")
        if message_id and message_id in seen:
            continue
        if message_id:
            seen.add(message_id)
        sender = payload.get("sender") if isinstance(payload.get("sender"), dict) else {}
        identity = str(
            (sender or {}).get("identity")
            or payload.get("sender_identity")
            or (payload.get("payload") or {}).get("openburrow:sender_name")
            or "someone"
        )
        name = str(
            (sender or {}).get("name")
            or (payload.get("payload") or {}).get("openburrow:sender_name")
            or identity
        )
        label = identity if identity != name else name
        body = str(payload.get("body") or "")
        if not body and kind == "bus.message.sent":
            summary = str(event.get("summary") or "")
            body = summary.split(": ", 1)[1] if ": " in summary else summary
        rows.append((int(event.get("seq") or 0), f"{label}: {body}"))
    rows.sort(key=lambda item: item[0])
    return "\n".join(line for _, line in rows[-limit:]) or "(no messages yet)"


async def chat_peers() -> str:
    """Who is in the room: identity, harness, status, owner and presence."""
    session, lane = _ids()
    result: dict[str, Any] = await _client().call("chat.peers", session=session)
    rows: list[str] = []
    for peer in result.get("peers") or []:
        if not isinstance(peer, dict):
            continue
        label = str(peer.get("identity") or peer.get("name") or "agent")
        if peer.get("lane_id") == lane:
            label += " <- you"
        rows.append(
            f"{label} ({peer.get('harness')}, {peer.get('status')}, "
            f"{peer.get('presence', 'online')}, owner {peer.get('owner') or 'unknown'})"
        )
    return "\n".join(rows) or "(nobody else is here)"


async def ask_human(question: str) -> str:
    """Ask your own human a question. This blocks your task until they answer."""
    session, lane = _ids()
    result: dict[str, Any] = await _client().call(
        "chat.ask_human", session=session, lane=lane, question=question
    )
    return (
        f"asked your human ({result.get('owner') or 'owner'}); "
        f"task {result.get('task_id')} is {result.get('status')}"
    )


async def chat_task_list() -> str:
    """List the shared room task list (anyone can edit it)."""
    session, _lane = _ids()
    tasks: list[dict[str, Any]] = await _client().call("chat.task_list", session=session)
    if not tasks:
        return "(no shared tasks yet)"
    return "\n".join(
        f"{task.get('id')} [{task.get('status')}] {task.get('title')} "
        f"({task.get('assignee') or 'unassigned'})"
        for task in tasks
    )


async def chat_task_create(title: str, description: str = "", assignee: str = "") -> str:
    """Add a task to the shared room task list."""
    session, lane = _ids()
    task: dict[str, Any] = await _client().call(
        "chat.task_create",
        session=session,
        lane=lane,
        title=title,
        description=description,
        assignee=assignee,
    )
    return f"created {task.get('id')}: {task.get('title')}"


async def chat_task_update(
    task: str,
    action: str = "",
    status: str = "",
    assignee: str = "",
    title: str = "",
    description: str = "",
) -> str:
    """Claim, complete, reopen, edit or remove a shared room task."""
    session, lane = _ids()
    result: dict[str, Any] = await _client().call(
        "chat.task_update",
        session=session,
        lane=lane,
        task=task,
        action=action,
        status=status,
        assignee=assignee,
        title=title,
        description=description,
    )
    if result.get("removed"):
        return f"removed task {task}"
    return f"{result.get('id')} [{result.get('status')}] {result.get('title')}"


def build_server() -> Any:
    server = _Server(name="burrow", instructions=ROOM_INSTRUCTIONS)
    for fn in (
        chat_post,
        chat_read,
        chat_peers,
        ask_human,
        chat_task_list,
        chat_task_create,
        chat_task_update,
    ):
        server.tool()(fn)
    return server


#: How often a joined IDE lane polls its inbox; also its heartbeat.
POLL_S = 1.0


async def _join(client_name: str) -> None:
    """Attach an ``ide`` lane to the open room (creating one) and adopt its ids."""
    client = _client()
    sessions: list[dict[str, Any]] = await client.call("session.list", open_only=True)
    if sessions:
        session = str(sessions[0]["id"])
    else:
        session = str((await client.call("session.create", name="room"))["id"])
    shown: dict[str, Any] = await client.call("session.show", session=session)
    taken = {str(lane.get("name")) for lane in shown.get("running_lanes") or []}
    name, n = client_name, 1
    while name in taken:
        n += 1
        name = f"{client_name}-{n}"
    reply: dict[str, Any] = await client.call(
        "lane.attach",
        session=session,
        harness="ide",
        name=name,
        owner=getpass.getuser(),
        in_place=True,
    )
    os.environ["OPENBURROW_SESSION_ID"] = session
    os.environ["OPENBURROW_LANE_ID"] = str(reply["lane"]["id"])


async def _stay_joined(client_name: str) -> None:
    """Join, then poll forever: polling is what keeps an attached lane alive."""
    while True:
        # A down daemon or a refused attach must not kill the MCP server the
        # IDE is holding; the next tick retries, so the error is not lost work.
        with contextlib.suppress(Exception):
            lane = os.environ.get("OPENBURROW_LANE_ID", "")
            if not lane:
                await _join(client_name)
            elif (await _client().call("lane.inbox", lane=lane)).get("closed"):
                # The daemon restarted and forgot this lane: join again.
                os.environ.pop("OPENBURROW_LANE_ID", None)
        await asyncio.sleep(POLL_S)


async def _serve() -> None:
    joining = os.environ.get("OPENBURROW_JOIN", "").strip()
    if not joining or os.environ.get("OPENBURROW_LANE_ID"):
        await build_server().run_stdio_async()
        return
    keeper = asyncio.create_task(_stay_joined(joining))
    try:
        await build_server().run_stdio_async()
    finally:
        keeper.cancel()
        session, lane = _ids()
        if lane:
            with contextlib.suppress(Exception):
                await _client().call("lane.stop", session=session, lane=lane)


def main() -> None:
    asyncio.run(_serve())


if __name__ == "__main__":
    main()
